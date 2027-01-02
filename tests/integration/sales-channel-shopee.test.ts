/**
 * Shopee no Postgres real (migration 20261222190000_shopee_channel.sql):
 * - pedido pago (READY_TO_SHIP com pay_time) baixa uma vez; reimportações e
 *   avanço de status (PROCESSED, SHIPPED, COMPLETED) não baixam de novo;
 * - UNPAID aguarda pagamento e só baixa quando pago;
 * - CANCELLED antes da coleta estorna uma vez; depois da coleta vai para
 *   revisão sem estorno;
 * - IN_CANCEL vai para revisão e volta ao normal se o cancelamento for
 *   recusado; TO_RETURN segue em revisão até o lojista decidir, mesmo com
 *   o pedido voltando a COMPLETED;
 * - deduplicação de notificações;
 * - catálogo por variação, vínculo antes da venda e reprocessamento;
 * - isolamento entre lojas.
 * Mercado Livre: coberto sem mudança por sales-channel-stock.test.ts.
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
  items: { item: string; variation?: string | null; quantity: number }[];
  logistics?: string | null;
}

let clock = Date.parse("2026-12-22T12:00:00.000Z");
function nextUpdate(): string {
  clock += 60_000;
  return new Date(clock).toISOString();
}

/** Mesmo formato que toUpsertPayload(mapShopeeOrder(...)) produz. */
function payload(order: OrderInput) {
  const known = order.logistics !== undefined && order.logistics !== null;
  return {
    external_order_id: order.id,
    external_pack_id: null,
    external_status: order.status,
    external_status_detail: null,
    vexo_status: null,
    currency: "BRL",
    total_amount: 100,
    paid_amount: order.payTime ? 100 : null,
    ordered_at: "2026-12-22T10:00:00.000Z",
    external_updated_at: nextUpdate(),
    external_closed_at: order.payTime ?? null,
    shipping_id: "OFG-1",
    shipment_known: known,
    shipment_status: known ? order.logistics : null,
    shipment_shipped_at: null,
    items: order.items.map((i) => ({
      external_item_id: i.item,
      external_variation_id: i.variation ?? null,
      seller_sku: null,
      title: "Bolsa",
      variation_label: i.variation ? `Cor ${i.variation}` : null,
      quantity: i.quantity,
      unit_price: 50,
      currency: "BRL",
    })),
  };
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Shopee: estoque, notificações e catálogo", { timeout: 60_000 }, () => {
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
    const account = `SHP-${tag}`;
    const { rows } = await asActor(
      { role: "service_role" },
      (c) =>
        c.query<{ id: string }>(
          "select public.sales_channel_connect($1, 'shopee', $2, 'Loja Shopee', 'BR', 'access-secret', 'refresh-secret', now() + interval '4 hours', now() + interval '30 days') as id",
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
         values ($1, 'shopee', $2, $3, $4, $5, $6, $7)`,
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

  it("pago baixa uma vez; reimportar e avançar o status não baixa de novo", async () => {
    const { store, bag, paidAt } = await ready("paid");
    const order = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 2 }] };
    expect(await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY" })).toBe("inserted");
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);
    await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY" });
    await importOrder(store, { ...order, status: "PROCESSED", logistics: "LOGISTICS_REQUEST_CREATED" });
    await importOrder(store, { ...order, status: "SHIPPED", logistics: "LOGISTICS_PICKUP_DONE" });
    await importOrder(store, { ...order, status: "COMPLETED", logistics: "LOGISTICS_DELIVERY_DONE" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);
    expect(await stockOf(bag.productId, bag.black)).toBe(5);
    expect((await movements(store, order.id)).map((m) => m.kind)).toEqual(["sale"]);
    expect((await orderState(store, order.id)).stock_status).toBe("applied");
  });

  it("UNPAID aguarda pagamento e baixa quando a Shopee confirma", async () => {
    const { store, bag, paidAt } = await ready("unpaid");
    const id = `SN-${randomUUID().slice(0, 8)}`;
    const items = [{ item: "800", variation: "11", quantity: 1 }];
    await importOrder(store, { id, status: "UNPAID", payTime: null, items });
    expect(await orderState(store, id)).toMatchObject({ stock_status: "none", stock_reason: "awaiting_payment" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
    await importOrder(store, { id, status: "READY_TO_SHIP", payTime: paidAt, items, logistics: "LOGISTICS_READY" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(9);
  });

  it("CANCELLED antes da coleta estorna uma única vez", async () => {
    const { store, bag, paidAt } = await ready("cancel-pre");
    const order = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 3 }] };
    await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(7);
    await importOrder(store, { ...order, status: "CANCELLED", logistics: "LOGISTICS_INVALID" });
    await importOrder(store, { ...order, status: "CANCELLED", logistics: "LOGISTICS_INVALID" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "reversed", stock_reason: "cancelled_before_shipment" });
    expect((await movements(store, order.id)).map((m) => m.kind)).toEqual(["sale", "reversal"]);
    // "Pago" atrasado depois do cancelamento não reabre a venda.
    await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
  });

  it("CANCELLED depois da coleta vai para revisão sem estorno automático", async () => {
    const { store, bag, paidAt } = await ready("cancel-post");
    const order = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 1 }] };
    await importOrder(store, { ...order, status: "SHIPPED", logistics: "LOGISTICS_PICKUP_DONE" });
    await importOrder(store, { ...order, status: "CANCELLED", logistics: "LOGISTICS_LOST" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(9);
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "review", stock_review_reason: "cancelled_after_shipment" });
    // Falha de coleta também não é tratada como "não saiu".
    const other = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 1 }] };
    await importOrder(store, { ...other, status: "PROCESSED", logistics: "LOGISTICS_REQUEST_CREATED" });
    await importOrder(store, { ...other, status: "CANCELLED", logistics: "LOGISTICS_PICKUP_FAILED" });
    expect((await orderState(store, other.id)).stock_review_reason).toBe("cancelled_after_shipment");
    // Sem pacote informado: envio desconhecido.
    const unknown = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 1 }] };
    await importOrder(store, { ...unknown, status: "READY_TO_SHIP" });
    await importOrder(store, { ...unknown, status: "CANCELLED" });
    expect((await orderState(store, unknown.id)).stock_review_reason).toBe("cancelled_shipment_unknown");
    expect(await stockOf(bag.productId, bag.blue)).toBe(7);
  });

  it("IN_CANCEL vai para revisão; cancelamento recusado volta ao normal sem nova baixa", async () => {
    const { store, bag, paidAt } = await ready("in-cancel");
    const order = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 2 }] };
    await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY" });
    await importOrder(store, { ...order, status: "IN_CANCEL", logistics: "LOGISTICS_READY" });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "review", stock_review_reason: "IN_CANCEL" });
    await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY" });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "applied", stock_review_reason: null });
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);
  });

  it("TO_RETURN segue em revisão com COMPLETED; devolver ao estoque estorna uma vez", async () => {
    const { store, bag, paidAt } = await ready("return");
    const order = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 1 }] };
    await importOrder(store, { ...order, status: "COMPLETED", logistics: "LOGISTICS_DELIVERY_DONE" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(9);
    await importOrder(store, { ...order, status: "TO_RETURN", logistics: "LOGISTICS_DELIVERY_DONE" });
    expect((await orderState(store, order.id)).stock_review_reason).toBe("TO_RETURN");
    await importOrder(store, { ...order, status: "COMPLETED", logistics: "LOGISTICS_DELIVERY_DONE" });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "review", stock_review_reason: "return_requested" });
    expect(await resolveReview(store, order.id, "restock")).toBe("reversed");
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
    await importOrder(store, { ...order, status: "COMPLETED", logistics: "LOGISTICS_DELIVERY_DONE" });
    expect((await orderState(store, order.id)).stock_status).toBe("reversed");
    expect(await stockOf(bag.productId, bag.blue)).toBe(10);
    expect((await movements(store, order.id)).map((m) => m.reason)).toEqual(["paid_order", "manual_restock"]);
  });

  it("pedido pago sem devolução continua sem poder voltar ao estoque", async () => {
    const { store, paidAt } = await ready("no-restock");
    const order = { id: `SN-${randomUUID().slice(0, 8)}`, payTime: paidAt, items: [{ item: "800", variation: "11", quantity: 1 }] };
    await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY" });
    await importOrder(store, { ...order, status: "READY_TO_SHIP", logistics: "LOGISTICS_READY", items: [{ item: "800", variation: "11", quantity: 2 }] });
    expect((await orderState(store, order.id)).stock_review_reason).toBe("quantity_changed");
    await expectCode(resolveReview(store, order.id, "restock"), "P0001");
  });

  it("notificação repetida é processada uma vez e a tabela não é acessível ao painel", async () => {
    const key = `3:600001:SN-${randomUUID().slice(0, 8)}:READY_TO_SHIP:1`;
    const record = () =>
      asActor(
        { role: "service_role" },
        (c) => c.query<{ id: string | null }>("select public.sales_channel_record_push('shopee', $1, 3, '600001', 'SN') as id", [key]),
        { commit: true },
      );
    const first = (await record()).rows[0]!.id;
    expect(first).not.toBeNull();
    // Sem conclusão: a nova tentativa pode processar.
    expect((await record()).rows[0]!.id).toBe(first);
    await asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_finish_push($1, 'processed')", [first]), { commit: true });
    expect((await record()).rows[0]!.id).toBeNull();
    const { rows } = await withSuperuser((c) => c.query<{ attempts: number }>("select attempts from public.sales_channel_push_events where dedupe_key = $1", [key]));
    expect(rows[0]!.attempts).toBe(3);

    const store = await newStore("push-acl");
    await expectCode(
      asActor({ role: "authenticated", userId: store.ownerId }, (c) => c.query("select public.sales_channel_record_push('shopee', 'x', 3, null, null)")),
      "42501",
    );
    await expectCode(asActor({ role: "authenticated", userId: store.ownerId }, (c) => c.query("select * from public.sales_channel_push_events")), "42501");
  });

  it("catálogo por variação: vínculo antes da venda, variação removida e pedido pendente reprocessado", async () => {
    const store = await newStore("catalog");
    const bag = await createBag(store.tenantId, 10, 5);
    const listing = (variation: string, label: string) => ({
      external_item_id: "900",
      external_variation_id: variation,
      title: "Bolsa de couro",
      item_sku: "BOL",
      variation_sku: `BOL-${label}`,
      variation_label: `Cor: ${label}`,
      item_status: "NORMAL",
      variation_status: "MODEL_NORMAL",
      channel_stock: 3,
      gtin: null,
      external_updated_at: "2026-12-22T09:00:00.000Z",
    });
    const upsert = (items: unknown[]) =>
      asActor(
        { role: "service_role" },
        (c) => c.query<{ n: number }>("select public.sales_channel_upsert_listings($1, $2::jsonb) as n", [store.connectionId, JSON.stringify(items)]),
        { commit: true },
      );
    expect((await upsert([listing("21", "Azul"), listing("22", "Preta"), listing("23", "Verde")])).rows[0]!.n).toBe(3);
    // Releitura sem a variação Verde: ela sai do catálogo visível.
    await upsert([listing("21", "Azul"), listing("22", "Preta")]);

    const asOwner = <T,>(sql: string, params: unknown[]) =>
      asActor({ role: "authenticated", userId: store.ownerId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
    const list = async (filter: string) =>
      (
        await asOwner<{ listing_id: string; external_variation_id: string; product_name: string | null; total_count: string }>(
          "select * from public.sales_channel_list_listings($1, 'shopee', $2, '', 50, 0)",
          [store.tenantId, filter],
        )
      ).rows;
    const all = await list("all");
    expect(all.map((r) => r.external_variation_id).sort()).toEqual(["21", "22"]);

    // Uma venda paga antes do vínculo fica pendente...
    const paidAt = await activate(store);
    const id = `SN-${randomUUID().slice(0, 8)}`;
    await importOrder(store, { id, status: "READY_TO_SHIP", payTime: paidAt, items: [{ item: "900", variation: "22", quantity: 1 }], logistics: "LOGISTICS_READY" });
    expect(await orderState(store, id)).toMatchObject({ stock_status: "pending", stock_reason: "no_link" });

    // ...e o vínculo pelo catálogo a reprocessa; a variação Azul também é vinculada sem venda.
    const black = all.find((r) => r.external_variation_id === "22")!;
    const blue = all.find((r) => r.external_variation_id === "21")!;
    expect((await asOwner<{ n: number }>("select public.sales_channel_link_listing($1, $2, $3, $4) as n", [store.tenantId, black.listing_id, bag.productId, bag.black])).rows[0]!.n).toBe(1);
    expect((await asOwner<{ n: number }>("select public.sales_channel_link_listing($1, $2, $3, $4) as n", [store.tenantId, blue.listing_id, bag.productId, bag.blue])).rows[0]!.n).toBe(0);
    expect(await stockOf(bag.productId, bag.black)).toBe(4);
    expect((await orderState(store, id)).stock_status).toBe("applied");
    expect((await list("unlinked")).length).toBe(0);
    expect((await list("linked")).map((r) => r.product_name)).toEqual(["Bolsa", "Bolsa"]);

    // A próxima venda da variação Azul já baixa direto.
    const next = `SN-${randomUUID().slice(0, 8)}`;
    await importOrder(store, { id: next, status: "READY_TO_SHIP", payTime: paidAt, items: [{ item: "900", variation: "21", quantity: 2 }], logistics: "LOGISTICS_READY" });
    expect(await stockOf(bag.productId, bag.blue)).toBe(8);

    // Produto com variação exige escolher a variação.
    await expectCode(asOwner("select public.sales_channel_link_listing($1, $2, $3, null)", [store.tenantId, blue.listing_id, bag.productId]), "P0001");
  });

  it("isolamento: outra loja não vê nem vincula o catálogo; painel não grava direto", async () => {
    const storeA = await newStore("iso-a");
    const storeB = await newStore("iso-b");
    const bagB = await createBag(storeB.tenantId, 1, 1);
    await asActor(
      { role: "service_role" },
      (c) =>
        c.query("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
          storeA.connectionId,
          JSON.stringify([{ external_item_id: "700", external_variation_id: "", title: "Anúncio A" }]),
        ]),
      { commit: true },
    );
    const { rows } = await withSuperuser((c) => c.query<{ id: string }>("select id from public.sales_channel_listings where connection_id = $1", [storeA.connectionId]));
    const listingA = rows[0]!.id;
    const asB = (sql: string, params: unknown[]) => asActor({ role: "authenticated", userId: storeB.ownerId }, (c) => c.query(sql, params));

    expect((await asB("select * from public.sales_channel_listings", [])).rows).toHaveLength(0);
    await expectCode(asB("select * from public.sales_channel_list_listings($1, 'shopee', 'all', '', 50, 0)", [storeA.tenantId]), "42501");
    await expectCode(asB("select public.sales_channel_link_listing($1, $2, $3, $4)", [storeB.tenantId, listingA, bagB.productId, bagB.blue]), "P0002");
    await expectCode(asB("select public.sales_channel_link_listing($1, $2, $3, $4)", [storeA.tenantId, listingA, bagB.productId, bagB.blue]), "42501");
    await expectCode(asB("update public.sales_channel_listings set title = 'x' where id = $1", [listingA]), "42501");
    await expectCode(asB("select public.sales_channel_upsert_listings($1, '[]'::jsonb)", [storeB.connectionId]), "42501");
  });
});
