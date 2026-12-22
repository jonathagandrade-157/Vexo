/**
 * Distribuição do estoque VEXO aos canais (migration 20261222220000):
 * - desligada por padrão: mudança de estoque não enfileira nada;
 * - ligar publica o saldo atual dos anúncios vinculados (valor absoluto);
 * - venda no Mercado Livre baixa o estoque e enfileira o novo saldo para a
 *   Shopee (mesma variação), sem tocar em conexão desligada;
 * - zeros primeiro; mudança durante o envio reenfileira; espera crescente
 *   em falha; bloqueio só até a próxima mudança;
 * - só o servidor reserva e conclui envios; só quem gerencia liga.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

interface Store {
  channel?: string;
  tenantId: string;
  ownerId: string;
  connectionId: string;
  account: string;
}

interface OrderInput {
  id: string;
  status: string;
  payTime?: string | null;
  detail?: string | null;
  items: { item: string | null; variation?: string | null; quantity: number }[];
  /** package_status mais avançado; undefined = sem pacote informado. */
  pkg?: string | null;
  collectedAt?: string | null;
}

let clock = Date.parse("2026-12-22T12:00:00.000Z");
function nextUpdate(): string {
  clock += 60_000;
  return new Date(clock).toISOString();
}

/** Mesmo formato que toUpsertPayload(mapTikTokShopOrder(...)) produz. */
function payload(order: OrderInput) {
  const known = order.pkg !== undefined && order.pkg !== null;
  return {
    external_order_id: order.id,
    external_pack_id: null,
    external_status: order.status,
    external_status_detail: order.detail ?? null,
    vexo_status: null,
    currency: "BRL",
    total_amount: 100,
    paid_amount: order.payTime ? 100 : null,
    ordered_at: "2026-12-22T10:00:00.000Z",
    external_updated_at: nextUpdate(),
    external_closed_at: order.payTime ?? null,
    shipping_id: null,
    shipment_known: known,
    shipment_status: known ? order.pkg : null,
    shipment_shipped_at: order.collectedAt ?? null,
    items: order.items.map((i) => ({
      external_item_id: i.item,
      external_variation_id: i.variation ?? null,
      seller_sku: null,
      title: "Camiseta",
      variation_label: i.variation ? `Cor ${i.variation}` : null,
      quantity: i.quantity,
      unit_price: 50,
      currency: "BRL",
    })),
  };
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Distribuição de estoque aos canais (desligada por padrão)", { timeout: 60_000 }, () => {
  let fx: Fixtures;

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    await pool.end();
  });

  async function newStore(label: string, channel = "tiktokshop"): Promise<Store> {
    const tag = `${label}-${runId}-${randomUUID().slice(0, 6)}`;
    const store = await withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-${tag}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>(
        "insert into public.tenants (name, slug, created_by) values ($1, $2, $3) returning id",
        [`Loja ${label}`, `loja-${tag}`, owner.rows[0]!.id],
      );
      const tenantId = tenant.rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3)", [tenantId, owner.rows[0]!.id, fx.roleIds.OWNER]);
      await giveUnlimitedPlan(c, [tenantId]);
      return { tenantId, ownerId: owner.rows[0]!.id };
    });
    // Conta não numérica: o reset de sales-channels.test.ts só limpa contas numéricas.
    const account = `TTS-${tag}`;
    const { rows } = await asActor(
      { role: "service_role" },
      (c) =>
        c.query<{ id: string }>(
          "select public.sales_channel_connect($1, $3, $2, 'Loja', 'BR', 'access-secret', 'refresh-secret', now() + interval '4 hours', now() + interval '30 days') as id",
          [store.tenantId, account, channel],
        ),
      { commit: true },
    );
    return { ...store, connectionId: rows[0]!.id, account, channel };
  }

  /** Bolsa com variações Azul e Preta, estoque controlado. */
  async function createBag(tenantId: string, stockBlue: number, stockBlack: number) {
    return withSuperuser(async (c) => {
      const product = await c.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Bolsa', $2, 90, 'active') returning id",
        [tenantId, `bolsa-${runId}-${randomUUID().slice(0, 8)}`],
      );
      const productId = product.rows[0]!.id;
      const color = await c.query<{ id: string }>(
        "insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Cor', 0) returning id",
        [tenantId, productId],
      );
      const variant = async (value: string, position: number, stock: number) => {
        const v = await c.query<{ id: string }>(
          "insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id",
          [tenantId, color.rows[0]!.id, value, position],
        );
        const row = await c.query<{ id: string }>(
          `insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active)
           values ($1, $2, $3, 90, $4::uuid[], true) returning id`,
          [tenantId, productId, `BOL-${value}-${randomUUID().slice(0, 6)}`, [v.rows[0]!.id]],
        );
        await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, $4)", [
          tenantId,
          productId,
          row.rows[0]!.id,
          stock,
        ]);
        return row.rows[0]!.id;
      };
      return { productId, blue: await variant("Azul", 0, stockBlue), black: await variant("Preta", 1, stockBlack) };
    });
  }

  async function stockOf(productId: string, variantId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ stock_quantity: number }>("select stock_quantity from public.product_inventory where product_id = $1 and variant_id = $2", [productId, variantId]),
    );
    return rows[0]!.stock_quantity;
  }

  async function importOrder(store: Store, order: OrderInput) {
    const { rows } = await asActor(
      { role: "service_role" },
      (c) => c.query<{ r: string }>("select public.sales_channel_upsert_order($1, $2::jsonb) as r", [store.connectionId, JSON.stringify(payload(order))]),
      { commit: true },
    );
    return rows[0]!.r;
  }

  async function activate(store: Store) {
    await asActor(
      { role: "authenticated", userId: store.ownerId },
      (c) => c.query("select public.sales_channel_set_stock_sync($1, $2, true)", [store.tenantId, store.connectionId]),
      { commit: true },
    );
    const { rows } = await withSuperuser((c) =>
      c.query<{ t: Date }>("select max(started_at) + interval '1 second' as t from public.sales_channel_stock_activations where connection_id = $1", [
        store.connectionId,
      ]),
    );
    return rows[0]!.t.toISOString();
  }

  async function seedLink(store: Store, item: string, variation: string, productId: string, variantId: string) {
    await withSuperuser((c) =>
      c.query(
        `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id, confirmed_by)
         values ($1, $8, $2, $3, $4, $5, $6, $7)`,
        [store.tenantId, store.account, item, variation, productId, variantId, store.ownerId, store.channel ?? "tiktokshop"],
      ),
    );
  }

  async function orderState(store: Store, externalId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ id: string; stock_status: string; stock_reason: string | null; stock_review_reason: string | null }>(
        "select id, stock_status, stock_reason, stock_review_reason from public.sales_channel_orders where external_account_id = $1 and external_order_id = $2",
        [store.account, externalId],
      ),
    );
    return rows[0]!;
  }

  async function movements(store: Store, externalId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ kind: string; quantity: number; reason: string }>(
        `select m.kind, m.quantity, m.reason from public.sales_channel_stock_movements m
           join public.sales_channel_orders o on o.id = m.order_id
          where o.external_account_id = $1 and o.external_order_id = $2 order by m.created_at, m.kind`,
        [store.account, externalId],
      ),
    );
    return rows;
  }

  async function resolveReview(store: Store, externalId: string, decision: "restock" | "keep") {
    const state = await orderState(store, externalId);
    const { rows } = await asActor(
      { role: "authenticated", userId: store.ownerId },
      (c) => c.query<{ r: string }>("select public.sales_channel_resolve_stock_review($1, $2, $3) as r", [store.tenantId, state.id, decision]),
      { commit: true },
    );
    return rows[0]!.r;
  }

  /** Loja com bolsa (10 azuis, 5 pretas), vínculo da variação azul e atualização ativa. */
  async function ready(label: string) {
    const store = await newStore(label);
    const bag = await createBag(store.tenantId, 10, 5);
    await seedLink(store, "800", "11", bag.productId, bag.blue);
    const paidAt = await activate(store);
    return { store, bag, paidAt };
  }

  interface Pub {
    id: string;
    connection_id: string;
    external_item_id: string;
    external_variation_id: string;
    desired_quantity: number;
    status: string;
    attempts: number;
    confirmed_quantity: number | null;
    last_error_code: string | null;
    next_attempt_at: Date;
  }

  async function pubs(store: Store) {
    const { rows } = await withSuperuser((c) =>
      c.query<Pub>("select * from public.sales_channel_stock_publications where connection_id = $1 order by external_item_id, external_variation_id", [store.connectionId]),
    );
    return rows;
  }

  async function setPublish(store: Store, enabled: boolean) {
    const { rows } = await asActor(
      { role: "authenticated", userId: store.ownerId },
      (c) => c.query<{ r: { enabled: boolean; queued: number } }>("select public.sales_channel_set_stock_publish($1, $2, $3) as r", [store.tenantId, store.connectionId, enabled]),
      { commit: true },
    );
    return rows[0]!.r;
  }

  async function setStock(productId: string, variantId: string, qty: number) {
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = $3 where product_id = $1 and variant_id = $2", [productId, variantId, qty]));
  }

  const service = <T,>(sql: string, params: unknown[]) =>
    asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });

  /** Reserva só as linhas desta loja (outras lojas de teste podem ter fila). */
  async function claimMine(store: Store) {
    const { rows } = await service<{ id: string; claim_token: string; connection_id: string; desired_quantity: number }>(
      "select * from public.sales_channel_claim_stock_publications(100)",
      [],
    );
    const mine = rows.filter((r) => r.connection_id === store.connectionId);
    // Devolve as de outras lojas para não interferir.
    for (const r of rows.filter((r) => r.connection_id !== store.connectionId)) {
      await service("update public.sales_channel_stock_publications set status = 'pending', claimed_at = null where id = $1", [r.id]);
    }
    return mine;
  }

  const finish = (job: { id: string; claim_token: string }, sent: number, outcome: string, code: string | null = null) =>
    service<{ r: string }>("select public.sales_channel_finish_stock_publication($1, $2, $3, $4, $5) as r", [job.id, job.claim_token, sent, outcome, code]).then(
      (r) => r.rows[0]!.r,
    );

  it("desligada por padrão: mudança de estoque não enfileira nada", async () => {
    const store = await newStore("off", "shopee");
    const bag = await createBag(store.tenantId, 10, 5);
    await seedLink(store, "800", "11", bag.productId, bag.blue);
    await setStock(bag.productId, bag.blue, 7);
    expect(await pubs(store)).toHaveLength(0);
    const { rows } = await withSuperuser((c) => c.query<{ stock_publish_enabled: boolean }>("select stock_publish_enabled from public.sales_channel_connections where id = $1", [store.connectionId]));
    expect(rows[0]!.stock_publish_enabled).toBe(false);
  });

  it("ligar publica o saldo atual; nova mudança grava o valor absoluto; confirmação fecha", async () => {
    const store = await newStore("on", "shopee");
    const bag = await createBag(store.tenantId, 10, 5);
    await seedLink(store, "800", "11", bag.productId, bag.blue);
    await seedLink(store, "800", "12", bag.productId, bag.black);
    const { rows: preview } = await asActor({ role: "authenticated", userId: store.ownerId }, (c) =>
      c.query<{ linked: string; to_zero: string; untracked: string }>("select * from public.sales_channel_stock_publish_preview($1, $2)", [store.tenantId, store.connectionId]),
    );
    expect(preview[0]).toMatchObject({ linked: "2", to_zero: "0", untracked: "0" });
    expect((await setPublish(store, true)).queued).toBe(2);
    expect((await pubs(store)).map((p) => [p.external_variation_id, p.desired_quantity, p.status])).toEqual([
      ["11", 10, "pending"],
      ["12", 5, "pending"],
    ]);

    const claimed = await claimMine(store);
    expect(claimed).toHaveLength(2);
    for (const job of claimed) expect(await finish(job, job.desired_quantity, "confirmed")).toBe("confirmed");

    await setStock(bag.productId, bag.blue, 6);
    await setStock(bag.productId, bag.blue, 4);
    const blue = (await pubs(store)).find((p) => p.external_variation_id === "11")!;
    expect(blue).toMatchObject({ desired_quantity: 4, status: "pending", confirmed_quantity: 10 });
    // Voltar ao valor já confirmado não gera envio.
    await setStock(bag.productId, bag.black, 5);
    expect((await pubs(store)).find((p) => p.external_variation_id === "12")!.status).toBe("confirmed");
  });

  it("venda no Mercado Livre baixa o estoque e enfileira o novo saldo para a Shopee", async () => {
    const ml = await newStore("ml-sale", "mercadolivre");
    const bag = await createBag(ml.tenantId, 10, 5);
    await seedLink(ml, "MLB900", "77", bag.productId, bag.blue);
    const paidAt = await activate(ml);
    // Mesma loja VEXO conectada também à Shopee, com envio ligado.
    const { rows } = await asActor(
      { role: "service_role" },
      (c) =>
        c.query<{ id: string }>(
          "select public.sales_channel_connect($1, 'shopee', $2, 'Loja Shopee', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id",
          [ml.tenantId, `SHP-${randomUUID().slice(0, 8)}`],
        ),
      { commit: true },
    );
    const { rows: acc } = await withSuperuser((c) => c.query<{ external_account_id: string }>("select external_account_id from public.sales_channel_connections where id = $1", [rows[0]!.id]));
    const shopee: Store = { ...ml, channel: "shopee", connectionId: rows[0]!.id, account: acc[0]!.external_account_id };
    await seedLink(shopee, "555", "12", bag.productId, bag.blue);
    await setPublish(shopee, true);
    await finish((await claimMine(shopee))[0]!, 10, "confirmed");

    // Pedido pago do Mercado Livre (mesmo formato do upsert real).
    const order = {
      external_order_id: String(Date.now()),
      external_pack_id: null,
      external_status: "paid",
      external_status_detail: null,
      vexo_status: null,
      currency: "BRL",
      total_amount: 100,
      paid_amount: 100,
      ordered_at: paidAt,
      external_updated_at: paidAt,
      external_closed_at: paidAt,
      shipping_id: null,
      shipment_known: false,
      shipment_status: null,
      shipment_shipped_at: null,
      items: [{ external_item_id: "MLB900", external_variation_id: "77", seller_sku: null, title: "Bolsa", variation_label: null, quantity: 2, unit_price: 50, currency: "BRL" }],
    };
    await asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_upsert_order($1, $2::jsonb)", [ml.connectionId, JSON.stringify(order)]), { commit: true });
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);
    expect((await pubs(shopee))[0]).toMatchObject({ desired_quantity: 8, status: "pending" });
    // A conexão do Mercado Livre não tem envio ligado: nada na fila dela.
    expect(await pubs(ml)).toHaveLength(0);
  });

  it("zeros primeiro; mudança durante o envio reenfileira; falha espera; bloqueio até a próxima mudança", async () => {
    const store = await newStore("queue", "shopee");
    const bag = await createBag(store.tenantId, 10, 5);
    await seedLink(store, "800", "11", bag.productId, bag.blue);
    await seedLink(store, "800", "12", bag.productId, bag.black);
    await setStock(bag.productId, bag.black, 0);
    await setPublish(store, true);
    const first = await claimMine(store);
    expect(first.map((j) => j.desired_quantity)).toEqual([0, 10]);

    // Estoque muda enquanto o envio de 10 está em andamento.
    await setStock(bag.productId, bag.blue, 9);
    const blueJob = first.find((j) => j.desired_quantity === 10)!;
    expect(await finish(blueJob, 10, "confirmed")).toBe("pending");
    const zeroJob = first.find((j) => j.desired_quantity === 0)!;
    expect(await finish(zeroJob, 0, "retry", "server_error")).toBe("failed");
    const failed = (await pubs(store)).find((p) => p.external_variation_id === "12")!;
    expect(failed.attempts).toBe(1);
    expect(failed.next_attempt_at.getTime()).toBeGreaterThan(Date.now() + 30_000);
    // Em espera: não é reservada de novo agora.
    const again = await claimMine(store);
    expect(again.map((j) => j.desired_quantity)).toEqual([9]);
    expect(await finish(again[0]!, 9, "blocked", "model_rejected")).toBe("blocked");
    expect(await claimMine(store)).toHaveLength(0);
    await setStock(bag.productId, bag.blue, 8);
    expect((await pubs(store)).find((p) => p.external_variation_id === "11")).toMatchObject({ status: "pending", desired_quantity: 8, last_error_code: "model_rejected" });

    // Desligar: a fila fica, mas nada é reservado.
    await setPublish(store, false);
    expect(await claimMine(store)).toHaveLength(0);
  });

  it("10→9→8 com envio velho concluindo por último termina em 8 no canal", async () => {
    const store = await newStore("stale", "shopee");
    const bag = await createBag(store.tenantId, 10, 5);
    await seedLink(store, "800", "11", bag.productId, bag.blue);
    await setPublish(store, true);
    const [first] = await claimMine(store); // envia 10
    await finish(first!, 10, "confirmed");

    await setStock(bag.productId, bag.blue, 9);
    const [stale] = await claimMine(store); // worker A envia 9 e trava
    // Reserva presa há mais de 10 minutos: outro worker assume.
    await withSuperuser((c) => c.query("update public.sales_channel_stock_publications set claimed_at = now() - interval '11 minutes' where id = $1", [stale!.id]));
    await setStock(bag.productId, bag.blue, 8);
    const [fresh] = await claimMine(store); // worker B envia 8
    expect(fresh!.desired_quantity).toBe(8);
    expect(await finish(fresh!, 8, "confirmed")).toBe("confirmed");
    // A conclui depois (o canal pode ter ficado com 9): volta para a fila.
    expect(await finish(stale!, 9, "confirmed")).toBe("pending");
    const [resend] = await claimMine(store);
    expect(resend!.desired_quantity).toBe(8);
    expect(await finish(resend!, 8, "confirmed")).toBe("confirmed");
    expect((await pubs(store))[0]).toMatchObject({ status: "confirmed", confirmed_quantity: 8, last_error_code: null });

    // Envio velho que termina enquanto o novo ainda está em andamento:
    // o novo, ao concluir, reenfileira para garantir o valor vigente.
    await setStock(bag.productId, bag.blue, 7);
    const [old] = await claimMine(store);
    await withSuperuser((c) => c.query("update public.sales_channel_stock_publications set claimed_at = now() - interval '11 minutes' where id = $1", [old!.id]));
    const [current] = await claimMine(store);
    expect(await finish(old!, 7, "confirmed")).toBe("stale");
    expect(await finish(current!, 7, "confirmed")).toBe("pending");
  });

  it("última unidade vendida em dois canais: o segundo pedido fica preservado e visível, o saldo não fica negativo", async () => {
    const ml = await newStore("last-unit", "mercadolivre");
    const bag = await createBag(ml.tenantId, 1, 0);
    await seedLink(ml, "MLB1", "1", bag.productId, bag.blue);
    await seedLink(ml, "MLB2", "1", bag.productId, bag.blue);
    const paidAt = await activate(ml);
    const sale = (id: string, item: string) => ({
      external_order_id: id,
      external_pack_id: null,
      external_status: "paid",
      external_status_detail: null,
      vexo_status: null,
      currency: "BRL",
      total_amount: 50,
      paid_amount: 50,
      ordered_at: paidAt,
      external_updated_at: paidAt,
      external_closed_at: paidAt,
      shipping_id: null,
      shipment_known: false,
      shipment_status: null,
      shipment_shipped_at: null,
      items: [{ external_item_id: item, external_variation_id: "1", seller_sku: null, title: "Bolsa", variation_label: null, quantity: 1, unit_price: 50, currency: "BRL" }],
    });
    const upsert = (o: unknown) =>
      asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_upsert_order($1, $2::jsonb)", [ml.connectionId, JSON.stringify(o)]), { commit: true });
    const a = String(Date.now());
    const b = String(Date.now() + 1);
    await upsert(sale(a, "MLB1"));
    await upsert(sale(b, "MLB2"));
    expect(await stockOf(bag.productId, bag.blue)).toBe(0);
    expect(await orderState(ml, a)).toMatchObject({ stock_status: "applied" });
    expect(await orderState(ml, b)).toMatchObject({ stock_status: "pending", stock_reason: "insufficient_stock" });
  });

  it("só o servidor reserva e conclui; o painel só lê; ligar exige conexão ativa e permissão", async () => {
    const store = await newStore("acl", "shopee");
    const asOwner = (sql: string, params: unknown[]) => asActor({ role: "authenticated", userId: store.ownerId }, (c) => c.query(sql, params));
    await expectCode(asOwner("select public.sales_channel_claim_stock_publications(10)", []), "42501");
    await expectCode(asOwner("select public.sales_channel_finish_stock_publication($1, $1, 1, 'confirmed', null)", [randomUUID()]), "42501");
    await expectCode(asOwner("update public.sales_channel_stock_publications set desired_quantity = 1", []), "42501");
    await expectCode(asOwner("update public.sales_channel_connections set stock_publish_enabled = true where id = $1", [store.connectionId]), "42501");

    const other = await newStore("acl-other", "shopee");
    await expectCode(
      asActor({ role: "authenticated", userId: other.ownerId }, (c) => c.query("select public.sales_channel_set_stock_publish($1, $2, true)", [store.tenantId, store.connectionId])),
      "42501",
    );
    await expectCode(
      asActor({ role: "authenticated", userId: other.ownerId }, (c) => c.query("select public.sales_channel_set_stock_publish($1, $2, true)", [other.tenantId, store.connectionId])),
      "P0002",
    );
    await withSuperuser((c) => c.query("update public.sales_channel_connections set status = 'needs_reconnection' where id = $1", [store.connectionId]));
    await expectCode(asOwner("select public.sales_channel_set_stock_publish($1, $2, true)", [store.tenantId, store.connectionId]), "P0001");
  });
});
