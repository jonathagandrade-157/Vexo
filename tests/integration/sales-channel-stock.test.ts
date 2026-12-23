/**
 * Estoque dos canais de venda — o que só o Postgres real prova (migration
 * 20261222180000_sales_channel_stock.sql):
 * - 10 camisetas pretas M: PDV vende 1, pedido pago de 2 importado → 7;
 *   reimportar mantém 7; cancelamento integral antes do envio → 9, repetido
 *   → 9; camiseta G intacta;
 * - importações simultâneas, PDV × venda externa pela última unidade;
 * - pago antes do vínculo e reprocessado depois; pedido histórico;
 * - cancelamento antes da primeira baixa e "pago" atrasado;
 * - cancelamento após envio sem retorno confirmado fica em revisão;
 * - ativar → pausar → reativar, com cancelamento durante a pausa;
 * - identidade pedido + anúncio + variação, mudança de quantidade e troca
 *   de vínculo depois da venda;
 * - isolamento entre lojas e permissões.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

/** Falha do Postgres com o SQLSTATE esperado (expectPgError só garante que falhou). */
async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

interface Store {
  tenantId: string;
  ownerId: string;
  managerId: string;
  connectionId: string;
  account: string;
}

interface Shirt {
  productId: string;
  variantM: string;
  variantG: string;
}

interface ItemInput {
  item: string;
  variation?: string | null;
  quantity: number;
  sku?: string | null;
}

interface OrderInput {
  id: string;
  status: string;
  closedAt?: string | null;
  updatedAt: string;
  items: ItemInput[];
  shippingId?: string | null;
  shipment?: { status: string | null; shippedAt: string | null } | null;
}

interface OrderState {
  id: string;
  external_status: string;
  stock_status: string;
  stock_reason: string | null;
  stock_review_reason: string | null;
  stock_cancelled_at: string | null;
}

let clock = Date.parse("2026-12-22T12:00:00.000Z");
/** Versões sempre crescentes de last_updated para as reimportações. */
function nextUpdate(): string {
  clock += 60_000;
  return new Date(clock).toISOString();
}

function payload(order: OrderInput) {
  const known = order.shipment !== undefined && order.shipment !== null;
  return {
    external_order_id: order.id,
    external_status: order.status,
    vexo_status: order.status === "paid" ? "PAID" : order.status === "cancelled" ? "CANCELLED" : null,
    currency: "BRL",
    total_amount: 100,
    paid_amount: order.status === "paid" ? 100 : 0,
    ordered_at: "2026-12-22T10:00:00.000Z",
    external_updated_at: order.updatedAt,
    external_closed_at: order.closedAt ?? null,
    shipping_id: order.shippingId ?? "SHIP-1",
    shipment_known: known,
    shipment_status: known ? order.shipment!.status : null,
    shipment_shipped_at: known ? order.shipment!.shippedAt : null,
    items: order.items.map((i) => ({
      external_item_id: i.item,
      external_variation_id: i.variation ?? null,
      seller_sku: i.sku ?? null,
      title: "Camiseta Básica",
      variation_label: i.variation ? `Variação ${i.variation}` : null,
      quantity: i.quantity,
      unit_price: 50,
    })),
  };
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Estoque dos canais de venda", { timeout: 60_000 }, () => {
  let fx: Fixtures;

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    await pool.end();
  });

  /** Loja nova com OWNER, MANAGER e uma conexão Mercado Livre própria (histórico de ativação isolado). */
  async function newStore(label: string): Promise<Store> {
    const tag = `${label}-${runId}-${randomUUID().slice(0, 6)}`;
    const store = await withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-${tag}@fixtures.test`]);
      const manager = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`manager-${tag}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>(
        "insert into public.tenants (name, slug, created_by) values ($1, $2, $3) returning id",
        [`Loja ${label}`, `loja-${tag}`, owner.rows[0]!.id],
      );
      const tenantId = tenant.rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [
        tenantId,
        owner.rows[0]!.id,
        fx.roleIds.OWNER,
        manager.rows[0]!.id,
        fx.roleIds.MANAGER,
      ]);
      await giveUnlimitedPlan(c, [tenantId]);
      return { tenantId, ownerId: owner.rows[0]!.id, managerId: manager.rows[0]!.id };
    });
    const account = `ML-${tag}`;
    const { rows } = await asActor(
      { role: "service_role" },
      (c) =>
        c.query<{ id: string }>(
          "select public.sales_channel_connect($1, 'mercadolivre', $2, 'LOJA_TESTE', 'MLB', 'access-secret', 'refresh-secret', now() + interval '6 hours', now() + interval '180 days') as id",
          [store.tenantId, account],
        ),
      { commit: true },
    );
    return { ...store, connectionId: rows[0]!.id, account };
  }

  async function createShirt(tenantId: string, stockM: number, stockG: number): Promise<Shirt> {
    return withSuperuser(async (c) => {
      const product = await c.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Camiseta básica', $2, 59.9, 'active') returning id",
        [tenantId, `camiseta-${runId}-${randomUUID().slice(0, 8)}`],
      );
      const productId = product.rows[0]!.id;
      const color = await c.query<{ id: string }>(
        "insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Cor', 0) returning id",
        [tenantId, productId],
      );
      const size = await c.query<{ id: string }>(
        "insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Tamanho', 1) returning id",
        [tenantId, productId],
      );
      const value = async (optionId: string, v: string, position: number) =>
        (
          await c.query<{ id: string }>(
            "insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id",
            [tenantId, optionId, v, position],
          )
        ).rows[0]!.id;
      const black = await value(color.rows[0]!.id, "Preta", 0);
      const m = await value(size.rows[0]!.id, "M", 0);
      const g = await value(size.rows[0]!.id, "G", 1);
      const variant = async (valueIds: string[], sku: string, stock: number) => {
        const row = await c.query<{ id: string }>(
          `insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active)
           values ($1, $2, $3, 50, $4::uuid[], true) returning id`,
          [tenantId, productId, sku, [...valueIds].sort()],
        );
        await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, $4)", [
          tenantId,
          productId,
          row.rows[0]!.id,
          stock,
        ]);
        return row.rows[0]!.id;
      };
      const tag = randomUUID().slice(0, 6);
      return { productId, variantM: await variant([black, m], `CAM-PRETA-M-${tag}`, stockM), variantG: await variant([black, g], `CAM-PRETA-G-${tag}`, stockG) };
    });
  }

  async function createSimpleProduct(tenantId: string, stock: number) {
    return withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Boné', $2, 30, 'active') returning id",
        [tenantId, `bone-${runId}-${randomUUID().slice(0, 8)}`],
      );
      await c.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [tenantId, rows[0]!.id, stock]);
      return rows[0]!.id;
    });
  }

  async function stockOf(productId: string, variantId: string | null) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ stock_quantity: number }>(
        "select stock_quantity from public.product_inventory where product_id = $1 and variant_id is not distinct from $2",
        [productId, variantId],
      ),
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

  async function setStockSync(store: Store, enabled: boolean, userId = store.ownerId) {
    const { rows } = await asActor(
      { role: "authenticated", userId },
      (c) => c.query<{ r: { enabled: boolean; startedAt: string | null } }>("select public.sales_channel_set_stock_sync($1, $2, $3) as r", [store.tenantId, store.connectionId, enabled]),
      { commit: true },
    );
    return rows[0]!.r;
  }

  /** Data de confirmação depois do início do período ativo atual. */
  async function closedAfterActivation(store: Store, offsetSeconds = 1) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ t: Date }>(
        "select max(started_at) + make_interval(secs => $2) as t from public.sales_channel_stock_activations where connection_id = $1",
        [store.connectionId, offsetSeconds],
      ),
    );
    return rows[0]!.t.toISOString();
  }

  async function orderState(store: Store, externalId: string): Promise<OrderState> {
    const { rows } = await withSuperuser((c) =>
      c.query<OrderState>(
        `select id, external_status, stock_status, stock_reason, stock_review_reason, stock_cancelled_at
           from public.sales_channel_orders where external_account_id = $1 and external_order_id = $2`,
        [store.account, externalId],
      ),
    );
    return rows[0]!;
  }

  async function lineOf(store: Store, externalId: string, item: string, variation: string | null = null) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ id: string; quantity: number; status: string; reason: string | null; present: boolean }>(
        `select l.id, l.quantity, l.status, l.reason, l.present
           from public.sales_channel_stock_lines l
           join public.sales_channel_orders o on o.id = l.order_id
          where o.external_account_id = $1 and o.external_order_id = $2
            and l.external_item_id = $3 and l.external_variation_id = $4`,
        [store.account, externalId, item, variation ?? ""],
      ),
    );
    return rows[0]!;
  }

  async function movements(store: Store, externalId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ kind: string; quantity: number; variant_id: string | null; reason: string }>(
        `select m.kind, m.quantity, m.variant_id, m.reason
           from public.sales_channel_stock_movements m
           join public.sales_channel_orders o on o.id = m.order_id
          where o.external_account_id = $1 and o.external_order_id = $2
          order by m.created_at, m.kind`,
        [store.account, externalId],
      ),
    );
    return rows;
  }

  async function confirmLink(store: Store, lineId: string, productId: string, variantId: string | null, userId = store.ownerId) {
    const { rows } = await asActor(
      { role: "authenticated", userId },
      (c) => c.query<{ r: string }>("select public.sales_channel_confirm_listing_link($1, $2, $3, $4) as r", [store.tenantId, lineId, productId, variantId]),
      { commit: true },
    );
    return rows[0]!.r;
  }

  /** Vínculo pronto antes da venda (atalho de preparação; o fluxo da tela é coberto em confirmLink). */
  async function seedLink(store: Store, item: string, variation: string | null, productId: string, variantId: string | null) {
    await withSuperuser((c) =>
      c.query(
        `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id, confirmed_by)
         values ($1, 'mercadolivre', $2, $3, $4, $5, $6, $7)`,
        [store.tenantId, store.account, item, variation ?? "", productId, variantId, store.ownerId],
      ),
    );
  }

  async function reprocess(store: Store, externalId: string, userId = store.ownerId) {
    const state = await orderState(store, externalId);
    const { rows } = await asActor(
      { role: "authenticated", userId },
      (c) => c.query<{ r: string }>("select public.sales_channel_reprocess_order_stock($1, $2) as r", [store.tenantId, state.id]),
      { commit: true },
    );
    return rows[0]!.r;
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

  async function pdvSell(store: Store, productId: string, variantId: string | null, quantity: number) {
    return asActor(
      { role: "authenticated", userId: store.ownerId },
      async (c) => {
        let session = (
          await c.query<{ id: string }>("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [store.tenantId])
        ).rows[0]?.id;
        if (!session) {
          session = (await c.query<{ id: string }>("select public.pos_open_cash_session($1, 0) as id", [store.tenantId])).rows[0]!.id;
        }
        const { rows } = await c.query<{ r: { saleId: string } }>(
          "select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, $5) as r",
          [store.tenantId, session, randomUUID(), JSON.stringify([{ product_id: productId, variant_id: variantId, quantity }]), 50 * quantity],
        );
        return rows[0]!.r;
      },
      { commit: true },
    );
  }

  it("10 camisetas pretas M: PDV −1, pedido pago de 2 → 7, reimportação mantém 7, cancelamento antes do envio → 9 (duas vezes), G intacta", async () => {
    const store = await newStore("principal");
    const shirt = await createShirt(store.tenantId, 10, 5);
    await setStockSync(store, true);

    await pdvSell(store, shirt.productId, shirt.variantM, 1);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);

    const closedAt = await closedAfterActivation(store);
    const order: OrderInput = {
      id: `ORD-MAIN-${runId}`,
      status: "paid",
      closedAt,
      updatedAt: nextUpdate(),
      items: [{ item: "MLB100", variation: "V-PRETA-M", quantity: 2, sku: "CAM-PRETA-M" }],
    };
    expect(await importOrder(store, order)).toBe("inserted");

    // Pago antes do vínculo: importado, sem baixa, pendente de vínculo.
    let state = await orderState(store, order.id);
    expect(state).toMatchObject({ external_status: "paid", stock_status: "pending", stock_reason: "no_link" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);

    // Confirmação explícita do vínculo → baixa de 2 na mesma transação.
    const line = await lineOf(store, order.id, "MLB100", "V-PRETA-M");
    expect(await confirmLink(store, line.id, shirt.productId, shirt.variantM)).toBe("applied");
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(7);

    // Reimportações (mesma versão e versão nova) não repetem a baixa.
    await importOrder(store, order);
    await importOrder(store, { ...order, updatedAt: nextUpdate() });
    expect(await reprocess(store, order.id)).toBe("applied");
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(7);
    expect(await movements(store, order.id)).toEqual([{ kind: "sale", quantity: 2, variant_id: shirt.variantM, reason: "paid_order" }]);

    // Cancelamento integral antes do envio: estorno de exatamente 2 na M.
    const cancelled: OrderInput = { ...order, status: "cancelled", updatedAt: nextUpdate(), shipment: { status: "ready_to_ship", shippedAt: null } };
    await importOrder(store, cancelled);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);
    await importOrder(store, { ...cancelled, updatedAt: nextUpdate() });
    await importOrder(store, { ...cancelled, updatedAt: nextUpdate() });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);

    state = await orderState(store, order.id);
    expect(state).toMatchObject({ external_status: "cancelled", stock_status: "reversed", stock_reason: "cancelled_before_shipment" });
    expect(state.stock_cancelled_at).not.toBeNull();
    expect(await movements(store, order.id)).toEqual([
      { kind: "sale", quantity: 2, variant_id: shirt.variantM, reason: "paid_order" },
      { kind: "reversal", quantity: 2, variant_id: shirt.variantM, reason: "cancelled_before_shipment" },
    ]);

    // "Pago" atrasado depois do cancelamento não reabre a venda.
    await importOrder(store, { ...order, status: "paid", updatedAt: nextUpdate() });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);
    state = await orderState(store, order.id);
    expect(state).toMatchObject({ external_status: "paid", stock_status: "reversed" });
    const events = await withSuperuser((c) => c.query("select kind from public.sales_channel_stock_events where order_id = $1", [state.id]));
    expect(events.rows.map((r) => r.kind)).toContain("paid_after_cancel_ignored");

    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(5);
  });

  it("duas importações simultâneas do mesmo pedido baixam uma única vez", async () => {
    const store = await newStore("simultaneas");
    const shirt = await createShirt(store.tenantId, 10, 5);
    await seedLink(store, "MLB200", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);
    const order: OrderInput = {
      id: `ORD-PAR-${runId}`,
      status: "paid",
      closedAt: await closedAfterActivation(store),
      updatedAt: nextUpdate(),
      items: [{ item: "MLB200", variation: "V-M", quantity: 2 }],
    };

    const results = await Promise.all(Array.from({ length: 6 }, () => importOrder(store, order)));
    expect(results.filter((r) => r === "inserted")).toHaveLength(1);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);
    expect(await movements(store, order.id)).toHaveLength(1);

    // Reimportação concorrente com reprocessamento manual também não duplica.
    await Promise.all([importOrder(store, { ...order, updatedAt: nextUpdate() }), reprocess(store, order.id), reprocess(store, order.id)]);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);
    expect(await movements(store, order.id)).toHaveLength(1);
  });

  it("PDV e venda externa disputam a última unidade: só um consome e o pedido externo é preservado", async () => {
    const store = await newStore("ultima");
    const shirt = await createShirt(store.tenantId, 1, 5);
    await seedLink(store, "MLB300", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);
    const order: OrderInput = {
      id: `ORD-LAST-${runId}`,
      status: "paid",
      closedAt: await closedAfterActivation(store),
      updatedAt: nextUpdate(),
      items: [{ item: "MLB300", variation: "V-M", quantity: 1 }],
    };

    const [pdv, imported] = await Promise.allSettled([pdvSell(store, shirt.productId, shirt.variantM, 1), importOrder(store, order)]);
    expect(imported.status).toBe("fulfilled");
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(0);
    const state = await orderState(store, order.id);
    const externalWon = (await movements(store, order.id)).length === 1;
    if (externalWon) {
      expect(pdv.status).toBe("rejected");
      expect(state.stock_status).toBe("applied");
    } else {
      expect(pdv.status).toBe("fulfilled");
      expect(state).toMatchObject({ external_status: "paid", stock_status: "pending", stock_reason: "insufficient_stock" });
    }
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(5);
  });

  it("ordem das travas: o pedido do canal não segura o contador financeiro antes do saldo (sem deadlock com o PDV)", async () => {
    // Reproduz de forma determinística a corrida acima. O PDV trava o saldo e
    // depois numera o título financeiro (finance_counters). Se a importação
    // do canal numerasse o título ao inserir o pedido, antes de baixar o
    // saldo, as duas transações esperariam uma pela outra (40P01).
    const store = await newStore("travas");
    const shirt = await createShirt(store.tenantId, 1, 5);
    await seedLink(store, "MLB320", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);
    const order: OrderInput = {
      id: `ORD-LOCK-${runId}`,
      status: "paid",
      closedAt: await closedAfterActivation(store),
      updatedAt: nextUpdate(),
      items: [{ item: "MLB320", variation: "V-M", quantity: 1 }],
    };

    const pdv = await pool.connect();
    try {
      await pdv.query("begin");
      await pdv.query("select 1 from public.product_inventory where variant_id = $1 for update", [shirt.variantM]);
      const imported = importOrder(store, order);
      await expect
        .poll(
          async () =>
            (
              await withSuperuser((c) =>
                c.query<{ n: number }>(
                  "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%sales_channel_upsert_order%'",
                ),
              )
            ).rows[0]!.n,
          { timeout: 10000 },
        )
        .toBe(1);
      // O PDV vende a última unidade e numera o título enquanto a importação espera o saldo.
      await pdv.query("update public.product_inventory set stock_quantity = 0 where variant_id = $1", [shirt.variantM]);
      await pdv.query("select private.finance_title_code($1)", [store.tenantId]);
      await pdv.query("commit");
      expect(await imported).toBe("inserted");
    } finally {
      pdv.release();
    }
    expect(await orderState(store, order.id)).toMatchObject({ external_status: "paid", stock_status: "pending", stock_reason: "insufficient_stock" });
    expect(await movements(store, order.id)).toHaveLength(0);
    // O título do repasse continua sendo criado, uma vez, depois do saldo.
    const titles = await withSuperuser((c) =>
      c.query<{ n: number }>(
        "select count(*)::int as n from public.finance_titles t join public.sales_channel_orders o on o.id = t.source_id where t.source_type = 'channel_order' and o.external_order_id = $1",
        [order.id],
      ),
    );
    expect(titles.rows[0]!.n).toBe(1);
  });

  it("sem saldo: o pedido fica pendente e o reprocessamento depois da reposição baixa uma vez", async () => {
    const store = await newStore("saldo");
    const shirt = await createShirt(store.tenantId, 1, 5);
    await seedLink(store, "MLB310", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);
    await pdvSell(store, shirt.productId, shirt.variantM, 1);
    const order: OrderInput = {
      id: `ORD-NOSTOCK-${runId}`,
      status: "paid",
      closedAt: await closedAfterActivation(store),
      updatedAt: nextUpdate(),
      items: [{ item: "MLB310", variation: "V-M", quantity: 1 }],
    };
    await importOrder(store, order);
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "pending", stock_reason: "insufficient_stock" });
    expect((await lineOf(store, order.id, "MLB310", "V-M")).reason).toBe("insufficient_stock");

    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 3 where variant_id = $1", [shirt.variantM]));
    expect(await reprocess(store, order.id)).toBe("applied");
    expect(await reprocess(store, order.id)).toBe("applied");
    await importOrder(store, { ...order, updatedAt: nextUpdate() });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(2);
    expect(await movements(store, order.id)).toHaveLength(1);
  });

  it("pedido histórico (confirmado antes da ativação) nunca baixa, nem depois de confirmar o vínculo", async () => {
    const store = await newStore("historico");
    const shirt = await createShirt(store.tenantId, 10, 5);
    const order: OrderInput = {
      id: `ORD-HIST-${runId}`,
      status: "paid",
      closedAt: "2026-11-01T10:00:00.000Z",
      updatedAt: nextUpdate(),
      items: [{ item: "MLB400", variation: "V-M", quantity: 3 }],
    };
    await importOrder(store, order);
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "none", stock_reason: "sync_disabled" });

    await setStockSync(store, true);
    const line = await lineOf(store, order.id, "MLB400", "V-M");
    expect(await confirmLink(store, line.id, shirt.productId, shirt.variantM)).toBe("none");
    await importOrder(store, { ...order, updatedAt: nextUpdate() });
    const { rows } = await asActor(
      { role: "authenticated", userId: store.ownerId },
      (c) => c.query<{ n: number }>("select public.sales_channel_reprocess_pending_stock($1) as n", [store.tenantId]),
      { commit: true },
    );
    expect(rows[0]!.n).toBeGreaterThanOrEqual(0);
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "none", stock_reason: "historical" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);
    expect(await movements(store, order.id)).toHaveLength(0);

    // Pago sem data de confirmação: não dá para decidir → revisão.
    const noDate: OrderInput = { id: `ORD-NODATE-${runId}`, status: "paid", closedAt: null, updatedAt: nextUpdate(), items: [{ item: "MLB400", variation: "V-M", quantity: 1 }] };
    await importOrder(store, noDate);
    expect(await orderState(store, noDate.id)).toMatchObject({ stock_status: "review", stock_reason: "missing_closed_at" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);
  });

  it("cancelado antes da primeira baixa não gera crédito e 'pago' atrasado não reabre", async () => {
    const store = await newStore("cancelado");
    const shirt = await createShirt(store.tenantId, 10, 5);
    await seedLink(store, "MLB500", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);
    const closedAt = await closedAfterActivation(store);

    // Chega já cancelado.
    const first: OrderInput = { id: `ORD-CANC1-${runId}`, status: "cancelled", closedAt, updatedAt: nextUpdate(), items: [{ item: "MLB500", variation: "V-M", quantity: 2 }] };
    await importOrder(store, first);
    expect(await orderState(store, first.id)).toMatchObject({ stock_status: "none", stock_reason: "cancelled_without_movement" });
    await importOrder(store, { ...first, status: "paid", updatedAt: nextUpdate() });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);
    expect(await movements(store, first.id)).toHaveLength(0);

    // Pago sem vínculo, depois cancelado, depois vínculo confirmado: nada baixa.
    const second: OrderInput = { id: `ORD-CANC2-${runId}`, status: "paid", closedAt, updatedAt: nextUpdate(), items: [{ item: "MLB501", quantity: 1 }] };
    await importOrder(store, second);
    expect(await orderState(store, second.id)).toMatchObject({ stock_status: "pending", stock_reason: "no_link" });
    await importOrder(store, { ...second, status: "cancelled", updatedAt: nextUpdate() });
    const line = await lineOf(store, second.id, "MLB501");
    expect(await confirmLink(store, line.id, shirt.productId, shirt.variantG)).toBe("none");
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(5);
    expect(await movements(store, second.id)).toHaveLength(0);
  });

  it("cancelamento após o envio sem retorno confirmado fica em revisão até a decisão do lojista", async () => {
    const store = await newStore("enviado");
    const shirt = await createShirt(store.tenantId, 10, 5);
    await seedLink(store, "MLB600", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);
    const closedAt = await closedAfterActivation(store);

    const shipped: OrderInput = { id: `ORD-SHIP-${runId}`, status: "paid", closedAt, updatedAt: nextUpdate(), items: [{ item: "MLB600", variation: "V-M", quantity: 2 }] };
    await importOrder(store, shipped);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);

    const cancelled: OrderInput = { ...shipped, status: "cancelled", updatedAt: nextUpdate(), shipment: { status: "shipped", shippedAt: "2026-12-22T15:00:00.000Z" } };
    await importOrder(store, cancelled);
    await importOrder(store, { ...cancelled, updatedAt: nextUpdate() });
    expect(await orderState(store, shipped.id)).toMatchObject({
      external_status: "cancelled",
      stock_status: "review",
      stock_reason: "cancelled_after_shipment",
    });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);

    // Revisão resolvida: devolve exatamente 2 à M, uma vez.
    expect(await resolveReview(store, shipped.id, "restock")).toBe("reversed");
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);
    await expectCode(resolveReview(store, shipped.id, "restock"), "P0001");
    await importOrder(store, { ...cancelled, updatedAt: nextUpdate() });
    await importOrder(store, { ...shipped, status: "paid", updatedAt: nextUpdate() });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);
    expect((await movements(store, shipped.id)).map((m) => [m.kind, m.reason])).toEqual([
      ["sale", "paid_order"],
      ["reversal", "manual_restock"],
    ]);

    // Envio desconhecido: também revisão; "manter baixa" encerra sem estorno.
    const unknown: OrderInput = { id: `ORD-UNK-${runId}`, status: "paid", closedAt, updatedAt: nextUpdate(), items: [{ item: "MLB600", variation: "V-M", quantity: 1 }] };
    await importOrder(store, unknown);
    await importOrder(store, { ...unknown, status: "cancelled", updatedAt: nextUpdate() });
    expect(await orderState(store, unknown.id)).toMatchObject({ stock_status: "review", stock_reason: "cancelled_shipment_unknown" });
    expect(await resolveReview(store, unknown.id, "keep")).toBe("applied");
    expect(await orderState(store, unknown.id)).toMatchObject({ stock_status: "applied", stock_reason: "review_kept" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(5);
  });

  it("pending_cancel, invalid, reembolso parcial e regressão de paid ficam em revisão sem mexer no saldo", async () => {
    const store = await newStore("revisao");
    const shirt = await createShirt(store.tenantId, 10, 5);
    await seedLink(store, "MLB700", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);
    const closedAt = await closedAfterActivation(store);

    let expected = 10;
    for (const status of ["pending_cancel", "invalid", "partially_refunded", "confirmed"]) {
      const order: OrderInput = { id: `ORD-${status}-${runId}`, status: "paid", closedAt, updatedAt: nextUpdate(), items: [{ item: "MLB700", variation: "V-M", quantity: 1 }] };
      await importOrder(store, order);
      expected -= 1;
      await importOrder(store, { ...order, status, updatedAt: nextUpdate() });
      const state = await orderState(store, order.id);
      expect(state.external_status).toBe(status);
      expect(state.stock_status).toBe("review");
      expect(state.stock_reason).toBe(status === "confirmed" ? "paid_regressed" : status);
      expect(state.stock_cancelled_at).toBeNull();
      expect(await stockOf(shirt.productId, shirt.variantM)).toBe(expected);
    }

    // pending_cancel que vira cancelamento integral antes do envio: estorno automático.
    const pc = `ORD-pending_cancel-${runId}`;
    await importOrder(store, { id: pc, status: "cancelled", closedAt, updatedAt: nextUpdate(), items: [{ item: "MLB700", variation: "V-M", quantity: 1 }], shipment: { status: "handling", shippedAt: null } });
    expect(await orderState(store, pc)).toMatchObject({ stock_status: "reversed" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(expected + 1);
  });

  it("ativar → pausar → reativar: pausa não baixa, cancelamento na pausa vai para conciliação, histórico preservado", async () => {
    const store = await newStore("pausa");
    const shirt = await createShirt(store.tenantId, 10, 5);
    await seedLink(store, "MLB800", "V-M", shirt.productId, shirt.variantM);

    const first = await setStockSync(store, true);
    expect(first.enabled).toBe(true);
    const closedInPeriod = await closedAfterActivation(store);

    const sold: OrderInput = { id: `ORD-P1-${runId}`, status: "paid", closedAt: closedInPeriod, updatedAt: nextUpdate(), items: [{ item: "MLB800", variation: "V-M", quantity: 2 }] };
    await importOrder(store, sold);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);

    // Venda do período ativo que ainda aguardava vínculo.
    const waiting: OrderInput = { id: `ORD-P2-${runId}`, status: "paid", closedAt: closedInPeriod, updatedAt: nextUpdate(), items: [{ item: "MLB801", variation: "V-M", quantity: 1 }] };
    await importOrder(store, waiting);
    expect(await orderState(store, waiting.id)).toMatchObject({ stock_status: "pending", stock_reason: "no_link" });

    await new Promise((r) => setTimeout(r, 1100));
    expect((await setStockSync(store, false)).enabled).toBe(false);
    const pausedAt = new Date(Date.now() + 1000).toISOString();

    // Venda confirmada durante a pausa.
    const duringPause: OrderInput = { id: `ORD-P3-${runId}`, status: "paid", closedAt: pausedAt, updatedAt: nextUpdate(), items: [{ item: "MLB800", variation: "V-M", quantity: 1 }] };
    await importOrder(store, duringPause);
    expect(await orderState(store, duringPause.id)).toMatchObject({ stock_status: "none", stock_reason: "paused_period" });

    // Pedido do período ativo continua pendente, agora aguardando a reativação.
    const lineWaiting = await lineOf(store, waiting.id, "MLB801", "V-M");
    expect(await confirmLink(store, lineWaiting.id, shirt.productId, shirt.variantM)).toBe("pending");
    expect(await orderState(store, waiting.id)).toMatchObject({ stock_status: "pending", stock_reason: "paused" });

    // Cancelamento durante a pausa de venda que já baixou: conciliação, sem estorno automático.
    await importOrder(store, { ...sold, status: "cancelled", updatedAt: nextUpdate(), shipment: { status: "ready_to_ship", shippedAt: null } });
    expect(await orderState(store, sold.id)).toMatchObject({ stock_status: "review", stock_reason: "cancelled_while_paused" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);

    await new Promise((r) => setTimeout(r, 1100));
    expect((await setStockSync(store, true)).enabled).toBe(true);

    // Reativar não baixa a venda da pausa nem apaga pendências.
    await importOrder(store, { ...duringPause, updatedAt: nextUpdate() });
    expect(await orderState(store, duringPause.id)).toMatchObject({ stock_status: "none", stock_reason: "paused_period" });
    expect(await orderState(store, sold.id)).toMatchObject({ stock_status: "review", stock_reason: "cancelled_while_paused" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);

    // A venda do período ativo que aguardava é aplicada ao reprocessar.
    expect(await reprocess(store, waiting.id)).toBe("applied");
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(7);

    // Conciliação do cancelamento da pausa: devolve as 2 unidades, uma vez.
    expect(await resolveReview(store, sold.id, "restock")).toBe("reversed");
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);

    const { rows } = await withSuperuser((c) =>
      c.query<{ ended_at: Date | null }>("select ended_at from public.sales_channel_stock_activations where connection_id = $1 order by started_at", [store.connectionId]),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.ended_at).not.toBeNull();
    expect(rows[1]!.ended_at).toBeNull();
    const events = await withSuperuser((c) => c.query("select kind from public.sales_channel_stock_events where tenant_id = $1", [store.tenantId]));
    expect(events.rows.map((r) => r.kind)).toEqual(expect.arrayContaining(["cancelled_while_paused", "review_resolved:cancelled_while_paused"]));
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(5);
  });

  it("desconectar ou trocar a conta encerra o período ativo; reconectar não reativa nem baixa o intervalo desconectado", async () => {
    const store = await newStore("desconexao");
    const shirt = await createShirt(store.tenantId, 10, 5);
    await seedLink(store, "MLB850", "V-M", shirt.productId, shirt.variantM);
    await setStockSync(store, true);

    await new Promise((r) => setTimeout(r, 1100));
    await asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_disconnect($1, $2, 'disconnected', null)", [store.connectionId, store.tenantId]), {
      commit: true,
    });
    const afterDisconnect = await withSuperuser((c) =>
      c.query<{ ended_at: Date | null; ended_by: string | null; ended_by_name: string }>(
        "select ended_at, ended_by, ended_by_name from public.sales_channel_stock_activations where connection_id = $1",
        [store.connectionId],
      ),
    );
    expect(afterDisconnect.rows).toHaveLength(1);
    expect(afterDisconnect.rows[0]).toMatchObject({ ended_by: null, ended_by_name: "Conexão encerrada" });
    expect(afterDisconnect.rows[0]!.ended_at).not.toBeNull();
    const disconnectedAt = new Date(afterDisconnect.rows[0]!.ended_at!.getTime() + 500).toISOString();

    // Reconecta a mesma conta: o período não reabre sozinho.
    await asActor(
      { role: "service_role" },
      (c) =>
        c.query(
          "select public.sales_channel_connect($1, 'mercadolivre', $2, 'LOJA_TESTE', 'MLB', 'access-secret', 'refresh-secret', now() + interval '6 hours', now() + interval '180 days')",
          [store.tenantId, store.account],
        ),
      { commit: true },
    );
    const sold: OrderInput = { id: `ORD-D1-${runId}`, status: "paid", closedAt: disconnectedAt, updatedAt: nextUpdate(), items: [{ item: "MLB850", variation: "V-M", quantity: 2 }] };
    await importOrder(store, sold);
    expect(await orderState(store, sold.id)).toMatchObject({ stock_status: "none", stock_reason: "paused_period" });

    // Reativação explícita não alcança a venda do intervalo desconectado.
    await new Promise((r) => setTimeout(r, 1100));
    await setStockSync(store, true);
    await reprocess(store, sold.id);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);

    // Trocar a conta conectada também encerra o período ativo.
    await asActor(
      { role: "service_role" },
      (c) =>
        c.query(
          "select public.sales_channel_connect($1, 'mercadolivre', $2, 'OUTRA', 'MLB', 'access-secret', 'refresh-secret', now() + interval '6 hours', now() + interval '180 days')",
          [store.tenantId, `${store.account}-B`],
        ),
      { commit: true },
    );
    const rows = await withSuperuser((c) =>
      c.query<{ ended_by_name: string | null; open: boolean }>(
        "select ended_by_name, ended_at is null as open from public.sales_channel_stock_activations where connection_id = $1 order by started_at",
        [store.connectionId],
      ),
    );
    expect(rows.rows).toEqual([
      { ended_by_name: "Conexão encerrada", open: false },
      { ended_by_name: "Conta do canal alterada", open: false },
    ]);
  });

  it("identidade pedido + anúncio + variação: ordem e linhas repetidas não importam; mudança de quantidade e troca de vínculo preservam a baixa", async () => {
    const store = await newStore("identidade");
    const shirt = await createShirt(store.tenantId, 10, 5);
    const cap = await createSimpleProduct(store.tenantId, 4);
    await seedLink(store, "MLB900", "V-M", shirt.productId, shirt.variantM);
    await seedLink(store, "MLB901", null, cap, null);
    await setStockSync(store, true);
    const closedAt = await closedAfterActivation(store);

    const order: OrderInput = {
      id: `ORD-ID-${runId}`,
      status: "paid",
      closedAt,
      updatedAt: nextUpdate(),
      items: [
        { item: "MLB900", variation: "V-M", quantity: 1 },
        { item: "MLB901", quantity: 1 },
        { item: "MLB900", variation: "V-M", quantity: 1 },
      ],
    };
    await importOrder(store, order);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);
    expect(await stockOf(cap, null)).toBe(3);
    expect((await lineOf(store, order.id, "MLB900", "V-M")).quantity).toBe(2);

    // Mesma venda com as linhas em outra ordem e agrupadas: nada muda.
    await importOrder(store, {
      ...order,
      updatedAt: nextUpdate(),
      items: [
        { item: "MLB901", quantity: 1 },
        { item: "MLB900", variation: "V-M", quantity: 2 },
      ],
    });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "applied" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);
    expect(await movements(store, order.id)).toHaveLength(2);

    // Quantidade mudou depois da baixa: preserva o movimento e pede revisão.
    await importOrder(store, { ...order, updatedAt: nextUpdate(), items: [{ item: "MLB901", quantity: 1 }, { item: "MLB900", variation: "V-M", quantity: 3 }] });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "review", stock_reason: "quantity_changed" });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);

    // Linha removida depois da baixa: idem.
    await importOrder(store, { ...order, updatedAt: nextUpdate(), items: [{ item: "MLB900", variation: "V-M", quantity: 2 }] });
    expect(await orderState(store, order.id)).toMatchObject({ stock_status: "review", stock_reason: "quantity_changed" });
    expect(await stockOf(cap, null)).toBe(3);
    expect(await movements(store, order.id)).toHaveLength(2);

    // Vínculo do anúncio trocado para a G depois da venda…
    await withSuperuser((c) =>
      c.query("update public.sales_channel_listing_links set variant_id = $1 where tenant_id = $2 and external_item_id = 'MLB900'", [shirt.variantG, store.tenantId]),
    );
    // …e cancelamento antes do envio: o estorno volta para a M original.
    await importOrder(store, { ...order, status: "cancelled", updatedAt: nextUpdate(), shipment: { status: "pending", shippedAt: null } });
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(5);
    expect(await stockOf(cap, null)).toBe(4);
  });

  it("vínculo: anúncio sem variação → produto simples; produto com tamanhos exige a variação", async () => {
    const store = await newStore("vinculo");
    const shirt = await createShirt(store.tenantId, 10, 5);
    const cap = await createSimpleProduct(store.tenantId, 4);
    await setStockSync(store, true);
    const order: OrderInput = {
      id: `ORD-LINK-${runId}`,
      status: "paid",
      closedAt: await closedAfterActivation(store),
      updatedAt: nextUpdate(),
      items: [
        { item: "MLB950", quantity: 1, sku: "BONE" },
        { item: "MLB951", variation: "V-G", quantity: 1 },
      ],
    };
    await importOrder(store, order);
    const capLine = await lineOf(store, order.id, "MLB950");
    const shirtLine = await lineOf(store, order.id, "MLB951", "V-G");

    await expectCode(confirmLink(store, shirtLine.id, shirt.productId, null), "P0001");
    await expectCode(confirmLink(store, shirtLine.id, shirt.productId, randomUUID()), "P0001");
    expect(await confirmLink(store, capLine.id, cap, null)).toBe("pending");
    expect(await confirmLink(store, shirtLine.id, shirt.productId, shirt.variantG)).toBe("applied");
    expect(await stockOf(cap, null)).toBe(3);
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(4);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(10);

    const { rows } = await withSuperuser((c) =>
      c.query<{ confirmed_by: string; confirmed_at: Date; external_variation_id: string }>(
        "select confirmed_by, confirmed_at, external_variation_id from public.sales_channel_listing_links where tenant_id = $1 order by external_item_id",
        [store.tenantId],
      ),
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.confirmed_by === store.ownerId && r.confirmed_at instanceof Date)).toBe(true);
    expect(rows.map((r) => r.external_variation_id)).toEqual(["", "V-G"]);

    // Busca no catálogo sugere pela correspondência exata de SKU, sem vincular sozinha.
    const search = await asActor({ role: "authenticated", userId: store.ownerId }, (c) =>
      c.query<{ variant_id: string | null; exact_match: boolean }>("select variant_id, exact_match from public.sales_channel_search_catalog($1, 'Camiseta')", [store.tenantId]),
    );
    expect(search.rows.map((r) => r.variant_id).sort()).toEqual([shirt.variantG, shirt.variantM].sort());
  });

  it("isolamento entre lojas e permissões para vincular, reprocessar, ativar e resolver", async () => {
    const storeA = await newStore("iso-a");
    const storeB = await newStore("iso-b");
    const shirtA = await createShirt(storeA.tenantId, 10, 5);
    const shirtB = await createShirt(storeB.tenantId, 10, 5);
    await setStockSync(storeA, true);
    const order: OrderInput = {
      id: `ORD-ISO-${runId}`,
      status: "paid",
      closedAt: await closedAfterActivation(storeA),
      updatedAt: nextUpdate(),
      items: [{ item: "MLB990", variation: "V-M", quantity: 1 }],
    };
    await importOrder(storeA, order);
    const line = await lineOf(storeA, order.id, "MLB990", "V-M");
    const state = await orderState(storeA, order.id);

    // Loja B: nem com o próprio tenant nem com o da loja A.
    const asB = (sql: string, params: unknown[]) => asActor({ role: "authenticated", userId: storeB.ownerId }, (c) => c.query(sql, params));
    await expectCode(asB("select public.sales_channel_confirm_listing_link($1, $2, $3, $4)", [storeB.tenantId, line.id, shirtB.productId, shirtB.variantM]), "P0002");
    await expectCode(asB("select public.sales_channel_confirm_listing_link($1, $2, $3, $4)", [storeA.tenantId, line.id, shirtA.productId, shirtA.variantM]), "42501");
    await expectCode(asB("select public.sales_channel_reprocess_order_stock($1, $2)", [storeB.tenantId, state.id]), "P0002");
    await expectCode(asB("select public.sales_channel_set_stock_sync($1, $2, true)", [storeB.tenantId, storeA.connectionId]), "P0002");
    // Produto de outra loja não pode ser destino do vínculo.
    await expectCode(confirmLink(storeA, line.id, shirtB.productId, shirtB.variantM), "P0001");
    for (const table of ["sales_channel_stock_lines", "sales_channel_stock_movements", "sales_channel_listing_links", "sales_channel_stock_activations"]) {
      const { rows } = await asB(`select count(*)::int as n from public.${table} where tenant_id = $1`, [storeA.tenantId]);
      expect(rows[0].n).toBe(0);
    }

    // MANAGER vê as pendências, mas não vincula, não reprocessa nem ativa.
    const asManager = (sql: string, params: unknown[]) => asActor({ role: "authenticated", userId: storeA.managerId }, (c) => c.query(sql, params));
    const visible = await asManager("select status, reason from public.sales_channel_stock_lines where id = $1", [line.id]);
    expect(visible.rows[0]).toMatchObject({ status: "pending", reason: "no_link" });
    await expectCode(asManager("select public.sales_channel_confirm_listing_link($1, $2, $3, $4)", [storeA.tenantId, line.id, shirtA.productId, shirtA.variantM]), "42501");
    await expectCode(asManager("select public.sales_channel_reprocess_order_stock($1, $2)", [storeA.tenantId, state.id]), "42501");
    await expectCode(asManager("select public.sales_channel_reprocess_pending_stock($1)", [storeA.tenantId]), "42501");
    await expectCode(asManager("select public.sales_channel_set_stock_sync($1, $2, false)", [storeA.tenantId, storeA.connectionId]), "42501");
    await expectCode(asManager("select * from public.sales_channel_search_catalog($1, 'Camiseta')", [storeA.tenantId]), "42501");

    // Leitura dos vínculos com nomes do catálogo: só a própria loja.
    await confirmLink(storeA, line.id, shirtA.productId, shirtA.variantM);
    const links = await asManager("select product_id, variant_id, variant_label from public.sales_channel_order_line_links($1, $2)", [storeA.tenantId, state.id]);
    expect(links.rows).toEqual([{ product_id: shirtA.productId, variant_id: shirtA.variantM, variant_label: "Preta / M" }]);
    await expectCode(asB("select * from public.sales_channel_order_line_links($1, $2)", [storeA.tenantId, state.id]), "42501");
    expect((await asB("select * from public.sales_channel_order_line_links($1, $2)", [storeB.tenantId, state.id])).rows).toHaveLength(0);
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 10 where variant_id = $1", [shirtA.variantM]));

    // Fora da loja e anônimo.
    await expectCode(
      asActor({ role: "authenticated", userId: fx.userOutsider }, (c) => c.query("select public.sales_channel_reprocess_order_stock($1, $2)", [storeA.tenantId, state.id])),
      "42501",
    );
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select public.sales_channel_reprocess_order_stock($1, $2)", [storeA.tenantId, state.id])), "42501");

    // Escrita direta nas tabelas é negada até para o OWNER.
    await expectCode(
      asActor({ role: "authenticated", userId: storeA.ownerId }, (c) =>
        c.query("update public.sales_channel_stock_lines set status = 'applied' where id = $1", [line.id]),
      ),
      "42501",
    );
    await expectCode(
      asActor({ role: "authenticated", userId: storeA.ownerId }, (c) =>
        c.query(
          "insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, product_id) values ($1, 'mercadolivre', $2, 'X', $3)",
          [storeA.tenantId, storeA.account, shirtA.productId],
        ),
      ),
      "42501",
    );

    // Nada mudou no estoque de nenhuma das lojas.
    expect(await stockOf(shirtA.productId, shirtA.variantM)).toBe(10);
    expect(await stockOf(shirtB.productId, shirtB.variantM)).toBe(10);
  });
});
