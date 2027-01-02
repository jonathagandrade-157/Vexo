/**
 * Ensaio local dos dois perfis de piloto (JON-195), no PostgreSQL, com as
 * funções reais do banco e dados sintéticos. Nada sai da máquina: canais
 * entram pelos mesmos pontos que a leitura usa (service_role), o ERP é o
 * simulado com o worker TypeScript real.
 *
 * Perfil A — "Livraria e Casa", VEXO como ERP principal (modo nativo):
 *   livro sem variação e garrafa por capacidade (500 ml / 1 L).
 * Perfil B — "Eletrônicos", ERP externo preservado (modo conectado, estoque,
 *   catálogo e preço no ERP): secador por voltagem (127 V / 220 V) e cabo
 *   sem variação.
 *
 * Jornada de cada perfil: compra parcial → inventário → publicação no canal →
 * venda no PDV, no site e no canal → troca → expedição → fechamento do
 * caixa → repasse → margem. No fim, mede o que um piloto real precisa
 * medir (tempo até a primeira venda, divergência de saldo, diferença de
 * repasse) e grava o resultado em PILOT_REPORT (JSON), se informado.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { CallbackStore } from "@/lib/erp/callback";
import { createSimulatedProvider } from "@/lib/erp/simulated";
import type { ErpStore } from "@/lib/erp/types";
import { importErpCatalog, syncErpConnection } from "@/lib/erp/worker";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);
const n = (v: unknown) => Number(v);

async function pgCode(promise: Promise<unknown>) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  return { code: err.code, message: err.message };
}

const service = <T,>(sql: string, params: unknown[] = []) =>
  asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
const serviceR = async <T,>(sql: string, params: unknown[] = []) => (await service<{ r: T }>(sql, params)).rows[0]!.r;

const erpStore: ErpStore & CallbackStore = {
  claim: (id, limit) => serviceR("select public.erp_claim_records($1, $2) as r", [id, limit]),
  finish: (id, attempt, outcome, ext, code, msg, result) =>
    serviceR("select public.erp_finish_record($1, $2, $3, $4, $5, $6, $7::jsonb) as r", [id, attempt, outcome, ext, code, msg, result === null ? null : JSON.stringify(result)]),
  applyCatalogItem: (id, attempt) => serviceR("select public.erp_apply_catalog_item($1, $2) as r", [id, attempt]),
  enqueueCatalog: (id, items) => serviceR("select public.erp_enqueue_catalog($1, $2::jsonb) as r", [id, JSON.stringify(items)]),
  confirmBalance: (id, b) => serviceR("select public.erp_confirm_balance($1, $2, $3, $4, $5::uuid[]) as r", [id, b.external_id, b.balance, b.version, b.absorbed]),
  linkedStockUnits: (id) => serviceR("select public.erp_linked_stock_units($1) as r", [id]),
  markSynced: async (id) => {
    await serviceR("select public.erp_mark_synced($1) as r", [id]);
  },
  context: (id) => serviceR("select public.erp_callback_context($1) as r", [id]),
  recordEvent: (id, ev, kind) => serviceR("select public.erp_record_callback($1, $2, $3) as r", [id, ev, kind]),
  finishEvent: async (id, ev, outcome) => {
    await serviceR("select public.erp_finish_callback($1, $2, $3) as r", [id, ev, outcome]);
  },
  saleAccepted: (id, key, ext) => serviceR("select public.erp_sale_accepted($1, $2, $3) as r", [id, key, ext]),
};
const erpProvider = (connectionId: string) =>
  createSimulatedProvider((op, payload) => serviceR("select public.erp_simulator($1, $2, $3::jsonb) as r", [connectionId, op, JSON.stringify(payload)]));

interface Item {
  label: string;
  productId: string;
  variantId: string | null;
  sku: string;
  price: number;
}

interface Shop {
  name: string;
  tenantId: string;
  slug: string;
  ownerId: string;
  operatorId: string;
  location: string;
  items: Record<string, Item>;
}

interface ProfileReport {
  profile: string;
  mode: "native" | "connected";
  categories: string;
  setupSteps: number;
  msToFirstSale: number;
  balanceDivergences: number;
  channelDivergences: number;
  erpDivergences: number | null;
  payoutExpectedCents: number;
  payoutReceivedCents: number;
  payoutDifferenceCents: number;
  cashDifference: number;
  contributionCents: number;
  missingCostLines: number;
  steps: Array<{ step: string; result: "ok" | "gap"; note: string }>;
}

const reports: ProfileReport[] = [];

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Ensaio dos pilotos: VEXO como ERP e ERP externo", { timeout: 180_000 }, () => {
  let fx: Fixtures;
  const shops: Record<"a" | "b", Shop> = {} as Record<"a" | "b", Shop>;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const asR = async <T,>(userId: string, sql: string, params: unknown[] = []) => (await as<{ r: T }>(userId, sql, params)).rows[0]!.r;

  async function createShop(name: string, slug: string, catalog: Array<{ name: string; price: number; sku: string; option?: string; values?: Array<[string, string, number]> }>): Promise<Shop> {
    return withSuperuser(async (c) => {
      const user = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-${slug}-${runId}@fixtures.test`])).rows[0]!.id;
      const ownerId = await user("owner");
      const operatorId = await user("operator");
      const fullSlug = `${slug}-${runId}`;
      const tenantId = (
        await c.query<{ id: string }>(
          `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
           values ($1, $2, $3, 'active', now(), 'whatsapp', '11999999999') returning id`,
          [name, fullSlug, ownerId],
        )
      ).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [tenantId, ownerId, fx.roleIds.OWNER, operatorId, fx.roleIds.OPERATOR]);
      await giveUnlimitedPlan(c, [tenantId]);
      await c.query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenantId]);
      const items: Record<string, Item> = {};
      for (const p of catalog) {
        const productId = (
          await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status, sku) values ($1, $2, $3, $4, 'active', $5) returning id", [
            tenantId,
            p.name,
            p.name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-"),
            p.price,
            p.values ? null : `${p.sku}-${runId}`,
          ])
        ).rows[0]!.id;
        if (!p.values) {
          await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 0)", [tenantId, productId]);
          items[p.sku] = { label: p.name, productId, variantId: null, sku: `${p.sku}-${runId}`, price: p.price };
          continue;
        }
        const opt = (await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, $3, 0) returning id", [tenantId, productId, p.option])).rows[0]!.id;
        for (const [i, [value, sku, price]] of p.values.entries()) {
          const val = (await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenantId, opt, value, i])).rows[0]!.id;
          const variantId = (
            await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, $4, array[$5]::uuid[], true) returning id", [
              tenantId,
              productId,
              `${sku}-${runId}`,
              price,
              val,
            ])
          ).rows[0]!.id;
          await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 0)", [tenantId, productId, variantId]);
          items[sku] = { label: `${p.name} · ${value}`, productId, variantId, sku: `${sku}-${runId}`, price };
        }
      }
      const location = (await c.query<{ id: string }>("select id from public.stock_locations where tenant_id = $1 and is_default", [tenantId])).rows[0]?.id;
      return { name, tenantId, slug: fullSlug, ownerId, operatorId, location: location ?? "", items };
    });
  }

  async function defaultLocation(shop: Shop) {
    if (shop.location) return shop.location;
    const { rows } = await withSuperuser((c) => c.query<{ id: string }>("select id from public.stock_locations where tenant_id = $1 and is_default", [shop.tenantId]));
    shop.location = rows[0]!.id;
    return shop.location;
  }

  async function stock(item: Item) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ available: number; physical: number; reserved: number }>(
        `select i.stock_quantity as available,
                coalesce((select sum(b.quantity) from public.stock_location_balances b where b.inventory_id = i.id), 0)::int as physical,
                coalesce((select sum(r.quantity) from public.stock_reservations r where r.inventory_id = i.id and r.status = 'active'), 0)::int as reserved
           from public.product_inventory i where i.product_id = $1 and i.variant_id is not distinct from $2`,
        [item.productId, item.variantId],
      ),
    );
    return rows[0]!;
  }

  /** Itens em que físico ≠ disponível + reservado (o invariante do estoque). */
  async function balanceDivergences(shop: Shop) {
    let count = 0;
    for (const item of Object.values(shop.items)) {
      const s = await stock(item);
      if (s.physical !== s.available + s.reserved) count += 1;
    }
    return count;
  }

  async function purchasePartial(shop: Shop, lines: Array<{ sku: string; ordered: number; received: number; costCents: number }>) {
    const supplier = await asR<string>(shop.ownerId, "select public.purchase_save_supplier($1, null, 'Fornecedor Exemplo', null, null, null, null, true) as r", [shop.tenantId]);
    const order = await asR<{ id: string }>(shop.ownerId, "select public.purchase_order_create($1, $2, $3::jsonb, 0, null, array[30], null) as r", [
      shop.tenantId,
      supplier,
      JSON.stringify(lines.map((l) => ({ product_id: shop.items[l.sku]!.productId, variant_id: shop.items[l.sku]!.variantId, quantity: l.ordered, unit_cost_cents: l.costCents }))),
    ]);
    const { rows } = await withSuperuser((c) =>
      c.query<{ id: string; product_id: string; variant_id: string | null }>("select id, product_id, variant_id from public.purchase_order_items where purchase_order_id = $1", [order.id]),
    );
    const received = lines
      .filter((l) => l.received > 0)
      .map((l) => ({
        item_id: rows.find((r) => r.product_id === shop.items[l.sku]!.productId && r.variant_id === shop.items[l.sku]!.variantId)!.id,
        received: l.received,
      }));
    const key = `rec-${shop.slug}`;
    await as(shop.ownerId, "select public.purchase_receive($1, $2, $3, $4::jsonb, null, null)", [shop.tenantId, order.id, key, JSON.stringify(received)]);
    // Reenvio do mesmo recebimento não soma de novo.
    await as(shop.ownerId, "select public.purchase_receive($1, $2, $3, $4::jsonb, null, null)", [shop.tenantId, order.id, key, JSON.stringify(received)]);
    const status = (await withSuperuser((c) => c.query<{ status: string }>("select status from public.purchase_orders where id = $1", [order.id]))).rows[0]!.status;
    return { orderId: order.id, status };
  }

  async function connectChannel(shop: Shop, channel: "mercadolivre" | "shopee", links: string[]) {
    const account = `PILOTO-${channel}-${shop.slug}`;
    const connectionId = (
      await service<{ id: string }>("select public.sales_channel_connect($1, $2, $3, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [
        shop.tenantId,
        channel,
        account,
      ])
    ).rows[0]!.id;
    const itemId = channel === "mercadolivre" ? `MLB${Date.now().toString().slice(-9)}` : Date.now().toString().slice(-9);
    const listing = links.map((sku, i) => ({
      sku,
      variation: `${channel === "mercadolivre" ? 18 : 28}${String(i + 1).padStart(4, "0")}`,
    }));
    await service("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
      connectionId,
      JSON.stringify(
        listing.map((l) => ({
          external_item_id: itemId,
          external_variation_id: l.variation,
          title: shop.items[l.sku]!.label,
          variation_sku: shop.items[l.sku]!.sku,
          variation_label: shop.items[l.sku]!.label,
          item_status: channel === "shopee" ? "NORMAL" : "active",
          channel_stock: 0,
        })),
      ),
    ]);
    for (const l of listing) {
      await withSuperuser((c) =>
        c.query(
          `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id, confirmed_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [shop.tenantId, channel, account, itemId, l.variation, shop.items[l.sku]!.productId, shop.items[l.sku]!.variantId, shop.ownerId],
        ),
      );
    }
    await as(shop.ownerId, "select public.sales_channel_set_stock_sync($1, $2, true)", [shop.tenantId, connectionId]);
    await as(shop.ownerId, "select public.sales_channel_set_stock_publish($1, $2, true)", [shop.tenantId, connectionId]);
    const activated = (
      await withSuperuser((c) => c.query<{ t: Date }>("select max(started_at) as t from public.sales_channel_stock_activations where connection_id = $1", [connectionId]))
    ).rows[0]!.t.getTime();
    return { channel, connectionId, account, itemId, listing, activated };
  }
  type Conn = Awaited<ReturnType<typeof connectChannel>>;

  /** Simula o worker de publicação: só as linhas desta conexão, canal responde bem. */
  async function deliverPublications(conn: Conn) {
    // Fila global: repete enquanto esta conexão tiver tarefa pendente ou
    // segura por outro arquivo de teste rodando em paralelo.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { rows } = await service<{ id: string; claim_token: string; connection_id: string; desired_quantity: number }>("select * from public.sales_channel_claim_stock_publications(200)");
      for (const r of rows) {
        if (r.connection_id !== conn.connectionId) {
          await service("update public.sales_channel_stock_publications set status = 'pending', claimed_at = null where id = $1", [r.id]);
          continue;
        }
        await service("select public.sales_channel_finish_stock_publication($1, $2, $3, 'confirmed', null)", [r.id, r.claim_token, r.desired_quantity]);
      }
      const left = await service<{ n: number }>(
        "select count(*)::int as n from public.sales_channel_stock_publications where connection_id = $1 and status in ('pending', 'sending')",
        [conn.connectionId],
      );
      if (left.rows[0]!.n === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Anúncios cuja quantidade confirmada no canal difere do disponível na VEXO. */
  async function channelDivergences(shop: Shop, conn: Conn) {
    let count = 0;
    const { rows } = await withSuperuser((c) =>
      c.query<{ external_variation_id: string; status: string; confirmed_quantity: number | null }>(
        "select external_variation_id, status, confirmed_quantity from public.sales_channel_stock_publications where connection_id = $1",
        [conn.connectionId],
      ),
    );
    for (const l of conn.listing) {
      const pub = rows.find((r) => r.external_variation_id === l.variation);
      if (!pub || pub.status !== "confirmed" || pub.confirmed_quantity !== (await stock(shop.items[l.sku]!)).available) count += 1;
    }
    return count;
  }

  async function channelSale(conn: Conn, externalId: string, sku: string, shop: Shop, paid: number) {
    const l = conn.listing.find((x) => x.sku === sku)!;
    const at = new Date(Math.max(conn.activated + 1000, Date.now() - 1000)).toISOString();
    await service("select public.sales_channel_upsert_order($1, $2::jsonb)", [
      conn.connectionId,
      JSON.stringify({
        external_order_id: externalId,
        external_pack_id: null,
        external_status: conn.channel === "shopee" ? "READY_TO_SHIP" : "paid",
        external_status_detail: null,
        // O adaptador do canal já mapeia o status (paid / READY_TO_SHIP → PAID).
        vexo_status: "PAID",
        currency: "BRL",
        total_amount: paid,
        paid_amount: paid,
        ordered_at: at,
        external_updated_at: at,
        external_closed_at: at,
        shipping_id: null,
        shipment_known: false,
        shipment_status: null,
        shipment_shipped_at: null,
        items: [
          {
            external_item_id: conn.itemId,
            external_variation_id: l.variation,
            seller_sku: null,
            title: shop.items[sku]!.label,
            variation_label: shop.items[sku]!.label,
            quantity: 1,
            unit_price: paid,
            currency: "BRL",
          },
        ],
      }),
    ]);
    const { rows } = await withSuperuser((c) =>
      c.query<{ stock_status: string }>("select stock_status from public.sales_channel_orders where connection_id = $1 and external_order_id = $2", [conn.connectionId, externalId]),
    );
    return rows[0]!.stock_status;
  }

  async function siteSale(shop: Shop, sku: string) {
    const item = shop.items[sku]!;
    const cartId = randomUUID();
    const ownerHash = randomBytes(32).toString("hex");
    await asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, shop.tenantId, ownerHash]);
        await c.query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, $4, 1)", [cartId, shop.tenantId, item.productId, item.variantId]);
      },
      { commit: true },
    );
    await service(
      `select public.checkout_cart_secure(
         $1::uuid, $2::uuid, $3::text, 'Cliente site', 'site@example.test', '+5511999999999',
         $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
         'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
      [shop.tenantId, cartId, ownerHash, JSON.stringify({ zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" })],
    );
    const order = (
      await withSuperuser((c) => c.query<{ id: string; order_number: string }>("select id, order_number from public.orders where tenant_id = $1 order by created_at desc limit 1", [shop.tenantId]))
    ).rows[0]!;
    // Pagamento confirmado (Pix manual conferido pelo lojista).
    await withSuperuser((c) => c.query("update public.orders set payment_status = 'APPROVED', status = 'PAID' where id = $1", [order.id]));
    return order;
  }

  async function pdvSale(shop: Shop, session: string, sku: string, method: "cash" | "pix") {
    const item = shop.items[sku]!;
    return asR<{ saleId: string; saleNumber: string }>(shop.operatorId, "select public.pos_finalize_sale($1, $2, $3, $4::jsonb, $5, $6, $7) as r", [
      shop.tenantId,
      session,
      randomUUID(),
      JSON.stringify([{ product_id: item.productId, variant_id: item.variantId, quantity: 1 }]),
      method,
      method === "cash" ? item.price : null,
      item.price,
    ]);
  }

  async function exchange(shop: Shop, saleNumber: string, fromSku: string, toSku: string, location: string | null) {
    const found = await asR<{ sale_id: string; items: Array<{ sale_item_id: string; variant_id: string | null }> }>(shop.operatorId, "select public.after_sales_find_sale($1, $2) as r", [
      shop.tenantId,
      saleNumber.slice(-6),
    ]);
    const from = shop.items[fromSku]!;
    const to = shop.items[toSku]!;
    const opened = await asR<{ case_id: string; difference: string; status: string }>(
      shop.operatorId,
      "select public.after_sales_open_case($1, $2, $3, 'exchange', 'Capacidade errada', 'Cliente balcão', $4::jsonb, $5::jsonb) as r",
      [
        shop.tenantId,
        `troca-${shop.slug}`,
        found.sale_id,
        JSON.stringify([{ sale_item_id: found.items.find((i) => i.variant_id === from.variantId)!.sale_item_id, quantity: 1 }]),
        JSON.stringify([{ product_id: to.productId, variant_id: to.variantId, quantity: 1 }]),
      ],
    );
    const difference = n(opened.difference);
    if (difference !== 0) await as(shop.operatorId, "select public.after_sales_settle($1, $2, $3, 'cash')", [shop.tenantId, opened.case_id, `troca-pg-${shop.slug}`]);
    const caseItem = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.after_sales_case_items where case_id = $1", [opened.case_id]))).rows[0]!.id;
    await as(shop.operatorId, "select public.after_sales_receive($1, $2, $3, $4::jsonb)", [shop.tenantId, opened.case_id, `troca-rec-${shop.slug}`, JSON.stringify([{ case_item_id: caseItem, quantity: 1 }])]);
    const inspected = await asR<{ status: string; restocked: number }>(shop.operatorId, "select public.after_sales_inspect($1, $2, $3, $4, $5::jsonb) as r", [
      shop.tenantId,
      opened.case_id,
      `troca-insp-${shop.slug}`,
      location,
      JSON.stringify([{ case_item_id: caseItem, apt: 1, damaged: 0 }]),
    ]);
    return { difference, status: inspected.status, restocked: inspected.restocked };
  }

  async function ship(shop: Shop, orderId: string, sku: string) {
    const op = <T,>(sql: string, p: unknown[]) => asR<T>(shop.operatorId, sql, p);
    const opened = await op<{ fulfillment_id: string }>("select public.fulfillment_open($1, 'site_order', $2) as r", [shop.tenantId, orderId]);
    const pkg = (await op<{ package_id: string }>("select public.fulfillment_new_package($1, $2, 'shipping', $3) as r", [shop.tenantId, opened.fulfillment_id, randomUUID()])).package_id;
    const scanned = await op<{ status_code: string }>("select public.fulfillment_scan($1, $2, $3, $4) as r", [shop.tenantId, pkg, shop.items[sku]!.sku, randomUUID()]);
    expect(scanned.status_code).toBe("applied");
    expect((await op<{ status: string }>("select public.fulfillment_pack($1, $2, $3) as r", [shop.tenantId, pkg, randomUUID()])).status).toBe("packed");
    await as(shop.operatorId, "select public.fulfillment_label($1, $2, 'Correios', 'BR123456789BR')", [shop.tenantId, pkg]);
    expect((await op<{ status_code: string }>("select public.fulfillment_ship($1, $2, $3) as r", [shop.tenantId, pkg, randomUUID()])).status_code).toBe("applied");
    return (await withSuperuser((c) => c.query<{ status: string }>("select status from public.orders where id = $1", [orderId]))).rows[0]!.status;
  }

  async function closeCash(shop: Shop, session: string) {
    const expected = n((await withSuperuser((c) => c.query<{ v: string }>("select (private.pos_session_totals($1)->>'expectedCash') as v", [session]))).rows[0]!.v);
    await as(shop.operatorId, "select public.pos_close_cash_session($1, $2, $3)", [shop.tenantId, session, expected]);
    const { rows } = await withSuperuser((c) => c.query<{ status: string }>("select status from public.pos_cash_sessions where id = $1", [session]));
    expect(rows[0]!.status).toBe("closed");
    return 0; // contado = esperado; a diferença do dia é zero.
  }

  /** Arquivo de repasse do canal: recebido menor que o previsto pela regra. */
  async function payout(shop: Shop, externalId: string, gross: number, feeCents: number, shippingCents: number, receivedCents: number) {
    const lines = [
      {
        line_no: 1,
        date: new Date().toISOString().slice(0, 10),
        reference: externalId,
        batch: `L-${shop.slug}`,
        gross_cents: Math.round(gross * 100),
        fee_cents: feeCents,
        shipping_cents: shippingCents,
        adjustment_cents: receivedCents - (Math.round(gross * 100) - feeCents - shippingCents),
        net_cents: receivedCents,
      },
    ];
    const imported = await asR<{ status: string; import_id: string }>(shop.ownerId, "select public.finance_import_statement($1, 'payout', 'repasse.csv', $2, $3::jsonb) as r", [
      shop.tenantId,
      createHash("sha256").update(JSON.stringify(lines)).digest("hex"),
      JSON.stringify(lines),
    ]);
    expect(imported.status).toBe("applied");
    const line = (await withSuperuser((c) => c.query<{ id: string; status: string }>("select id, status from public.finance_statement_lines where import_id = $1", [imported.import_id]))).rows[0]!;
    if (line.status === "difference") await as(shop.ownerId, "select public.finance_resolve_difference($1, $2, 'fee', 'Tarifa do canal')", [shop.tenantId, line.id]);
    return line.status;
  }

  async function margin(shop: Shop) {
    return asR<{
      summary: Record<string, number>;
      orders: Array<{ channel: string; reference: string; contribution_cents: number; expected_payout_cents: number; received_cents: number | null; missing_cost_lines: number }>;
    }>(shop.ownerId, "select public.margin_report($1, current_date - 1, current_date + 1, null) as r", [shop.tenantId]);
  }

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    if (process.env.PILOT_REPORT) writeFileSync(process.env.PILOT_REPORT, JSON.stringify({ runId, generatedAt: new Date().toISOString(), profiles: reports }, null, 2));
    await pool.end();
  });

  it("Perfil A — VEXO como ERP principal (livraria e casa)", async () => {
    const t0 = Date.now();
    const steps: ProfileReport["steps"] = [];
    let setupSteps = 0;
    const shop = await createShop("Livraria e Casa", "piloto-a", [
      { name: "Livro de receitas", price: 50, sku: "LIV" },
      { name: "Garrafa térmica", price: 80, sku: "GAR", option: "Capacidade", values: [["500 ml", "GAR-500", 80], ["1 L", "GAR-1L", 100]] },
    ]);
    setupSteps += 2; // loja + catálogo
    shops.a = shop;
    const [book, g500, g1l] = ["LIV", "GAR-500", "GAR-1L"].map((k) => shop.items[k]!) as [Item, Item, Item];
    await as(shop.ownerId, "select public.margin_save_fee_rule($1, 'mercadolivre', 1400, 0, 600, true, true)", [shop.tenantId]);
    setupSteps += 1;

    // 1. Compra parcial: a garrafa de 500 ml chega pela metade.
    const po = await purchasePartial(shop, [
      { sku: "LIV", ordered: 10, received: 10, costCents: 2000 },
      { sku: "GAR-500", ordered: 8, received: 4, costCents: 3500 },
      { sku: "GAR-1L", ordered: 4, received: 4, costCents: 4500 },
    ]);
    setupSteps += 1;
    expect(po.status).toBe("partially_received");
    expect([(await stock(book)).available, (await stock(g500)).available, (await stock(g1l)).available]).toEqual([10, 4, 4]);
    steps.push({ step: "Compra parcial", result: "ok", note: "4 de 8 garrafas 500 ml; reenvio do recebimento não somou" });

    // 2. Inventário: falta um livro na prateleira.
    const location = await defaultLocation(shop);
    const count = (await as<{ id: string }>(shop.operatorId, "select public.inventory_count_start($1, $2, null) as id", [shop.tenantId, location])).rows[0]!.id;
    await as(shop.operatorId, "select public.inventory_count_record($1, $2, $3, null, 9, 'set')", [shop.tenantId, count, book.productId]);
    expect((await asR<{ divergences: number }>(shop.operatorId, "select public.inventory_count_submit($1, $2) as r", [shop.tenantId, count])).divergences).toBe(1);
    await as(shop.ownerId, "select public.inventory_count_review($1, $2, $3, true)", [shop.tenantId, `rev-${shop.slug}`, count]);
    expect((await stock(book)).available).toBe(9);
    steps.push({ step: "Inventário", result: "ok", note: "1 livro a menos; operador conta, dono aprova" });

    // 3. Publicação no Mercado Livre.
    const ml = await connectChannel(shop, "mercadolivre", ["LIV", "GAR-500", "GAR-1L"]);
    setupSteps += 2; // conectar + vincular anúncios
    await deliverPublications(ml);
    expect(await channelDivergences(shop, ml)).toBe(0);
    steps.push({ step: "Publicação", result: "ok", note: "3 anúncios confirmados com o saldo da VEXO" });

    // 4. Vendas: PDV (primeira venda), site e canal.
    const session = (await as<{ id: string }>(shop.operatorId, "select public.pos_open_cash_session($1, 100) as id", [shop.tenantId])).rows[0]!.id;
    setupSteps += 1;
    const first = await pdvSale(shop, session, "LIV", "pix");
    const msToFirstSale = Date.now() - t0;
    const forExchange = await pdvSale(shop, session, "GAR-500", "cash");
    const site = await siteSale(shop, "GAR-1L");
    const mlOrder = `2000${runId.replace(/\D/g, "").padEnd(8, "1").slice(0, 8)}`;
    expect(await channelSale(ml, mlOrder, "GAR-500", shop, 80)).toBe("applied");
    expect([(await stock(book)).available, (await stock(g500)).available, (await stock(g1l)).available]).toEqual([8, 2, 3]);
    steps.push({ step: "Vendas PDV, site e canal", result: "ok", note: `${first.saleNumber}, ${site.order_number}, ML ${mlOrder}` });

    // 5. Troca no balcão: 500 ml por 1 L, diferença de R$ 20 em dinheiro.
    const ex = await exchange(shop, forExchange.saleNumber, "GAR-500", "GAR-1L", null);
    expect(ex).toEqual({ difference: 20, status: "resolved", restocked: 1 });
    expect([(await stock(g500)).available, (await stock(g1l)).available]).toEqual([3, 2]);
    steps.push({ step: "Troca", result: "ok", note: "diferença R$ 20 paga; a 500 ml apta voltou ao estoque" });

    // 6. Expedição do pedido do site.
    expect(await ship(shop, site.id, "GAR-1L")).toBe("SHIPPED");
    steps.push({ step: "Expedição", result: "ok", note: "leitura do SKU, volume, etiqueta e despacho" });

    // 7. Canal recebe o estoque novo depois das vendas e da troca.
    await deliverPublications(ml);
    const chDiv = await channelDivergences(shop, ml);

    // 8. Fechamento do caixa: R$ 100 + 80 (garrafa) + 20 (troca).
    const cashDifference = await closeCash(shop, session);
    steps.push({ step: "Fechamento do caixa", result: "ok", note: "contado igual ao esperado" });

    // 9. Repasse: regra prevê 80 − 11,20 − 6 = 62,80; chegou 62,00.
    const payoutStatus = await payout(shop, mlOrder, 80, 1120, 600, 6200);
    const rep = await margin(shop);
    const mlRow = rep.orders.find((o) => o.reference === mlOrder)!;
    expect(mlRow.expected_payout_cents).toBe(6280);
    steps.push({
      step: "Repasse",
      result: "ok",
      note: `previsto R$ 62,80 pela regra, recebido R$ 62,00: diferença de R$ 0,80 rastreada (linha ${payoutStatus}, resolvida como tarifa)`,
    });

    // 10. Margem: livro 50 − 20 = 30; garrafa no ML 80 − 35 − 11,20 − 6 = 27,80.
    const pdvRow = rep.orders.find((o) => o.reference === first.saleNumber)!;
    expect(n(pdvRow.contribution_cents)).toBe(3000);
    expect(n(mlRow.contribution_cents)).toBe(2780);
    steps.push({ step: "Margem", result: "ok", note: "custo da compra e taxa do canal vigentes na venda" });

    reports.push({
      profile: "A — VEXO como ERP principal",
      mode: "native",
      categories: "Livros (sem variação) e casa (garrafa por capacidade)",
      setupSteps,
      msToFirstSale,
      balanceDivergences: await balanceDivergences(shop),
      channelDivergences: chDiv,
      erpDivergences: null,
      payoutExpectedCents: n(mlRow.expected_payout_cents),
      payoutReceivedCents: n(mlRow.received_cents ?? 0),
      payoutDifferenceCents: n(mlRow.expected_payout_cents) - n(mlRow.received_cents ?? 0),
      cashDifference,
      contributionCents: n(rep.summary.contribution_cents ?? rep.summary.contribution ?? 0),
      missingCostLines: rep.orders.reduce((s, o) => s + n(o.missing_cost_lines), 0),
      steps,
    });
    const r = reports.at(-1)!;
    expect([r.balanceDivergences, r.channelDivergences, r.missingCostLines]).toEqual([0, 0, 0]);
  });

  it("Perfil B — ERP externo preservado (eletrônicos)", async () => {
    const t0 = Date.now();
    const steps: ProfileReport["steps"] = [];
    let setupSteps = 0;
    const shop = await createShop("Eletrônicos Exemplo", "piloto-b", [
      { name: "Cabo HDMI 2 m", price: 40, sku: "CABO" },
      { name: "Secador de cabelo", price: 200, sku: "SEC", option: "Voltagem", values: [["127 V", "SEC-127", 200], ["220 V", "SEC-220", 200]] },
    ]);
    setupSteps += 2;
    shops.b = shop;
    const [cable, s127, s220] = ["CABO", "SEC-127", "SEC-220"].map((k) => shop.items[k]!) as [Item, Item, Item];
    await as(shop.ownerId, "select public.margin_save_fee_rule($1, 'shopee', 2000, 400, 0, true, true)", [shop.tenantId]);
    setupSteps += 1;

    // 1. Conectar o ERP, importar o catálogo (vincula o que já existe) e adotar o saldo do ERP.
    const connection = await asR<string>(shop.ownerId, "select public.erp_connect($1, 'ERP Exemplo', 'vault:erp/piloto-b', $2) as r", [shop.tenantId, randomBytes(32).toString("base64url")]);
    const sim = (op: string, p: object) => serviceR(`select public.erp_simulator($1, '${op}', $2::jsonb) as r`, [connection, JSON.stringify(p)]);
    await sim("seed_product", { external_id: "ERP-CABO", name: "Cabo HDMI 2 m", sku: cable.sku, price: "40.00" });
    await sim("seed_product", {
      external_id: "ERP-SEC",
      name: "Secador de cabelo",
      price: "200.00",
      variants: [
        { external_id: "ERP-SEC-127", sku: s127.sku, attributes: { Voltagem: "127 V" } },
        { external_id: "ERP-SEC-220", sku: s220.sku, attributes: { Voltagem: "220 V" } },
      ],
    });
    for (const [ext, q] of [["ERP-CABO", 12], ["ERP-SEC-127", 5], ["ERP-SEC-220", 2]] as const) await sim("set_balance", { external_id: ext, balance: q });
    await importErpCatalog(connection, erpStore, erpProvider(connection));
    await syncErpConnection(connection, erpStore, erpProvider(connection), Date.now() + 20_000);
    await serviceR("select public.erp_stage_stock_baseline($1, $2::jsonb) as r", [
      shop.tenantId,
      JSON.stringify([
        { product_id: cable.productId, variant_id: null, erp_balance: 12 },
        { product_id: s127.productId, variant_id: s127.variantId, erp_balance: 5 },
        { product_id: s220.productId, variant_id: s220.variantId, erp_balance: 2 },
      ]),
    ]);
    // Local zerado × ERP com saldo: troca de modo exige decisão explícita.
    const blocked = await pgCode(as(shop.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP Exemplo', null)", [shop.tenantId, JSON.stringify({ catalog: "erp", price: "erp", stock: "erp", fiscal: "vexo", finance: "vexo" })]));
    expect(blocked.message).toContain("divergences_require_resolution");
    await as(shop.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP Exemplo', 'use_erp')", [
      shop.tenantId,
      JSON.stringify({ catalog: "erp", price: "erp", stock: "erp", fiscal: "vexo", finance: "vexo" }),
    ]);
    setupSteps += 3; // conectar, importar, adotar saldo
    expect([(await stock(cable)).available, (await stock(s127)).available, (await stock(s220)).available]).toEqual([12, 5, 2]);
    steps.push({ step: "Conexão com o ERP", result: "ok", note: "catálogo vinculado sem duplicar; saldo do ERP adotado com decisão explícita" });

    // 2. Compra parcial lançada na VEXO: vira movimento enviado ao ERP.
    const po = await purchasePartial(shop, [
      { sku: "SEC-220", ordered: 6, received: 3, costCents: 11000 },
      { sku: "CABO", ordered: 10, received: 0, costCents: 1500 },
    ]);
    setupSteps += 1;
    expect(po.status).toBe("partially_received");
    expect((await stock(s220)).available).toBe(5);
    steps.push({ step: "Compra parcial", result: "ok", note: "3 de 6 secadores 220 V; o movimento segue para o ERP como evento de estoque" });

    // 3. Inventário: com o estoque no ERP, a contagem é feita lá.
    const location = await defaultLocation(shop);
    const inv = await pgCode(as(shop.operatorId, "select public.inventory_count_start($1, $2, null)", [shop.tenantId, location]));
    expect(inv.message).toContain("erp_controls_stock");
    steps.push({ step: "Inventário", result: "gap", note: "bloqueado de propósito: com estoque no ERP a contagem é feita no ERP; a VEXO recebe o saldo novo na sincronização" });

    // 4. Publicação na Shopee com o saldo local (= ERP).
    const shopee = await connectChannel(shop, "shopee", ["CABO", "SEC-127", "SEC-220"]);
    setupSteps += 2;
    await deliverPublications(shopee);
    expect(await channelDivergences(shop, shopee)).toBe(0);
    steps.push({ step: "Publicação", result: "ok", note: "3 anúncios confirmados" });

    // 5. Vendas: PDV, site e Shopee.
    const session = (await as<{ id: string }>(shop.operatorId, "select public.pos_open_cash_session($1, 50) as id", [shop.tenantId])).rows[0]!.id;
    setupSteps += 1;
    const first = await pdvSale(shop, session, "CABO", "cash");
    const msToFirstSale = Date.now() - t0;
    const forExchange = await pdvSale(shop, session, "SEC-127", "pix");
    const site = await siteSale(shop, "SEC-220");
    const shopeeOrder = `24${runId.replace(/\D/g, "").padEnd(10, "3").slice(0, 10)}`;
    expect(await channelSale(shopee, shopeeOrder, "CABO", shop, 40)).toBe("applied");
    expect([(await stock(cable)).available, (await stock(s127)).available, (await stock(s220)).available]).toEqual([10, 4, 4]);
    steps.push({ step: "Vendas PDV, site e canal", result: "ok", note: `${first.saleNumber}, ${site.order_number}, Shopee ${shopeeOrder}` });

    // 6. Troca: 127 V por 220 V (mesmo preço).
    const ex = await exchange(shop, forExchange.saleNumber, "SEC-127", "SEC-220", null);
    expect(ex).toEqual({ difference: 0, status: "resolved", restocked: 1 });
    expect([(await stock(s127)).available, (await stock(s220)).available]).toEqual([5, 3]);
    steps.push({ step: "Troca", result: "ok", note: "voltagem trocada sem diferença; a 127 V apta voltou" });

    // 7. Expedição.
    expect(await ship(shop, site.id, "SEC-220")).toBe("SHIPPED");
    steps.push({ step: "Expedição", result: "ok", note: "despachado com rastreio" });

    // 8. Sincronização com o ERP: vendas e movimentos chegam uma vez; saldo oficial = local.
    const synced = await syncErpConnection(connection, erpStore, erpProvider(connection), Date.now() + 20_000);
    expect(synced.stopped).toBe("done");
    const again = await syncErpConnection(connection, erpStore, erpProvider(connection), Date.now() + 20_000);
    expect(again.processed ?? 0).toBe(0);
    const recon = await asR<Array<{ external_id: string; local: number; erp_balance: number; pending: number; difference: number }>>(shop.ownerId, "select public.erp_stock_reconciliation($1) as r", [
      shop.tenantId,
    ]);
    const erpDivergences = recon.filter((r) => r.difference !== 0 || r.pending !== 0).length;
    const { rows: docs } = await withSuperuser((c) => c.query<{ received_count: number }>("select received_count from public.erp_simulator_documents where connection_id = $1", [connection]));
    expect(docs.every((d) => d.received_count === 1)).toBe(true);
    steps.push({ step: "Sincronização com o ERP", result: erpDivergences === 0 ? "ok" : "gap", note: `${docs.length} documentos recebidos uma vez; ${erpDivergences} item(ns) com diferença ou pendência` });

    await deliverPublications(shopee);
    const chDiv = await channelDivergences(shop, shopee);

    // 9. Fechamento do caixa.
    const cashDifference = await closeCash(shop, session);
    steps.push({ step: "Fechamento do caixa", result: "ok", note: "contado igual ao esperado" });

    // 10. Repasse da Shopee: regra prevê 40 − 8 − 4 = 28; chegou 28.
    const payoutStatus = await payout(shop, shopeeOrder, 40, 1200, 0, 2800);
    const rep = await margin(shop);
    const shRow = rep.orders.find((o) => o.reference === shopeeOrder)!;
    expect(shRow.expected_payout_cents).toBe(2800);
    steps.push({
      step: "Repasse",
      result: payoutStatus === "difference" ? "gap" : "ok",
      note:
        payoutStatus === "difference"
          ? "recebido igual ao previsto pela regra (R$ 28), mas o Financeiro cria o título pelo bruto (R$ 40) e pede resolução manual da linha como tarifa"
          : "conciliado sem intervenção",
    });

    // 11. Margem: cabo comprado antes da VEXO não tem custo (R$ 0 recebido na compra).
    const missing = rep.orders.reduce((s, o) => s + n(o.missing_cost_lines), 0);
    steps.push({
      step: "Margem",
      result: missing > 0 ? "gap" : "ok",
      note: missing > 0 ? `${missing} linha(s) sem custo: saldo veio do ERP sem custo médio; informar o custo uma vez na tela Margem` : "custo presente em todas as vendas",
    });

    reports.push({
      profile: "B — ERP externo preservado",
      mode: "connected",
      categories: "Eletrônicos (secador por voltagem) e acessórios (cabo sem variação)",
      setupSteps,
      msToFirstSale,
      balanceDivergences: await balanceDivergences(shop),
      channelDivergences: chDiv,
      erpDivergences,
      payoutExpectedCents: n(shRow.expected_payout_cents),
      payoutReceivedCents: n(shRow.received_cents ?? 0),
      payoutDifferenceCents: n(shRow.expected_payout_cents) - n(shRow.received_cents ?? 0),
      cashDifference,
      contributionCents: n(rep.summary.contribution_cents ?? rep.summary.contribution ?? 0),
      missingCostLines: missing,
      steps,
    });
    const r = reports.at(-1)!;
    expect([r.balanceDivergences, r.channelDivergences, r.erpDivergences]).toEqual([0, 0, 0]);
  });

  it("isolamento entre os dois pilotos e permissões mínimas", async () => {
    const { a, b } = shops;
    // Dono de uma loja não lê margem, estoque nem ERP da outra.
    expect((await pgCode(as(a.ownerId, "select public.margin_report($1, current_date - 1, current_date + 1, null)", [b.tenantId]))).code).toBe("42501");
    expect((await pgCode(as(b.ownerId, "select public.erp_stock_reconciliation($1)", [a.tenantId]))).code).toBe("42501");
    expect((await as(a.ownerId, "select id from public.product_inventory where tenant_id = $1", [b.tenantId])).rows).toHaveLength(0);
    expect((await as(b.ownerId, "select id from public.finance_titles where tenant_id = $1", [a.tenantId])).rows).toHaveLength(0);
    // Operador vende e conta, mas não aprova inventário, não troca modo ERP nem mexe em taxas.
    expect((await pgCode(as(a.operatorId, "select public.margin_save_fee_rule($1, 'mercadolivre', 1000, 0, 0, true, true)", [a.tenantId]))).code).toBe("42501");
    expect((await pgCode(as(b.operatorId, "select public.erp_change_mode($1, 'native', '{}'::jsonb, null, 'keep_vexo')", [b.tenantId]))).code).toBe("42501");
  });
});
