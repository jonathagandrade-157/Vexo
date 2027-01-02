/**
 * Rentabilidade e margem (JON-193).
 *
 * Aceite: venda de R$ 100 − R$ 45 de mercadoria − R$ 14 de comissão − R$ 6
 * de frete = R$ 35 antes de impostos e despesas fixas; repasse previsto
 * R$ 80 e realizado R$ 77 (diferença R$ 3); efeito de devolução parcial.
 * Também: custo e taxa vigentes na venda (mudar depois não reescreve),
 * custo ausente explícito, taxa não contada duas vezes, comparação por
 * canal e produto, permissões, isolamento e cálculo de vendas anteriores.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

type Row = {
  margin_id: string;
  channel: string;
  reference: string;
  status: string;
  captured_late: boolean;
  has_rule: boolean;
  gross_cents: number;
  discount_cents: number;
  shipping_charged_cents: number;
  returned_cents: number;
  net_revenue_cents: number;
  cost_cents: number;
  missing_cost_lines: number;
  commission_cents: number;
  fixed_fee_cents: number;
  shipping_cost_cents: number;
  contribution_cents: number;
  expected_payout_cents: number;
  received_cents: number | null;
};
type Report = {
  summary: Record<string, number>;
  by_channel: Array<Record<string, number | string>>;
  by_product: Array<{ label: string; quantity: number; revenue: number; cost: number; fees_and_discounts: number; contribution: number; missing: number }>;
  orders: Row[];
  missing_costs: Array<{ line_id: string; reference: string; label: string }>;
};

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Rentabilidade: margem por produto, canal e pedido", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let otherTenant: string;
  let ownerId: string;
  let managerId: string;
  let operatorId: string;
  let otherOwner: string;
  let book: string;
  let bottle: string;
  let bottle500: string;
  let dryer: string;
  let dryer220: string;
  let session: string;
  let connection: string;
  const account = `MRG-ML-${runId}`;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const owner = <T,>(sql: string, params: unknown[] = []) => as<T>(ownerId, sql, params);
  const service = <T,>(sql: string, params: unknown[] = []) => asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const key = (label: string) => `${label}-${runId}`;
  const n = (v: unknown) => Number(v);

  const report = async (channel: string | null = null, user = ownerId) =>
    (await as<{ r: Report }>(user, "select public.margin_report($1, current_date - 1, current_date + 1, $2) as r", [tenantId, channel])).rows[0]!.r;
  const order = async (reference: string) => {
    const row = (await report()).orders.find((o) => o.reference === reference);
    expect(row, reference).toBeDefined();
    return row!;
  };
  const rule = (channel: string, bps: number, fixed: number, shipping: number, withheld: boolean, refund: boolean, user = ownerId) =>
    as(user, "select public.margin_save_fee_rule($1, $2, $3, $4, $5, $6, $7)", [tenantId, channel, bps, fixed, shipping, withheld, refund]);
  async function sell(items: Array<{ product_id: string; variant_id?: string; quantity: number }>, total: number) {
    return (
      await as<{ r: { saleId: string; saleNumber: string } }>(operatorId, "select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, $5) as r", [
        tenantId,
        session,
        randomUUID(),
        JSON.stringify(items),
        total,
      ])
    ).rows[0]!.r;
  }
  async function channelOrder(external: string, paid: number, items: Array<{ item: string; variation?: string; title: string; quantity: number; price: number }>) {
    await withSuperuser(async (c) => {
      const id = (
        await c.query<{ id: string }>(
          `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
           values ($1, $2, 'mercadolivre', $3, $4, 'paid', 'PAID', 'BRL', $5, $5, now()) returning id`,
          [tenantId, connection, account, external, paid],
        )
      ).rows[0]!.id;
      for (const [i, it] of items.entries()) {
        await c.query(
          `insert into public.sales_channel_order_items (order_id, tenant_id, position, external_item_id, external_variation_id, title, quantity, unit_price, currency)
           values ($1, $2, $3, $4, $5, $6, $7, $8, 'BRL')`,
          [id, tenantId, i + 1, it.item, it.variation ?? null, it.title, it.quantity, it.price],
        );
      }
    });
  }

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const user = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-mrg-${runId}@fixtures.test`])).rows[0]!.id;
      ownerId = await user("owner");
      managerId = await user("manager");
      operatorId = await user("operator");
      otherOwner = await user("other");
      const tenant = async (slug: string, by: string) =>
        (await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ($1, $1, $2, 'active', now()) returning id", [`${slug}-${runId}`, by])).rows[0]!.id;
      tenantId = await tenant("margem", ownerId);
      otherTenant = await tenant("margem-b", otherOwner);
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5), ($1, $6, $7), ($8, $9, $3)", [
        tenantId, ownerId, fx.roleIds.OWNER, managerId, fx.roleIds.MANAGER, operatorId, fx.roleIds.OPERATOR, otherTenant, otherOwner,
      ]);
      await giveUnlimitedPlan(c, [tenantId, otherTenant]);

      const product = async (name: string, price: number) =>
        (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, $4, 'active') returning id", [tenantId, name, name.toLowerCase().replace(/\W+/g, "-"), price])).rows[0]!.id;
      const variant = async (productId: string, option: string, value: string, sku: string, price: number) => {
        const opt = (await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, $3, 0) returning id", [tenantId, productId, option])).rows[0]!.id;
        const val = (await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, 0) returning id", [tenantId, opt, value])).rows[0]!.id;
        return (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, $4, $5::uuid[], true) returning id", [tenantId, productId, `${sku}-${runId}`, price, [val]])).rows[0]!.id;
      };
      // Varejo geral: livro sem variação, garrafa por capacidade, secador por voltagem.
      book = await product("Livro de receitas", 50);
      bottle = await product("Garrafa térmica", 40);
      bottle500 = await variant(bottle, "Capacidade", "500 ml", "GAR-500", 40);
      dryer = await product("Secador", 150);
      dryer220 = await variant(dryer, "Voltagem", "220V", "SEC-220", 150);
      // Custo médio vindo das compras; o secador ainda não tem custo.
      await c.query(
        `insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity, average_cost_cents)
         values ($1, $2, null, 50, 2700), ($1, $3, $4, 50, 1800), ($1, $5, $6, 50, null)`,
        [tenantId, book, bottle, bottle500, dryer, dryer220],
      );
    });
    session = (await as<{ id: string }>(operatorId, "select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
    connection = (
      await service<{ id: string }>("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tenantId, account])
    ).rows[0]!.id;
    await withSuperuser((c) =>
      c.query(
        `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id)
         values ($1, 'mercadolivre', $2, 'MLB-LIV', '', $3, null), ($1, 'mercadolivre', $2, 'MLB-GAR', 'V500', $4, $5)`,
        [tenantId, account, book, bottle, bottle500],
      ),
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  it("regras por canal: só dono e admin configuram; operador não vê margem", async () => {
    await expectCode(rule("mercadolivre", 1400, 0, 600, true, true, managerId), "42501");
    await expectCode(rule("mercadolivre", 10001, 0, 600, true, true), "22023");
    await expectCode(rule("ifood", 1400, 0, 600, true, true), "22023");
    await rule("mercadolivre", 1400, 0, 600, true, true);
    await rule("pos", 200, 0, 0, false, false);
    await expectCode(report(null, operatorId), "42501");
    await expect(report(null, managerId)).resolves.toMatchObject({ summary: expect.any(Object) });
  });

  it("aceite: R$ 100 − 45 − 14 − 6 = R$ 35; previsto R$ 80, recebido R$ 77, diferença R$ 3 sem contar a taxa duas vezes", async () => {
    const external = `30000${runId.replace(/\D/g, "").padEnd(6, "3").slice(0, 6)}`;
    await channelOrder(external, 100, [
      { item: "MLB-LIV", title: "Livro de receitas", quantity: 1, price: 60 },
      { item: "MLB-GAR", variation: "V500", title: "Garrafa térmica", quantity: 1, price: 40 },
    ]);
    const before = await order(external);
    expect(before).toMatchObject({
      channel: "mercadolivre",
      status: "active",
      has_rule: true,
      gross_cents: 10000,
      net_revenue_cents: 10000,
      cost_cents: 4500,
      missing_cost_lines: 0,
      commission_cents: 1400,
      shipping_cost_cents: 600,
      contribution_cents: 3500,
      expected_payout_cents: 8000,
      received_cents: 0,
    });

    // Repasse do marketplace: líquido R$ 77 (já descontadas comissão e frete).
    const lines = [{ line_no: 1, date: "2026-12-20", reference: external, batch: "L-1", gross_cents: 10000, fee_cents: 2300, shipping_cents: 0, adjustment_cents: 0, net_cents: 7700 }];
    await owner("select public.finance_import_statement($1, 'payout', 'repasse.csv', $2, $3::jsonb)", [tenantId, createHash("sha256").update(key("payout")).digest("hex"), JSON.stringify(lines)]);
    const after = await order(external);
    expect([after.expected_payout_cents, after.received_cents, n(after.received_cents) - after.expected_payout_cents]).toEqual([8000, 7700, -300]);
    // Realizado parte do recebido (comissão e frete já retidos): 77 − 45 = 32, não 77 − 45 − 14 − 6.
    expect(n(after.received_cents) - after.cost_cents).toBe(3200);

    // Taxa vigente na venda: mudar a regra depois não reescreve o pedido.
    await rule("mercadolivre", 1600, 100, 800, true, true);
    expect(await order(external)).toMatchObject({ commission_cents: 1400, fixed_fee_cents: 0, shipping_cost_cents: 600, contribution_cents: 3500 });
    // Custo vigente na venda: o custo médio subiu, o pedido não muda.
    await withSuperuser((c) => c.query("update public.product_inventory set average_cost_cents = 3500 where product_id = $1 and variant_id is null", [book]));
    expect((await order(external)).cost_cents).toBe(4500);
    await withSuperuser((c) => c.query("update public.product_inventory set average_cost_cents = 2700 where product_id = $1 and variant_id is null", [book]));

    const ml = (await report("mercadolivre")).by_channel;
    expect(ml).toEqual([expect.objectContaining({ channel: "mercadolivre", orders: 1, contribution: 3500, expected: 8000, received: 7700 })]);
  });

  it("devolução parcial no PDV: receita sai, custo do item apto volta, o avariado é perda; comissão segue a regra", async () => {
    const sale = await sell([{ product_id: book, quantity: 3 }], 150);
    // 150 − 3×27 − 2% de 150 = 66.
    expect(await order(sale.saleNumber)).toMatchObject({ channel: "pos", net_revenue_cents: 15000, cost_cents: 8100, commission_cents: 300, contribution_cents: 6600, expected_payout_cents: 15000, received_cents: 15000 });

    const found = (await as<{ r: { sale_id: string; items: Array<{ sale_item_id: string }> } }>(operatorId, "select public.after_sales_find_sale($1, $2) as r", [tenantId, sale.saleNumber.slice(-6)])).rows[0]!.r;
    const opened = (
      await as<{ r: { case_id: string } }>(operatorId, "select public.after_sales_open_case($1, $2, $3, 'return', 'Arrependimento', 'Cliente', $4::jsonb, '[]'::jsonb) as r", [
        tenantId,
        key("dev"),
        found.sale_id,
        JSON.stringify([{ sale_item_id: found.items[0]!.sale_item_id, quantity: 2 }]),
      ])
    ).rows[0]!.r;
    await owner("select public.after_sales_settle($1, $2, $3, 'pix')", [tenantId, opened.case_id, key("dev-pix")]);
    const caseItem = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.after_sales_case_items where case_id = $1", [opened.case_id]))).rows[0]!.id;
    await as(operatorId, "select public.after_sales_receive($1, $2, $3, $4::jsonb)", [tenantId, opened.case_id, key("dev-rec"), JSON.stringify([{ case_item_id: caseItem, quantity: 2 }])]);
    // Pendente de inspeção: ainda não mexe na margem.
    expect((await order(sale.saleNumber)).returned_cents).toBe(0);
    await as(operatorId, "select public.after_sales_inspect($1, $2, $3, null, $4::jsonb)", [tenantId, opened.case_id, key("dev-insp"), JSON.stringify([{ case_item_id: caseItem, apt: 1, damaged: 1, note: "Capa rasgada" }])]);

    // 150 − 100 devolvidos = 50; custo (3 − 1 apto) × 27 = 54; comissão do cartão não volta: 3 → −7.
    const after = await order(sale.saleNumber);
    expect(after).toMatchObject({ returned_cents: 10000, net_revenue_cents: 5000, cost_cents: 5400, commission_cents: 300, contribution_cents: -700 });
    // Reembolso em Pix sai do recebido: 150 − 100 = 50 = previsto.
    expect([after.expected_payout_cents, after.received_cents]).toEqual([5000, 5000]);
    const { rows: applied } = await withSuperuser((c) => c.query<{ returned_cents: string; restocked_cost_cents: string; lost_cost_cents: string }>("select * from public.sale_margin_returns where after_sales_case_id = $1", [opened.case_id]));
    expect(applied.map((a) => [n(a.returned_cents), n(a.restocked_cost_cents), n(a.lost_cost_cents)])).toEqual([[10000, 2700, 2700]]);
    // Reaplicar não duplica.
    await withSuperuser((c) => c.query("select private.margin_apply_after_sales($1)", [opened.case_id]));
    expect((await order(sale.saleNumber)).returned_cents).toBe(10000);

    // Por produto: o livro aparece com 1 unidade líquida e o rateio da taxa.
    const livro = (await report("pos")).by_product.find((p) => p.label === "Livro de receitas")!;
    expect(livro).toMatchObject({ quantity: 1, revenue: 5000, cost: 5400, fees_and_discounts: 300, contribution: -700 });
  });

  it("custo ausente fica explícito; quem gerencia informa uma vez e a margem se completa", async () => {
    const sale = await sell([{ product_id: dryer, variant_id: dryer220, quantity: 1 }], 150);
    const row = await order(sale.saleNumber);
    expect([row.missing_cost_lines, row.cost_cents]).toEqual([1, 0]);
    const r = await report();
    expect(r.summary.incomplete).toBeGreaterThanOrEqual(1);
    const missing = r.missing_costs.find((m) => m.reference === sale.saleNumber)!;
    expect(missing.label).toBe("Secador · 220V");

    await expectCode(as(managerId, "select public.margin_set_missing_cost($1, $2, 9000)", [tenantId, missing.line_id]), "42501");
    await expectCode(owner("select public.margin_set_missing_cost($1, $2, -1)", [tenantId, missing.line_id]), "22023");
    expect((await owner<{ r: { status: string } }>("select public.margin_set_missing_cost($1, $2, 9000) as r", [tenantId, missing.line_id])).rows[0]!.r.status).toBe("saved");
    expect((await owner<{ r: { status: string } }>("select public.margin_set_missing_cost($1, $2, 1) as r", [tenantId, missing.line_id])).rows[0]!.r.status).toBe("already_set");
    expect(await order(sale.saleNumber)).toMatchObject({ missing_cost_lines: 0, cost_cents: 9000, contribution_cents: 15000 - 9000 - 300 });
  });

  it("pedido do site: frete cobrado entra; sem regra fica marcado; estorno sai dos totais", async () => {
    const number = `S-${runId}`;
    await withSuperuser(async (c) => {
      const id = (
        await c.query<{ id: string }>(
          `insert into public.orders (tenant_id, order_number, status, customer_name, customer_email, customer_phone, shipping_address, subtotal, discount_total, shipping_total, total, payment_status)
           values ($1, $2, 'PAID', 'Cliente', 'cliente@fixtures.test', '11999990000', '{"zip":"01001000","street":"Rua A","number":"1","neighborhood":"Centro","city":"São Paulo","state":"SP"}'::jsonb, 80, 0, 15, 95, 'APPROVED') returning id`,
          [tenantId, number],
        )
      ).rows[0]!.id;
      await c.query("insert into public.order_items (order_id, tenant_id, product_id, product_name, product_slug, quantity, unit_price, subtotal, variant_id, variant_label) values ($1, $2, $3, 'Garrafa térmica', 'garrafa', 2, 40, 80, $4, '500 ml')", [
        id,
        tenantId,
        bottle,
        bottle500,
      ]);
    });
    // 80 + 15 de frete cobrado − 2 × 18 = 59; sem regra para o site: sem taxa, marcado.
    expect(await order(number)).toMatchObject({ has_rule: false, gross_cents: 8000, discount_cents: 0, shipping_charged_cents: 1500, net_revenue_cents: 9500, cost_cents: 3600, contribution_cents: 5900, expected_payout_cents: 9500, received_cents: 9500 });
    expect((await report("site")).summary.without_rule).toBe(1);

    await withSuperuser((c) => c.query("update public.orders set payment_status = 'REFUNDED' where order_number = $1", [number]));
    expect((await order(number)).status).toBe("refunded");
    expect((await report("site")).summary.orders).toBe(0);
  });

  it("comparação entre canais e período", async () => {
    const r = await report();
    const channels = r.by_channel.map((c) => c.channel).sort();
    expect(channels).toEqual(["mercadolivre", "pos"]);
    expect(r.summary.contribution).toBe(r.by_channel.reduce((s, c) => s + n(c.contribution), 0));
    await expectCode(owner("select public.margin_report($1, current_date, current_date - 1, null)", [tenantId]), "22023");
    await expectCode(owner("select public.margin_report($1, current_date - 400, current_date, null)", [tenantId]), "22023");
    const past = (await owner<{ r: Report }>("select public.margin_report($1, current_date - 30, current_date - 2, null) as r", [tenantId])).rows[0]!.r;
    expect(past.summary.orders).toBe(0);
  });

  it("vendas anteriores: calculadas depois, marcadas; idempotente", async () => {
    const sale = await sell([{ product_id: book, quantity: 1 }], 50);
    await withSuperuser((c) => c.query("delete from public.sale_margins where source_type = 'pos_sale' and source_id = $1", [sale.saleId]));
    await expectCode(as(managerId, "select public.margin_backfill($1, current_date - 1)", [tenantId]), "42501");
    const first = (await owner<{ r: { captured: number } }>("select public.margin_backfill($1, current_date - 1) as r", [tenantId])).rows[0]!.r;
    expect(first.captured).toBe(1);
    expect(await order(sale.saleNumber)).toMatchObject({ captured_late: true, cost_cents: 2700 });
    expect((await owner<{ r: { captured: number } }>("select public.margin_backfill($1, current_date - 1) as r", [tenantId])).rows[0]!.r.captured).toBe(0);
    const { rows } = await withSuperuser((c) => c.query<{ n: string }>("select count(*) as n from public.sale_margins where source_type = 'pos_sale' and source_id = $1", [sale.saleId]));
    expect(n(rows[0]!.n)).toBe(1);
  });

  it("isolamento: outra loja não lê, não informa custo nem configura", async () => {
    await expectCode(as(otherOwner, "select public.margin_report($1, current_date - 1, current_date + 1, null)", [tenantId]), "42501");
    const { rows: visible } = await as<{ n: string }>(otherOwner, "select count(*) as n from public.sale_margins");
    expect(n(visible[0]!.n)).toBe(0);
    const { rows: lines } = await withSuperuser((c) => c.query<{ id: string }>("select id from public.sale_margin_lines where tenant_id = $1 limit 1", [tenantId]));
    await expectCode(as(otherOwner, "select public.margin_set_missing_cost($1, $2, 1)", [otherTenant, lines[0]!.id]), "P0002");
    await expectCode(as(otherOwner, "select public.margin_save_fee_rule($1, 'pos', 0, 0, 0, false, true)", [tenantId]), "42501");
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select public.margin_report($1, current_date, current_date, null)", [tenantId])), "42501");
    // Dados de margem não são graváveis direto, nem pelo dono.
    await expectCode(owner("update public.sale_margin_lines set unit_cost_cents = 1 where tenant_id = $1", [tenantId]), "42501");
  });
});
