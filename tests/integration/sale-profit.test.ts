/**
 * LUCRO DESTA VENDA (JON-259)
 *
 * A tela do pedido e o comprovante do balcão mostram quanto sobrou da venda. O
 * número vem do banco (`margin_order`, a mesma conta do `margin_report`), sem
 * função nova. Este teste roda no PostgreSQL real, com as funções reais:
 *
 *   1. Venda de balcão com dois produtos: um com custo e outro sem. O valor do
 *      bloco bate, centavo a centavo, com o `margin_report` do mesmo dia filtrado
 *      para o canal. O custo que falta aparece (1 item) com o item certo.
 *   2. Quando o custo é informado, o lucro se completa e continua batendo com o relatório.
 *   3. Venda do site, paga e confirmada, bate do mesmo jeito (canal sem regra de taxa).
 *   4. Quem só opera o balcão (sem permissão do financeiro) não lê nada: nem a
 *      tabela de margens, nem `margin_order`, nem o relatório.
 *   5. Outra loja não lê a venda, nem com o identificador certo.
 *   6. (JON-273) Pedido de marketplace com comissão, taxa fixa e frete pago pela loja bate
 *      centavo a centavo com a linha do `margin_report` do canal.
 *   7. (JON-273) Pedido vendido antes de existir regra de taxa: a conta diz "sem regra" e não
 *      inventa taxa; a regra criada depois não reescreve a venda antiga.
 *   8. (JON-273) Caixa e outra loja não leem o lucro do pedido de marketplace.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildSaleProfit, type MarginOrderPayload } from "@/features/margin/sale-profit-logic";
import { asActor, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);
const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

interface ReportOrder extends MarginOrderPayload {
  expected_payout_cents: number;
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Lucro desta venda: bate com o relatório de margem", { timeout: 120_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let managerId: string;
  let operatorId: string;
  let otherOwnerId: string;
  let otherTenantId: string;
  let productWithCost: string;
  let productWithoutCost: string;
  let posSaleId: string;
  let today: string;

  const sql = <T,>(text: string, params: unknown[] = []) => withSuperuser((c) => c.query<T & Record<string, unknown>>(text, params));
  const as = <T,>(userId: string, text: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(text, params), { commit: true });
  const service = <T,>(text: string, params: unknown[] = []) => asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(text, params), { commit: true });
  const codeOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? "sem-código";
    }
  };

  const marginIdOf = async (sourceType: string, sourceId: string) =>
    (await as<{ id: string }>(ownerId, "select id from public.sale_margins where tenant_id = $1 and source_type = $2 and source_id = $3", [tenantId, sourceType, sourceId])).rows[0]!.id;
  const detail = async (marginId: string) => (await as<{ d: MarginOrderPayload }>(ownerId, "select public.margin_order($1, $2) as d", [tenantId, marginId])).rows[0]!.d;
  /** A linha da venda no relatório do dia, filtrado para o canal, como a tela de margem a lê. */
  const reportRow = async (channel: string, marginId: string, daysBack = 0) => {
    const report = (
      await as<{ r: { orders: ReportOrder[]; summary: { incomplete: number } } }>(
        ownerId,
        "select public.margin_report($1, ($2::date - $4::int), $2::date, $3) as r",
        [tenantId, today, channel, daysBack],
      )
    ).rows[0]!.r;
    return { row: report.orders.find((o) => o.margin_id === marginId)!, summary: report.summary };
  };

  const NUMBERS = [
    "gross_cents", "discount_cents", "shipping_charged_cents", "returned_cents", "net_revenue_cents", "cost_cents",
    "missing_cost_lines", "commission_cents", "fixed_fee_cents", "shipping_cost_cents", "contribution_cents",
  ] as const;

  beforeAll(async () => {
    fx = await buildFixtures();
    today = (await sql<{ d: string }>("select to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as d")).rows[0]!.d;
    ({ tenantId, ownerId, managerId, operatorId, otherTenantId, otherOwnerId } = await withSuperuser(async (c) => {
      const user = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`profit-${label}-${runId}@fixtures.test`])).rows[0]!.id;
      const [owner, manager, operator, otherOwner] = [await user("owner"), await user("manager"), await user("operator"), await user("other")];
      const tenant = async (label: string, createdBy: string) =>
        (
          await c.query<{ id: string }>(
            `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
             values ($1, $2, $3, 'active', now(), 'whatsapp', '11999999999') returning id`,
            [`Loja Lucro ${label}`, `lucro-${label}-${runId}`, createdBy],
          )
        ).rows[0]!.id;
      const [mine, theirs] = [await tenant("a", owner), await tenant("b", otherOwner)];
      const member = (t: string, u: string, role: keyof Fixtures["roleIds"]) => c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3)", [t, u, fx.roleIds[role]]);
      await member(mine, owner, "OWNER");
      await member(mine, manager, "MANAGER");
      await member(mine, operator, "OPERATOR");
      await member(theirs, otherOwner, "OWNER");
      await giveUnlimitedPlan(c, [mine, theirs]);
      await c.query("update public.shipping_settings set enabled = false where tenant_id = any($1::uuid[])", [[mine, theirs]]);
      return { tenantId: mine, ownerId: owner, managerId: manager, operatorId: operator, otherTenantId: theirs, otherOwnerId: otherOwner };
    }));

    // Regra do balcão: 2% de comissão e R$ 0,50 de taxa fixa, pagas à parte (não descontadas do repasse).
    await as(ownerId, "select public.margin_save_fee_rule($1, 'pos', 200, 50, 0, false, true)", [tenantId]);

    // Dois produtos: A com custo médio (R$ 27,00), B sem custo informado.
    productWithCost = (await sql<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Livro', $2, 60, 'active') returning id", [tenantId, `livro-${runId}`])).rows[0]!.id;
    productWithoutCost = (await sql<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Garrafa', $2, 40, 'active') returning id", [tenantId, `garrafa-${runId}`])).rows[0]!.id;
    await sql("insert into public.product_inventory (tenant_id, product_id, stock_quantity, average_cost_cents) values ($1, $2, 20, 2700), ($1, $3, 20, null)", [tenantId, productWithCost, productWithoutCost]);

    // O operador (caixa) vende 1 livro e 2 garrafas: R$ 60,00 + R$ 80,00 = R$ 140,00.
    const session = (await as<{ id: string }>(operatorId, "select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
    posSaleId = (
      await as<{ r: { saleId: string } }>(operatorId, "select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 140) as r", [
        tenantId,
        session,
        randomUUID(),
        JSON.stringify([{ product_id: productWithCost, quantity: 1 }, { product_id: productWithoutCost, quantity: 2 }]),
      ])
    ).rows[0]!.r.saleId;
  }, 120_000);

  afterAll(async () => {
    await pool.end();
  });

  it("balcão, um item com custo e outro sem: o valor bate centavo a centavo com o margin_report do dia, e o custo faltando aparece", async () => {
    const marginId = await marginIdOf("pos_sale", posSaleId);
    const payload = await detail(marginId);
    const { row, summary } = await reportRow("pos", marginId);

    for (const key of NUMBERS) expect(payload[key], key).toBe(row[key]);

    const result = buildSaleProfit(payload);
    expect(result.state).toBe("ok");
    if (result.state !== "ok") return;

    // A conta feita à mão: itens 14.000 − custo 2.700 (só o livro) − taxas (2% de 14.000 = 280 + 50) = 10.970.
    expect(payload.gross_cents).toBe(14000);
    expect(payload.cost_cents).toBe(2700);
    expect(payload.commission_cents + payload.fixed_fee_cents).toBe(330);
    expect(result.profitCents).toBe(10970);
    expect(result.profitCents).toBe(row.contribution_cents);

    // O aviso: 1 item sem custo (a garrafa, 2 unidades), e o relatório do dia também conta 1 venda incompleta.
    expect(result.missingCostCount).toBe(1);
    expect(result.missingCostItems).toMatchObject([{ label: "Garrafa", quantity: 2, productId: productWithoutCost }]);
    expect(summary.incomplete).toBe(1);
  });

  it("informar o custo completa o lucro, que continua batendo com o relatório", async () => {
    const marginId = await marginIdOf("pos_sale", posSaleId);
    const before = buildSaleProfit(await detail(marginId));
    if (before.state !== "ok") throw new Error("conta inválida");
    const lineId = before.missingCostItems[0]!.lineId;

    await as(ownerId, "select public.margin_set_missing_cost($1, $2, 1800)", [tenantId, lineId]);

    const payload = await detail(marginId);
    const { row, summary } = await reportRow("pos", marginId);
    for (const key of NUMBERS) expect(payload[key], key).toBe(row[key]);
    const after = buildSaleProfit(payload);
    if (after.state !== "ok") throw new Error("conta inválida");
    // Garrafa: 2 × R$ 18,00 = R$ 36,00. Custo total R$ 63,00. Sobra 14.000 − 6.300 − 330 = 7.370.
    expect(payload.cost_cents).toBe(6300);
    expect(after.profitCents).toBe(7370);
    expect(after.missingCostCount).toBe(0);
    expect(after.missingCostItems).toEqual([]);
    expect(summary.incomplete).toBe(0);
  });

  it("venda do site paga e confirmada: bate com o relatório do canal 'site' (sem regra de taxa, e a tela avisa)", async () => {
    const cartId = randomUUID();
    const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenantId, ownerHash]);
        await c.query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, null, 2)", [cartId, tenantId, productWithCost]);
      },
      { commit: true },
    );
    await service(
      `select public.checkout_cart_secure($1::uuid, $2::uuid, $3::text, 'Cliente site', 'site@example.test', '+5511999999999', $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
         'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
      [tenantId, cartId, ownerHash, JSON.stringify(ADDRESS)],
    );
    const orderId = (await sql<{ id: string }>("select id from public.orders where tenant_id = $1 order by created_at desc limit 1", [tenantId])).rows[0]!.id;

    // Antes de pagar não há lucro calculado (a tela diz que ele aparece quando o pagamento for confirmado).
    expect((await as(ownerId, "select id from public.sale_margins where source_type = 'site_order' and source_id = $1", [orderId])).rowCount).toBe(0);

    await as(ownerId, "select public.confirm_external_payment($1, $2, 'Pix recebido (teste sintético)')", [tenantId, orderId]);

    const marginId = await marginIdOf("site_order", orderId);
    const payload = await detail(marginId);
    const { row } = await reportRow("site", marginId);
    for (const key of NUMBERS) expect(payload[key], key).toBe(row[key]);
    const result = buildSaleProfit(payload);
    if (result.state !== "ok") throw new Error("conta inválida");
    // 2 livros: R$ 120,00 de receita e R$ 54,00 de custo; sem regra de taxa do site, taxas R$ 0,00.
    expect(result.profitCents).toBe(6600);
    expect(result.withoutFeeRule).toBe(true);
    expect(result.profitCents).toBe(row.contribution_cents);
  });

  it("pedido de marketplace com comissão, taxa fixa e frete: bate centavo a centavo com o margin_report do canal (JON-273)", async () => {
    const account = `LUCRO-ML-${runId}`;
    const connection = (
      await service<{ id: string }>("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tenantId, account])
    ).rows[0]!.id;
    await sql(
      `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id)
       values ($1, 'mercadolivre', $2, 'MLB-LUCRO', '', $3, null)`,
      [tenantId, account, productWithCost],
    );
    // Vendido ANTES de existir regra: a conta tem de dizer que não havia regra naquela data.
    const earlyOrder = (
      await sql<{ id: string }>(
        `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
         values ($1, $2, 'mercadolivre', $3, $4, 'paid', 'PAID', 'BRL', 60, 60, now() - interval '3 days') returning id`,
        [tenantId, connection, account, `ML-ANTIGO-${runId}`],
      )
    ).rows[0]!.id;
    await sql(
      `insert into public.sales_channel_order_items (order_id, tenant_id, position, external_item_id, external_variation_id, title, quantity, unit_price, currency)
       values ($1, $2, 1, 'MLB-LUCRO', null, 'Livro', 1, 60, 'BRL')`,
      [earlyOrder, tenantId],
    );

    // Regra do Mercado Livre: 14% de comissão, R$ 5,00 de taxa fixa e R$ 6,00 de frete pagos pela loja (descontados do repasse).
    await as(ownerId, "select public.margin_save_fee_rule($1, 'mercadolivre', 1400, 500, 600, true, true)", [tenantId]);

    const orderId = (
      await sql<{ id: string }>(
        `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
         values ($1, $2, 'mercadolivre', $3, $4, 'paid', 'PAID', 'BRL', 120, 120, now()) returning id`,
        [tenantId, connection, account, `ML-LUCRO-${runId}`],
      )
    ).rows[0]!.id;
    await sql(
      `insert into public.sales_channel_order_items (order_id, tenant_id, position, external_item_id, external_variation_id, title, quantity, unit_price, currency)
       values ($1, $2, 1, 'MLB-LUCRO', null, 'Livro', 2, 60, 'BRL')`,
      [orderId, tenantId],
    );

    const marginId = await marginIdOf("channel_order", orderId);
    const payload = await detail(marginId);
    const { row } = await reportRow("mercadolivre", marginId);
    for (const key of NUMBERS) expect(payload[key], key).toBe(row[key]);

    const result = buildSaleProfit(payload);
    if (result.state !== "ok") throw new Error("conta inválida");
    // À mão: itens 12.000 − custo 5.400 (2 × 2.700) − comissão 1.680 (14%) − taxa fixa 500 − frete 600 = 3.820.
    expect(payload.gross_cents).toBe(12000);
    expect(payload.cost_cents).toBe(5400);
    expect(payload.commission_cents).toBe(1680);
    expect(payload.fixed_fee_cents).toBe(500);
    expect(payload.shipping_cost_cents).toBe(600);
    expect(result.profitCents).toBe(3820);
    expect(result.profitCents).toBe(row.contribution_cents);
    expect(result.withoutFeeRule).toBe(false);
    expect(result.channelLabel).toBe("Mercado Livre");
    // A conta aberta mostra as taxas do canal (comissão + taxa fixa) numa linha só, e o frete da loja noutra.
    expect(result.rows.find((r) => r.key === "fees")?.cents).toBe(2180);
    expect(result.rows.find((r) => r.key === "shipping_cost")?.cents).toBe(600);

    // Venda antiga (antes de existir regra): sem taxa inventada, marcada como "sem regra", e a regra nova não a reescreve.
    const earlyMargin = await marginIdOf("channel_order", earlyOrder);
    const early = buildSaleProfit(await detail(earlyMargin));
    if (early.state !== "ok") throw new Error("conta inválida");
    const earlyReport = await reportRow("mercadolivre", earlyMargin, 5);
    expect(early.withoutFeeRule).toBe(true);
    expect(early.profitCents).toBe(earlyReport.row.contribution_cents);
    // 6.000 − 2.700 de custo, sem nenhuma taxa: a tela precisa avisar que o lucro está acima do real, nunca mostrar "taxa R$ 0,00".
    expect(early.profitCents).toBe(3300);
    expect(early.rows.find((r) => r.key === "fees")?.hideWhenZero).toBe(true);
  });

  it("negativo: caixa e outra loja não leem o lucro do pedido de marketplace (JON-273)", async () => {
    const marginId = (await sql<{ id: string }>("select id from public.sale_margins where tenant_id = $1 and source_type = 'channel_order' limit 1", [tenantId])).rows[0]!.id;
    expect(await codeOf(as(operatorId, "select public.margin_order($1, $2)", [tenantId, marginId]))).toBe("42501");
    expect((await as(operatorId, "select id from public.sale_margins where tenant_id = $1 and source_type = 'channel_order'", [tenantId])).rowCount).toBe(0);
    expect((await as(otherOwnerId, "select id from public.sale_margins where tenant_id = $1 and source_type = 'channel_order'", [tenantId])).rowCount).toBe(0);
    expect(await codeOf(as(otherOwnerId, "select public.margin_order($1, $2)", [tenantId, marginId]))).toBe("42501");
    expect(await codeOf(as(otherOwnerId, "select public.margin_order($1, $2)", [otherTenantId, marginId]))).toBe("P0002");
  });

  it("negativo: quem só opera o balcão não lê margem de jeito nenhum", async () => {
    const marginId = await marginIdOf("pos_sale", posSaleId);
    expect(await as<{ ok: boolean }>(operatorId, "select public.has_permission($1, 'margin.view') as ok", [tenantId]).then((r) => r.rows[0]!.ok)).toBe(false);
    expect((await as(operatorId, "select id from public.sale_margins where tenant_id = $1", [tenantId])).rowCount).toBe(0);
    expect((await as(operatorId, "select id from public.sale_margin_lines where tenant_id = $1", [tenantId])).rowCount).toBe(0);
    expect(await codeOf(as(operatorId, "select public.margin_order($1, $2)", [tenantId, marginId]))).toBe("42501");
    expect(await codeOf(as(operatorId, "select public.margin_report($1, $2::date, $2::date, null)", [tenantId, today]))).toBe("42501");
    // E o balcão dele continua funcionando: ele enxerga a própria venda, só não o lucro.
    expect((await as(operatorId, "select id from public.pos_sales where id = $1", [posSaleId])).rowCount).toBe(1);
  });

  it("o gerente vê o lucro, mas não informa custo (isso é do dono e do administrador)", async () => {
    const marginId = await marginIdOf("pos_sale", posSaleId);
    expect((await as<{ d: MarginOrderPayload }>(managerId, "select public.margin_order($1, $2) as d", [tenantId, marginId])).rows[0]!.d.margin_id).toBe(marginId);
    const line = (await sql<{ id: string }>("select id from public.sale_margin_lines where margin_id = $1 limit 1", [marginId])).rows[0]!.id;
    expect(await codeOf(as(managerId, "select public.margin_set_missing_cost($1, $2, 100)", [tenantId, line]))).toBe("42501");
  });

  it("negativo: outra loja não lê a venda, nem com o identificador certo", async () => {
    const marginId = await marginIdOf("pos_sale", posSaleId);
    // Pelo identificador da loja da venda: sem permissão lá.
    expect((await as(otherOwnerId, "select id from public.sale_margins where tenant_id = $1", [tenantId])).rowCount).toBe(0);
    expect((await as(otherOwnerId, "select id from public.sale_margins where id = $1", [marginId])).rowCount).toBe(0);
    expect(await codeOf(as(otherOwnerId, "select public.margin_order($1, $2)", [tenantId, marginId]))).toBe("42501");
    // Pelo identificador da própria loja, com a venda da outra: a venda não existe lá.
    expect(await codeOf(as(otherOwnerId, "select public.margin_order($1, $2)", [otherTenantId, marginId]))).toBe("P0002");
  });
});
