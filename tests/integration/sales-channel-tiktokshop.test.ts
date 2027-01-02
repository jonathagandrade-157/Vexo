/**
 * TikTok Shop no Postgres real (migration 20261222210000_tiktokshop_channel.sql):
 * - baixa a partir de ON_HOLD (pago), uma única vez; avanço de status e
 *   reimportações não baixam de novo; UNPAID aguarda;
 * - CANCELLED antes da coleta estorna uma vez; depois da coleta, revisão;
 * - pedido de cancelamento do comprador (cancel_requested) vai para revisão
 *   sem mudar o status do pedido e volta ao normal se for recusado;
 * - variações diferentes baixam cada uma; kit/caixa surpresa sem
 *   identificador fica em revisão sem bloquear os outros itens;
 * - shop_cipher e cursor do catálogo: só o servidor grava;
 * - deduplicação de notificações e catálogo vinculado antes da venda;
 * - o card de vendas soma o TikTok Shop.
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

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("TikTok Shop: estoque, notificações, catálogo e loja", { timeout: 60_000 }, () => {
  let fx: Fixtures;

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    await pool.end();
  });

  async function newStore(label: string): Promise<Store> {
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
          "select public.sales_channel_connect($1, 'tiktokshop', $2, 'Loja TikTok', 'BR', 'access-secret', 'refresh-secret', now() + interval '4 hours', now() + interval '30 days') as id",
          [store.tenantId, account],
        ),
      { commit: true },
    );
    return { ...store, connectionId: rows[0]!.id, account };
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
         values ($1, 'tiktokshop', $2, $3, $4, $5, $6, $7)`,
        [store.tenantId, store.account, item, variation, productId, variantId, store.ownerId],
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

  const oid = () => `57${Math.floor(Math.random() * 1e15)}`;
  const shirt = (quantity: number, variation = "11") => [{ item: "800", variation, quantity }];

  it("ON_HOLD pago baixa uma vez; avançar o status e reimportar não baixa de novo", async () => {
    const { store, bag, paidAt } = await ready("paid");
    const order = { id: oid(), payTime: paidAt, items: shirt(2) };
    expect(await importOrder(store, { ...order, status: "ON_HOLD", pkg: "TO_FULFILL" })).toBe("inserted");
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);
    await importOrder(store, { ...order, status: "ON_HOLD", pkg: "TO_FULFILL" });
    await importOrder(store, { ...order, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL" });
    await importOrder(store, { ...order, status: "AWAITING_COLLECTION", pkg: "PROCESSING" });
    await importOrder(store, { ...order, status: "IN_TRANSIT", pkg: "FULFILLING", collectedAt: paidAt });
    await importOrder(store, { ...order, status: "COMPLETED", pkg: "COMPLETED", collectedAt: paidAt });
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);
    expect(await stockOf(bag.productId, bag.black)).toBe(5);
    expect((await movements(store, order.id)).map((m) => m.kind)).toEqual(["sale"]);
    expect((await orderState(store, order.id)).stock_status).toBe("applied");
  });

  it("UNPAID aguarda e baixa quando o pagamento é confirmado", async () => {
    const { store, bag, paidAt } = await ready("unpaid");
    const id = oid();
    await importOrder(store, { id, status: "UNPAID", payTime: null, items: shirt(1) });
    expect(await orderState(store, id)).toMatchObject({ stock_status: "none", stock_reason: "awaiting_payment" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
    await importOrder(store, { id, status: "AWAITING_SHIPMENT", payTime: paidAt, items: shirt(1), pkg: "TO_FULFILL" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(9);
  });

  it("CANCELLED antes da coleta estorna uma vez; pago atrasado não reabre", async () => {
    const { store, bag, paidAt } = await ready("cancel-pre");
    const order = { id: oid(), payTime: paidAt, items: shirt(3) };
    await importOrder(store, { ...order, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(7);
    await importOrder(store, { ...order, status: "CANCELLED", pkg: "CANCELLED" });
    await importOrder(store, { ...order, status: "CANCELLED", pkg: "CANCELLED" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "reversed", stock_reason: "cancelled_before_shipment" });
    expect((await movements(store, order.id)).map((m) => m.kind)).toEqual(["sale", "reversal"]);
    await importOrder(store, { ...order, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
  });

  it("CANCELLED depois da coleta ou sem pacote informado vai para revisão sem estorno", async () => {
    const { store, bag, paidAt } = await ready("cancel-post");
    const order = { id: oid(), payTime: paidAt, items: shirt(1) };
    await importOrder(store, { ...order, status: "IN_TRANSIT", pkg: "FULFILLING", collectedAt: paidAt });
    await importOrder(store, { ...order, status: "CANCELLED", pkg: "FULFILLING", collectedAt: paidAt });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "review", stock_review_reason: "cancelled_after_shipment" });
    const unknown = { id: oid(), payTime: paidAt, items: shirt(1) };
    await importOrder(store, { ...unknown, status: "AWAITING_SHIPMENT" });
    await importOrder(store, { ...unknown, status: "CANCELLED" });
    expect((await orderState(store, unknown.id)).stock_review_reason).toBe("cancelled_shipment_unknown");
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);
  });

  it("pedido de cancelamento do comprador: revisão; recusado volta ao normal; aceito antes da coleta estorna", async () => {
    const { store, bag, paidAt } = await ready("cancel-request");
    const order = { id: oid(), payTime: paidAt, items: shirt(2) };
    await importOrder(store, { ...order, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL" });
    await importOrder(store, { ...order, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL", detail: "cancel_requested" });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "review", stock_review_reason: "cancel_requested" });
    await importOrder(store, { ...order, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL" });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "applied", stock_review_reason: null });
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);

    await importOrder(store, { ...order, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL", detail: "cancel_requested" });
    await importOrder(store, { ...order, status: "CANCELLED", pkg: "CANCELLED" });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "reversed", stock_reason: "cancelled_before_shipment" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);

    // Pedido de cancelamento ainda sem pagamento: nada a revisar.
    const unpaid = { id: oid(), items: shirt(1) };
    await importOrder(store, { ...unpaid, status: "UNPAID", payTime: null, detail: "cancel_requested" });
    expect((await orderState(store, unpaid.id)).stock_status).toBe("none");
  });

  it("variações diferentes baixam cada uma; kit sem identificador fica em revisão sem travar o resto", async () => {
    const { store, bag, paidAt } = await ready("variants");
    await seedLink(store, "800", "12", bag.productId, bag.black);
    const id = oid();
    await importOrder(store, {
      id,
      status: "AWAITING_SHIPMENT",
      payTime: paidAt,
      pkg: "TO_FULFILL",
      items: [
        { item: "800", variation: "11", quantity: 1 },
        { item: "800", variation: "12", quantity: 2 },
        { item: null, variation: null, quantity: 1 },
      ],
    });
    expect(await stockOf(bag.productId, bag.blue)).toBe(9);
    expect(await stockOf(bag.productId, bag.black)).toBe(3);
    expect(await orderState(store, id)).toMatchObject({ stock_status: "review", stock_review_reason: "missing_listing_id" });
  });

  it("shop_cipher e cursor do catálogo: só o servidor grava; cipher só em conexão TikTok", async () => {
    const store = await newStore("cipher");
    const asService = (sql: string, params: unknown[]) => asActor({ role: "service_role" }, (c) => c.query(sql, params), { commit: true });
    await asService("select public.sales_channel_set_shop_cipher($1, $2)", [store.connectionId, "ROW_cipher"]);
    await asService("select public.sales_channel_set_catalog_cursor($1, $2)", [store.connectionId, "b2Zmc2V0PTUw"]);
    let { rows } = await withSuperuser((c) =>
      c.query<{ shop_cipher: string; catalog_cursor: string | null }>("select shop_cipher, catalog_cursor from public.sales_channel_connections where id = $1", [store.connectionId]),
    );
    expect(rows[0]).toEqual({ shop_cipher: "ROW_cipher", catalog_cursor: "b2Zmc2V0PTUw" });
    await asService("select public.sales_channel_set_catalog_cursor($1, null)", [store.connectionId]);
    ({ rows } = await withSuperuser((c) =>
      c.query<{ shop_cipher: string; catalog_cursor: string | null }>("select shop_cipher, catalog_cursor from public.sales_channel_connections where id = $1", [store.connectionId]),
    ));
    expect(rows[0]!.catalog_cursor).toBeNull();

    // Conexão de outro canal não recebe cipher.
    const other = await withSuperuser(async (c) => {
      const r = await c.query<{ id: string }>("select id from public.sales_channel_connections where channel <> 'tiktokshop' limit 1");
      return r.rows[0]?.id ?? null;
    });
    if (other) {
      await asService("select public.sales_channel_set_shop_cipher($1, 'x')", [other]);
      const r = await withSuperuser((c) => c.query<{ shop_cipher: string | null }>("select shop_cipher from public.sales_channel_connections where id = $1", [other]));
      expect(r.rows[0]!.shop_cipher).toBeNull();
    }

    for (const sql of ["select public.sales_channel_set_shop_cipher($1, 'x')", "select public.sales_channel_set_catalog_cursor($1, 'x')"]) {
      await expectCode(asActor({ role: "authenticated", userId: store.ownerId }, (c) => c.query(sql, [store.connectionId])), "42501");
    }
  });

  it("notificação repetida do TikTok Shop é processada uma vez", async () => {
    const key = `n:${randomUUID()}`;
    const record = () =>
      asActor(
        { role: "service_role" },
        (c) => c.query<{ id: string | null }>("select public.sales_channel_record_push('tiktokshop', $1, 1, '7494049642642441621', '576486316948490001') as id", [key]),
        { commit: true },
      );
    const first = (await record()).rows[0]!.id;
    expect(first).not.toBeNull();
    await asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_finish_push($1, 'processed')", [first]), { commit: true });
    expect((await record()).rows[0]!.id).toBeNull();
  });

  it("produto lido do catálogo é vinculado antes da primeira venda", async () => {
    const store = await newStore("catalog");
    const bag = await createBag(store.tenantId, 10, 5);
    await asActor(
      { role: "service_role" },
      (c) =>
        c.query("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
          store.connectionId,
          JSON.stringify([
            { external_item_id: "1729592969712207008", external_variation_id: "1729592969712207012", title: "Camiseta", variation_label: "Cor: Azul", channel_stock: 4 },
          ]),
        ]),
      { commit: true },
    );
    const asOwner = (sql: string, params: unknown[]) => asActor({ role: "authenticated", userId: store.ownerId }, (c) => c.query(sql, params), { commit: true });
    const { rows } = await asOwner("select * from public.sales_channel_list_listings($1, 'tiktokshop', 'unlinked', '', 50, 0)", [store.tenantId]);
    expect(rows).toHaveLength(1);
    await asOwner("select public.sales_channel_link_listing($1, $2, $3, $4)", [store.tenantId, rows[0]!.listing_id, bag.productId, bag.blue]);
    const paidAt = await activate(store);
    const id = oid();
    await importOrder(store, {
      id,
      status: "AWAITING_SHIPMENT",
      payTime: paidAt,
      pkg: "TO_FULFILL",
      items: [{ item: "1729592969712207008", variation: "1729592969712207012", quantity: 1 }],
    });
    expect(await stockOf(bag.productId, bag.blue)).toBe(9);
    expect((await orderState(store, id)).stock_status).toBe("applied");
  });

  it("o card de vendas soma o pedido pago do TikTok Shop e tira o cancelado", async () => {
    const { store, paidAt } = await ready("summary");
    const paid = { id: oid(), payTime: paidAt, items: shirt(1) };
    const cancelled = { id: oid(), payTime: paidAt, items: shirt(1) };
    await importOrder(store, { ...paid, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL" });
    await importOrder(store, { ...cancelled, status: "AWAITING_SHIPMENT", pkg: "TO_FULFILL" });
    await importOrder(store, { ...cancelled, status: "CANCELLED", pkg: "CANCELLED" });
    const { rows } = await asActor({ role: "authenticated", userId: store.ownerId }, (c) =>
      c.query<{ sold_count: string; sold_amount: string }>("select sold_count, sold_amount from public.sales_summary($1, 'today') where channel = 'tiktokshop'", [store.tenantId]),
    );
    expect(rows).toHaveLength(1);
    expect(Number(rows[0]!.sold_count)).toBe(1);
    expect(Number(rows[0]!.sold_amount)).toBe(100);
  });
});
