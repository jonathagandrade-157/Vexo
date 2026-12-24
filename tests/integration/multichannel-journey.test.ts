/**
 * Jornada multicanal integrada (JON-180), no PostgreSQL, com as funções
 * reais do banco. As APIs dos canais são simuladas pelos mesmos pontos de
 * entrada que a leitura usa (sales_channel_upsert_order /
 * sales_channel_upsert_listings, como service_role) e o envio de estoque
 * pela fila real (claim/finish), sem rede.
 *
 * Roteiro: camiseta com 10 M e 4 G; uma venda M por Mercado Livre, Shopee,
 * TikTok Shop, site VEXO e PDV: 10→9→8→7→6→5. Todos os anúncios M
 * confirmados em 5 e G em 4; conferência sem divergência. Depois: evento
 * repetido, fora de ordem, venda antes da ativação, cancelamento,
 * devolução física (revisão), ajuste, canal indisponível, última unidade e
 * isolamento entre lojas.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, holdStockPublicationQueue, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

type Channel = "mercadolivre" | "shopee" | "tiktokshop";
interface Conn {
  channel: Channel;
  connectionId: string;
  account: string;
  item: string;
  /** id da variação no canal para M e G. */
  m: string;
  g: string;
}

/** Status "pago" e "cancelado" de cada canal (contratos já mapeados). */
const PAID: Record<Channel, string> = { mercadolivre: "paid", shopee: "READY_TO_SHIP", tiktokshop: "AWAITING_SHIPMENT" };
const CANCELLED: Record<Channel, string> = { mercadolivre: "cancelled", shopee: "CANCELLED", tiktokshop: "CANCELLED" };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Jornada multicanal: 10 M / 4 G em todos os canais", { timeout: 120_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let tenantSlug: string;
  let productId: string;
  let variantM: string;
  let variantG: string;
  let paidAt: number;
  const conns = {} as Record<Channel, Conn>;
  let clock = 0;
  let releaseQueue: () => Promise<void>;

  const service = <T,>(sql: string, params: unknown[] = []) =>
    asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const asOwner = <T,>(sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId: ownerId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });

  async function stock(variantId: string) {
    const { rows } = await withSuperuser((c) => c.query<{ stock_quantity: number }>("select stock_quantity from public.product_inventory where variant_id = $1", [variantId]));
    return rows[0]!.stock_quantity;
  }
  const stocks = async () => [await stock(variantM), await stock(variantG)];

  function order(conn: Conn, id: string, status: string, size: "M" | "G", opts: { qty?: number; shipment?: { status: string; shippedAt: string | null } } = {}) {
    clock += 1;
    const at = new Date(paidAt + clock * 60_000).toISOString();
    return {
      external_order_id: id,
      external_pack_id: null,
      external_status: status,
      external_status_detail: null,
      vexo_status: null,
      currency: "BRL",
      total_amount: 59.9,
      paid_amount: 59.9,
      ordered_at: new Date(paidAt).toISOString(),
      external_updated_at: at,
      external_closed_at: new Date(paidAt).toISOString(),
      shipping_id: null,
      shipment_known: Boolean(opts.shipment),
      shipment_status: opts.shipment?.status ?? null,
      shipment_shipped_at: opts.shipment?.shippedAt ?? null,
      items: [
        {
          external_item_id: conn.item,
          external_variation_id: size === "M" ? conn.m : conn.g,
          seller_sku: null,
          title: "Camiseta",
          variation_label: `Tamanho: ${size}`,
          quantity: opts.qty ?? 1,
          unit_price: 59.9,
          currency: "BRL",
        },
      ],
    };
  }
  const upsert = (conn: Conn, payload: ReturnType<typeof order>) =>
    service<{ r: string }>("select public.sales_channel_upsert_order($1, $2::jsonb) as r", [conn.connectionId, JSON.stringify(payload)]);

  async function orderState(conn: Conn, externalId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ id: string; stock_status: string; stock_reason: string | null }>(
        "select id, stock_status, stock_reason from public.sales_channel_orders where external_account_id = $1 and external_order_id = $2",
        [conn.account, externalId],
      ),
    );
    return rows[0]!;
  }

  /** Reserva só as linhas desta loja e devolve as das outras. */
  async function claimMine() {
    const ids = Object.values(conns).map((c) => c.connectionId);
    const { rows } = await service<{ id: string; claim_token: string; connection_id: string; external_variation_id: string; desired_quantity: number }>(
      "select * from public.sales_channel_claim_stock_publications(200)",
    );
    for (const r of rows.filter((r) => !ids.includes(r.connection_id))) {
      await service("update public.sales_channel_stock_publications set status = 'pending', claimed_at = null where id = $1", [r.id]);
    }
    return rows.filter((r) => ids.includes(r.connection_id));
  }
  const finish = (job: { id: string; claim_token: string }, sent: number, outcome: string, code: string | null = null) =>
    service<{ r: string }>("select public.sales_channel_finish_stock_publication($1, $2, $3, $4, $5) as r", [job.id, job.claim_token, sent, outcome, code]).then(
      (r) => r.rows[0]!.r,
    );
  /** Simula o worker com todos os canais respondendo bem. */
  async function deliverAll() {
    for (const job of await claimMine()) expect(await finish(job, job.desired_quantity, "confirmed")).toBe("confirmed");
  }
  /** Esperado por anúncio: canal em ordem alfabética, M antes de G. */
  function everyListing(m: number, g: number) {
    return (["mercadolivre", "shopee", "tiktokshop"] as Channel[]).flatMap((channel) => [
      { channel, external_variation_id: conns[channel].m, status: "confirmed", confirmed_quantity: m },
      { channel, external_variation_id: conns[channel].g, status: "confirmed", confirmed_quantity: g },
    ]);
  }

  async function channelQuantities() {
    const { rows } = await withSuperuser((c) =>
      c.query<{ channel: string; external_variation_id: string; status: string; confirmed_quantity: number | null }>(
        `select channel, external_variation_id, status, confirmed_quantity from public.sales_channel_stock_publications
          where tenant_id = $1 order by channel, external_variation_id`,
        [tenantId],
      ),
    );
    return rows;
  }

  beforeAll(async () => {
    releaseQueue = await holdStockPublicationQueue();
    fx = await buildFixtures();
    tenantSlug = `multicanal-${runId}`;
    ({ tenantId, ownerId } = await withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-multi-${runId}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>(
        `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
         values ('Loja multicanal', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
        [tenantSlug, owner.rows[0]!.id],
      );
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3)", [tenant.rows[0]!.id, owner.rows[0]!.id, fx.roleIds.OWNER]);
      await giveUnlimitedPlan(c, [tenant.rows[0]!.id]);
      return { tenantId: tenant.rows[0]!.id, ownerId: owner.rows[0]!.id };
    }));
    await withSuperuser((c) => c.query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenantId]));

    // Camiseta: 10 M e 4 G.
    ({ productId, variantM, variantG } = await withSuperuser(async (c) => {
      const p = await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Camiseta', 'camiseta', 59.9, 'active') returning id", [
        tenantId,
      ]);
      const opt = await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Tamanho', 0) returning id", [
        tenantId,
        p.rows[0]!.id,
      ]);
      const variant = async (value: string, position: number, qty: number) => {
        const v = await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [
          tenantId,
          opt.rows[0]!.id,
          value,
          position,
        ]);
        const row = await c.query<{ id: string }>(
          "insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 59.9, $4::uuid[], true) returning id",
          [tenantId, p.rows[0]!.id, `CAM-${value}-${runId}`, [v.rows[0]!.id]],
        );
        await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, $4)", [tenantId, p.rows[0]!.id, row.rows[0]!.id, qty]);
        return row.rows[0]!.id;
      };
      return { productId: p.rows[0]!.id, variantM: await variant("M", 0, 10), variantG: await variant("G", 1, 4) };
    }));

    // Três canais conectados, anúncios lidos e vinculados (M e G).
    const items: Record<Channel, [string, string, string]> = {
      mercadolivre: [`MLB${Date.now().toString().slice(-9)}`, "180001", "180002"],
      shopee: [Date.now().toString().slice(-9), "28001", "28002"],
      tiktokshop: [`1729${Date.now().toString().slice(-12)}`, "1729000000000001", "1729000000000002"],
    };
    for (const channel of ["mercadolivre", "shopee", "tiktokshop"] as Channel[]) {
      const account = `MULTI-${channel}-${runId}`;
      const { rows } = await service<{ id: string }>(
        "select public.sales_channel_connect($1, $2, $3, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id",
        [tenantId, channel, account],
      );
      const [item, m, g] = items[channel];
      conns[channel] = { channel, connectionId: rows[0]!.id, account, item, m, g };
      await service("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
        rows[0]!.id,
        JSON.stringify(
          [
            [m, "M", 10],
            [g, "G", 4],
          ].map(([variation, size, qty]) => ({
            external_item_id: item,
            external_variation_id: variation,
            title: "Camiseta",
            variation_sku: `CAM-${size}-${runId}`,
            variation_label: `Tamanho: ${size}`,
            item_status: channel === "tiktokshop" ? "ACTIVATE" : channel === "shopee" ? "NORMAL" : "active",
            channel_stock: qty,
          })),
        ),
      ]);
      for (const [variation, variantId] of [
        [m, variantM],
        [g, variantG],
      ]) {
        await withSuperuser((c) =>
          c.query(
            `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id, confirmed_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [tenantId, channel, account, item, variation, productId, variantId, ownerId],
          ),
        );
      }
    }
  }, 180_000);

  afterAll(async () => {
    await releaseQueue?.();
    await pool.end();
  });

  it("venda antes da ativação não baixa; ativação explícita por canal", async () => {
    paidAt = Date.now() - 3600_000; // pago antes de ativar
    await upsert(conns.mercadolivre, order(conns.mercadolivre, `PRE-${runId}`, PAID.mercadolivre, "M"));
    expect(await stocks()).toEqual([10, 4]);
    expect((await orderState(conns.mercadolivre, `PRE-${runId}`)).stock_status).not.toBe("applied");

    for (const conn of Object.values(conns)) {
      await asOwner("select public.sales_channel_set_stock_sync($1, $2, true)", [tenantId, conn.connectionId]);
      const r = await asOwner<{ r: { enabled: boolean; queued: number } }>("select public.sales_channel_set_stock_publish($1, $2, true) as r", [tenantId, conn.connectionId]);
      expect(r.rows[0]!.r).toEqual({ enabled: true, queued: 2 });
    }
    const { rows } = await withSuperuser((c) =>
      c.query<{ t: Date }>("select max(started_at) as t from public.sales_channel_stock_activations where connection_id = any($1::uuid[])", [
        Object.values(conns).map((c) => c.connectionId),
      ]),
    );
    paidAt = rows[0]!.t.getTime() + 1000;
    await deliverAll();
    expect(await channelQuantities()).toEqual(everyListing(10, 4));
  });

  it("uma venda M por canal: 10→9→8→7→6→5; anúncios M em 5 e G em 4; uma página só", async () => {
    const sequence: number[] = [await stock(variantM)];
    for (const channel of ["mercadolivre", "shopee", "tiktokshop"] as Channel[]) {
      expect((await upsert(conns[channel], order(conns[channel], `${channel}-1-${runId}`, PAID[channel], "M"))).rows[0]!.r).toBeTruthy();
      sequence.push(await stock(variantM));
    }

    // Site VEXO: carrinho com a variação M e checkout seguro.
    const cartId = randomUUID();
    const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenantId, ownerHash]);
        await c.query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, $4, 1)", [cartId, tenantId, productId, variantM]);
      },
      { commit: true },
    );
    await service(
      `select public.checkout_cart_secure(
         $1::uuid, $2::uuid, $3::text, 'Cliente site', 'site@example.test', '+5511999999999',
         $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
         'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
      [tenantId, cartId, ownerHash, JSON.stringify({ zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" })],
    );
    sequence.push(await stock(variantM));
    const { rows: siteItems } = await withSuperuser((c) =>
      c.query<{ variant_id: string }>("select oi.variant_id from public.order_items oi join public.orders o on o.id = oi.order_id where o.tenant_id = $1", [tenantId]),
    );
    expect(siteItems).toEqual([{ variant_id: variantM }]); // carrinho da variação certa

    // PDV: caixa aberto pelo dono, venda de 1 M.
    const session = await asOwner<{ id: string }>("select public.pos_open_cash_session($1, 0) as id", [tenantId]);
    await asOwner("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 59.9)", [
      tenantId,
      session.rows[0]!.id,
      randomUUID(),
      JSON.stringify([{ product_id: productId, variant_id: variantM, quantity: 1 }]),
    ]);
    sequence.push(await stock(variantM));

    expect(sequence).toEqual([10, 9, 8, 7, 6, 5]);
    expect(await stock(variantG)).toBe(4);

    // Fila: último valor vence; todos os anúncios convergem.
    await deliverAll();
    expect(await channelQuantities()).toEqual(everyListing(5, 4));

    // Catálogo relido dos canais com 5/4: conferência sem divergência.
    for (const conn of Object.values(conns)) {
      await service("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
        conn.connectionId,
        JSON.stringify([
          { external_item_id: conn.item, external_variation_id: conn.m, title: "Camiseta", variation_label: "Tamanho: M", item_status: "NORMAL", channel_stock: 5 },
          { external_item_id: conn.item, external_variation_id: conn.g, title: "Camiseta", variation_label: "Tamanho: G", item_status: "NORMAL", channel_stock: 4 },
        ]),
      ]);
      const { rows } = await asOwner("select * from public.sales_channel_stock_reconciliation($1, $2, true)", [tenantId, conn.connectionId]);
      expect(rows).toHaveLength(0);
    }

    // Uma página pública só, com M e G.
    const { rows: pages } = await asActor({ role: "anon" }, (c) => c.query("select id from public.products where tenant_id = $1 and status = 'active'", [tenantId]));
    expect(pages).toHaveLength(1);
  });

  it("evento repetido e fora de ordem não baixam de novo", async () => {
    const ml = conns.mercadolivre;
    const first = order(ml, `mercadolivre-1-${runId}`, PAID.mercadolivre, "M");
    await upsert(ml, first);
    await upsert(ml, first);
    // Retrato antigo (updated_at anterior) chegando depois: ignorado.
    await upsert(ml, { ...order(ml, `mercadolivre-1-${runId}`, CANCELLED.mercadolivre, "M"), external_updated_at: new Date(paidAt).toISOString() });
    expect(await stocks()).toEqual([5, 4]);
  });

  it("cancelamento antes do envio devolve uma vez; devolução física passa por revisão", async () => {
    const shopee = conns.shopee;
    await upsert(shopee, order(shopee, `shopee-1-${runId}`, CANCELLED.shopee, "M", { shipment: { status: "LOGISTICS_REQUEST_CANCELED", shippedAt: null } }));
    await upsert(shopee, order(shopee, `shopee-1-${runId}`, CANCELLED.shopee, "M", { shipment: { status: "LOGISTICS_REQUEST_CANCELED", shippedAt: null } }));
    expect(await stock(variantM)).toBe(6);

    // ML: enviado e depois cancelado → revisão; devolve só quando o lojista confirma o retorno físico.
    const ml = conns.mercadolivre;
    const id = `mercadolivre-ret-${runId}`;
    await upsert(ml, order(ml, id, PAID.mercadolivre, "G"));
    expect(await stock(variantG)).toBe(3);
    await upsert(ml, order(ml, id, CANCELLED.mercadolivre, "G", { shipment: { status: "shipped", shippedAt: new Date(paidAt + 30 * 60_000).toISOString() } }));
    expect(await orderState(ml, id)).toMatchObject({ stock_status: "review" });
    expect(await stock(variantG)).toBe(3);
    const state = await orderState(ml, id);
    expect((await asOwner<{ r: string }>("select public.sales_channel_resolve_stock_review($1, $2, 'restock') as r", [tenantId, state.id])).rows[0]!.r).toBe("reversed");
    await expectCode(asOwner("select public.sales_channel_resolve_stock_review($1, $2, 'restock')", [tenantId, state.id]), "P0001");
    expect(await stocks()).toEqual([6, 4]);
    await deliverAll();

    // Rastreabilidade (JON-222): cada baixa e estorno no estoque central aponta para o seu pedido.
    const { rows: moves } = await withSuperuser((c) =>
      c.query<{ variant: string; reason: string; delta: number; reference_type: string | null; document: string | null }>(
        `select case m.variant_id when $2 then 'M' else 'G' end as variant, m.reason, m.delta, m.reference_type,
                private.inventory_movement_document(m.reference_type, m.reference_id) as document
           from public.inventory_movements m
          where m.tenant_id = $1 and m.reason in ('sale', 'sale_reversal', 'external')
          order by m.created_at, m.id`,
        [tenantId, variantM],
      ),
    );
    const site = (await withSuperuser((c) => c.query<{ n: string }>("select order_number::text as n from public.orders where tenant_id = $1", [tenantId]))).rows[0]!.n;
    expect(moves.map((m) => [m.variant, m.reason, m.delta, m.reference_type, m.document?.replace(/PDV \S+$/, "PDV <n>")])).toEqual([
      ["M", "sale", -1, "sales_channel_order", `Mercado Livre · pedido mercadolivre-1-${runId}`],
      ["M", "sale", -1, "sales_channel_order", `Shopee · pedido shopee-1-${runId}`],
      ["M", "sale", -1, "sales_channel_order", `TikTok Shop · pedido tiktokshop-1-${runId}`],
      ["M", "sale", -1, "order", `Pedido do site #${site}`],
      ["M", "sale", -1, "pos_sale", "Venda no PDV <n>"],
      ["M", "sale_reversal", 1, "sales_channel_order", `Shopee · pedido shopee-1-${runId}`],
      ["G", "sale", -1, "sales_channel_order", `Mercado Livre · pedido mercadolivre-ret-${runId}`],
      ["G", "sale_reversal", 1, "sales_channel_order", `Mercado Livre · pedido mercadolivre-ret-${runId}`],
    ]);
  });

  it("ajuste manual e canal indisponível: o envio espera, tenta de novo e converge", async () => {
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 12 where variant_id = $1", [variantM]));
    const jobs = await claimMine();
    expect(jobs.map((j) => j.desired_quantity)).toEqual([12, 12, 12]);
    const tiktok = jobs.find((j) => j.connection_id === conns.tiktokshop.connectionId)!;
    for (const job of jobs) {
      if (job === tiktok) expect(await finish(job, 12, "retry", "server_error")).toBe("failed");
      else await finish(job, 12, "confirmed");
    }
    expect(await claimMine()).toHaveLength(0); // espera antes de tentar de novo
    await withSuperuser((c) => c.query("update public.sales_channel_stock_publications set next_attempt_at = now() where id = $1", [tiktok.id]));
    const [retry] = await claimMine();
    expect(retry).toMatchObject({ connection_id: conns.tiktokshop.connectionId, desired_quantity: 12 });
    expect(await finish(retry!, 12, "confirmed")).toBe("confirmed");
    expect(await channelQuantities()).toEqual(everyListing(12, 4));
  });

  it("envio aceito pelo canal com resposta perdida e zero recusado pelo TikTok: pendência visível ao lojista, vínculo intacto, sem duplicar (JON-222)", async () => {
    const reconciliation = async (channel: Channel) =>
      (
        await asOwner<{ external_variation_id: string; vexo_quantity: number; publish_status: string; last_error_code: string | null }>(
          "select external_variation_id, vexo_quantity, publish_status, last_error_code from public.sales_channel_stock_reconciliation($1, $2, true)",
          [tenantId, conns[channel].connectionId],
        )
      ).rows;
    const links = async () =>
      (await withSuperuser((c) => c.query<{ n: number }>("select count(*)::int as n from public.sales_channel_listing_links where tenant_id = $1", [tenantId]))).rows[0]!.n;
    const linksBefore = await links();

    // 1. Mercado Livre aplicou 8, mas a resposta caiu: o worker grava como nova tentativa.
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 8 where variant_id = $1", [variantM]));
    const jobs = await claimMine();
    expect(jobs.map((j) => j.desired_quantity)).toEqual([8, 8, 8]);
    const ml = jobs.find((j) => j.connection_id === conns.mercadolivre.connectionId)!;
    for (const job of jobs) {
      if (job === ml) expect(await finish(job, 8, "retry", "unexpected_error")).toBe("failed");
      else await finish(job, 8, "confirmed");
    }
    expect(await reconciliation("mercadolivre")).toEqual([
      { external_variation_id: conns.mercadolivre.m, vexo_quantity: 8, publish_status: "failed", last_error_code: "unexpected_error" },
    ]);
    // Na retomada: o mesmo vínculo recebe o mesmo saldo absoluto; nenhum anúncio ou vínculo novo.
    await withSuperuser((c) => c.query("update public.sales_channel_stock_publications set next_attempt_at = now() where id = $1", [ml.id]));
    const [again] = await claimMine();
    expect(again).toMatchObject({ connection_id: conns.mercadolivre.connectionId, external_variation_id: conns.mercadolivre.m, desired_quantity: 8 });
    expect(await finish(again!, 8, "confirmed")).toBe("confirmed");
    expect(await channelQuantities()).toEqual(everyListing(8, 4));
    expect(await links()).toBe(linksBefore);

    // 2. G zera: o TikTok Shop não aceita zero pela API (o worker bloqueia sem chamar); fica visível com o motivo.
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 0 where variant_id = $1", [variantG]));
    for (const job of await claimMine()) {
      if (job.connection_id === conns.tiktokshop.connectionId) await finish(job, 0, "blocked", "zero_not_supported");
      else await finish(job, 0, "confirmed");
    }
    expect(await reconciliation("tiktokshop")).toEqual(
      expect.arrayContaining([{ external_variation_id: conns.tiktokshop.g, vexo_quantity: 0, publish_status: "blocked", last_error_code: "zero_not_supported" }]),
    );
    // Reposição: o TikTok volta a receber o saldo sem ação extra; tudo converge.
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 4 where variant_id = $1", [variantG]));
    await deliverAll();
    expect(await channelQuantities()).toEqual(everyListing(8, 4));
    expect(await links()).toBe(linksBefore);
  });

  it("última unidade vendida em dois canais: uma baixa, o outro pedido fica visível sem saldo negativo; zero sai primeiro", async () => {
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 1 where variant_id = $1", [variantG]));
    await deliverAll();
    await upsert(conns.shopee, order(conns.shopee, `shopee-last-${runId}`, PAID.shopee, "G"));
    await upsert(conns.tiktokshop, order(conns.tiktokshop, `tiktok-last-${runId}`, PAID.tiktokshop, "G"));
    expect(await stock(variantG)).toBe(0);
    expect(await orderState(conns.shopee, `shopee-last-${runId}`)).toMatchObject({ stock_status: "applied" });
    expect(await orderState(conns.tiktokshop, `tiktok-last-${runId}`)).toMatchObject({ stock_status: "pending", stock_reason: "insufficient_stock" });

    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 7 where variant_id = $1", [variantM]));
    const jobs = await claimMine();
    // Zeros (G) antes do resto.
    expect(jobs.slice(0, 3).map((j) => j.desired_quantity)).toEqual([0, 0, 0]);
    for (const job of jobs) await finish(job, job.desired_quantity, "confirmed");
  });

  it("última unidade entre canal, site e PDV (JON-222): o canal leva, o evento repetido não baixa, site e PDV recusam e todos os anúncios vão a zero", async () => {
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 1 where variant_id = $1", [variantM]));
    await deliverAll();
    expect(await channelQuantities()).toEqual(everyListing(1, 0));

    // Venda da última M no Mercado Livre; o webhook chega duas vezes.
    const ml = conns.mercadolivre;
    const sale = order(ml, `mercadolivre-last-${runId}`, PAID.mercadolivre, "M");
    await upsert(ml, sale);
    await upsert(ml, sale);
    expect(await stock(variantM)).toBe(0);
    expect(await orderState(ml, `mercadolivre-last-${runId}`)).toMatchObject({ stock_status: "applied", stock_reason: null });

    // Site VEXO tenta a mesma unidade: o checkout é revertido por inteiro.
    const cartId = randomUUID();
    const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenantId, ownerHash]);
        await c.query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, $4, 1)", [cartId, tenantId, productId, variantM]);
      },
      { commit: true },
    );
    const site = (await expectPgError(
      service(
        `select public.checkout_cart_secure(
           $1::uuid, $2::uuid, $3::text, 'Cliente site', 'site-last@example.test', '+5511999999999',
           $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
           'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
        [tenantId, cartId, ownerHash, JSON.stringify({ zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" })],
      ),
    )) as Error;
    expect(site.message).toMatch(/insufficient stock/i);
    const { rows: cart } = await withSuperuser((c) => c.query<{ checkout_order_id: string | null }>("select checkout_order_id from public.carts where id = $1", [cartId]));
    expect(cart).toEqual([{ checkout_order_id: null }]);

    // PDV no caixa já aberto: recusado no servidor.
    const { rows: open } = await withSuperuser((c) => c.query<{ id: string }>("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [tenantId]));
    const pdv = (await expectPgError(
      asOwner("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 59.9)", [
        tenantId,
        open[0]!.id,
        randomUUID(),
        JSON.stringify([{ product_id: productId, variant_id: variantM, quantity: 1 }]),
      ]),
    )) as Error;
    expect(pdv.message).toMatch(/insufficient stock/i);

    // Nunca negativo; cada anúncio recebe zero, e o canal relido confere sem divergência.
    expect(await stocks()).toEqual([0, 0]);
    await deliverAll();
    expect(await channelQuantities()).toEqual(everyListing(0, 0));
    for (const conn of Object.values(conns)) {
      await service("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
        conn.connectionId,
        JSON.stringify([
          { external_item_id: conn.item, external_variation_id: conn.m, title: "Camiseta", variation_label: "Tamanho: M", item_status: "NORMAL", channel_stock: 0 },
          { external_item_id: conn.item, external_variation_id: conn.g, title: "Camiseta", variation_label: "Tamanho: G", item_status: "NORMAL", channel_stock: 0 },
        ]),
      ]);
      const { rows } = await asOwner("select * from public.sales_channel_stock_reconciliation($1, $2, true)", [tenantId, conn.connectionId]);
      expect(rows).toHaveLength(0);
    }
  });

  it("isolamento: outra loja não lê nem mexe no estoque, fila ou anúncios desta", async () => {
    // Saldo próprio deste caso: com zero, uma baixa indevida nem seria possível.
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 7 where variant_id = $1", [variantM]));
    await expectCode(
      asActor({ role: "authenticated", userId: fx.userBOwner }, (c) =>
        c.query("select public.sales_channel_set_stock_publish($1, $2, false)", [tenantId, conns.shopee.connectionId]),
      ),
      "42501",
    );
    await expectCode(
      asActor({ role: "authenticated", userId: fx.userBOwner }, (c) => c.query("select * from public.sales_channel_stock_reconciliation($1, $2, false)", [tenantId, conns.shopee.connectionId])),
      "42501",
    );
    const { rows } = await asActor({ role: "authenticated", userId: fx.userBOwner }, (c) =>
      c.query("select id from public.sales_channel_stock_publications where tenant_id = $1", [tenantId]),
    );
    expect(rows).toHaveLength(0);
    await expectCode(
      asActor({ role: "authenticated", userId: fx.userBOwner }, (c) =>
        c.query("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 59.9)", [
          tenantId,
          randomUUID(),
          randomUUID(),
          JSON.stringify([{ product_id: productId, variant_id: variantM, quantity: 1 }]),
        ]),
      ),
      "42501",
    );
    expect(await stock(variantM)).toBe(7);
  });
});
