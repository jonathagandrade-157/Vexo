/**
 * JON-222 etapa 3 — compra em duas etapas, venda de três, devolução de uma.
 *
 * Uma única jornada, na mesma loja descartável: pedido de compra de 10 cabos
 * com frete, recebido em 6 + 4; venda de 3 no PDV; devolução de 1 com
 * reembolso em Pix e peça apta de volta ao estoque. Confere quantidade,
 * reposição, valor restituído, custo usado na margem (o custo médio da
 * compra) e que cada movimento do estoque aponta para o documento de origem.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

type Movement = { delta: number; available_delta: number; balance_after: number; reason: string; reference_type: string | null; reference_id: string | null; unit_cost_cents: string | null };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Compra em duas etapas, venda de três e devolução de uma (JON-222)", { timeout: 60_000 }, () => {
  let tenantId: string;
  let ownerId: string;
  let operatorId: string;
  let cable: string;
  let supplierId: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const owner = <T,>(sql: string, params: unknown[] = []) => as<T>(ownerId, sql, params);
  const operator = <T,>(sql: string, params: unknown[] = []) => as<T>(operatorId, sql, params);
  const key = (label: string) => `${label}-${runId}`;

  async function inventory() {
    const { rows } = await withSuperuser((c) =>
      c.query<{ q: number; avg: string | null }>("select stock_quantity as q, average_cost_cents as avg from public.product_inventory where product_id = $1", [cable]),
    );
    return { q: rows[0]!.q, avg: rows[0]!.avg === null ? null : Number(rows[0]!.avg) };
  }
  async function movements() {
    const { rows } = await withSuperuser((c) =>
      c.query<Movement>(
        `select delta, available_delta, balance_after, reason, reference_type, reference_id, unit_cost_cents
           from public.inventory_movements where product_id = $1 and reason <> 'opening_balance' order by created_at, id`,
        [cable],
      ),
    );
    return rows;
  }

  beforeAll(async () => {
    const fx = await buildFixtures();
    await withSuperuser(async (c) => {
      ownerId = (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-jrn-${runId}@fixtures.test`])).rows[0]!.id;
      operatorId = (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`operator-jrn-${runId}@fixtures.test`])).rows[0]!.id;
      tenantId = (
        await c.query<{ id: string }>(
          "insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja jornada ERP', $1, $2, 'active', now()) returning id",
          [`jornada-erp-${runId}`, ownerId],
        )
      ).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [tenantId, ownerId, fx.roleIds.OWNER, operatorId, fx.roleIds.OPERATOR]);
      await giveUnlimitedPlan(c, [tenantId]);
      cable = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Cabo USB-C', 'cabo-usb-c', 50, 'active') returning id", [tenantId])).rows[0]!.id;
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 0)", [tenantId, cable]);
    });
    supplierId = (await owner<{ id: string }>("select public.purchase_save_supplier($1, null, 'Distribuidora Exemplo', null, null, null, null, true) as id", [tenantId])).rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("quantidade, reposição, valor restituído, custo da margem e documento de cada movimento", async () => {
    // 1. Compra de 10 a R$ 10,00 com R$ 1,00 de frete, recebida em 6 + 4.
    const po = (await owner<{ r: { id: string } }>("select public.purchase_order_create($1, $2, $3::jsonb, 100, current_date + 7, array[30], null) as r", [
      tenantId,
      supplierId,
      JSON.stringify([{ product_id: cable, variant_id: null, quantity: 10, unit_cost_cents: 1000 }]),
    ])).rows[0]!.r.id;
    const line = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.purchase_order_items where purchase_order_id = $1", [po]))).rows[0]!.id;
    const receive = (k: string, qty: number) =>
      owner<{ r: { status: string; order_status: string; pending: number; receipt_id: string } }>("select public.purchase_receive($1, $2, $3, $4::jsonb, 'Depósito', null) as r", [
        tenantId,
        po,
        key(k),
        JSON.stringify([{ item_id: line, received: qty }]),
      ]).then((r) => r.rows[0]!.r);

    const first = await receive("rec-1", 6);
    expect(first).toMatchObject({ status: "received", order_status: "partially_received", pending: 4 });
    expect((await receive("rec-1", 6)).status).toBe("duplicate"); // reenvio não soma
    const second = await receive("rec-2", 4);
    expect(second).toMatchObject({ status: "received", order_status: "received", pending: 0 });
    // Frete rateado por recebimento: (6 × 1000 + 60) / 6 = 1010; depois (6 × 1010 + 4 × 1000 + 40) / 10 = 1010.
    expect(await inventory()).toEqual({ q: 10, avg: 1010 });

    // 2. Venda de 3 no PDV (R$ 50 cada, Pix).
    const session = (await operator<{ id: string }>("select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
    const sale = (
      await operator<{ r: { saleId: string; saleNumber: string } }>("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 150) as r", [
        tenantId,
        session,
        randomUUID(),
        JSON.stringify([{ product_id: cable, quantity: 3 }]),
      ])
    ).rows[0]!.r;
    expect((await inventory()).q).toBe(7);

    const marginRow = async () =>
      (await owner<{ r: { orders: Array<Record<string, unknown>> } }>("select public.margin_report($1, current_date - 1, current_date + 1, 'pos') as r", [tenantId])).rows[0]!.r.orders.find(
        (o) => o.reference === sale.saleNumber,
      )!;
    // Custo da margem = custo médio da compra na hora da venda: 3 × 1010.
    expect(await marginRow()).toMatchObject({ net_revenue_cents: 15000, cost_cents: 3030, returned_cents: 0, missing_cost_lines: 0 });

    // 3. Devolução de 1: reembolso em Pix (gerente/dono), recebimento e inspeção apta.
    const found = (await operator<{ r: { sale_id: string; items: Array<{ sale_item_id: string; returnable: number }> } }>("select public.after_sales_find_sale($1, $2) as r", [tenantId, sale.saleNumber])).rows[0]!.r;
    expect(found.items).toEqual([expect.objectContaining({ returnable: 3 })]);
    const opened = (
      await operator<{ r: { case_id: string; difference: string } }>(
        "select public.after_sales_open_case($1, $2, $3, 'return', 'Arrependimento', 'Cliente', $4::jsonb, '[]'::jsonb) as r",
        [tenantId, key("dev"), found.sale_id, JSON.stringify([{ sale_item_id: found.items[0]!.sale_item_id, quantity: 1 }])],
      )
    ).rows[0]!.r;
    expect(Number(opened.difference)).toBe(-50); // valor a restituir
    const settled = (await owner<{ r: { amount: string } }>("select public.after_sales_settle($1, $2, $3, 'pix') as r", [tenantId, opened.case_id, key("dev-pix")])).rows[0]!.r;
    expect(Number(settled.amount)).toBe(50);
    const caseItem = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.after_sales_case_items where case_id = $1", [opened.case_id]))).rows[0]!.id;
    await operator("select public.after_sales_receive($1, $2, $3, $4::jsonb)", [tenantId, opened.case_id, key("dev-rec"), JSON.stringify([{ case_item_id: caseItem, quantity: 1 }])]);
    await operator("select public.after_sales_inspect($1, $2, $3, null, $4::jsonb)", [tenantId, opened.case_id, key("dev-insp"), JSON.stringify([{ case_item_id: caseItem, apt: 1 }])]);
    expect((await inventory()).q).toBe(8); // 10 − 3 + 1 reposto
    expect((await operator<{ r: { items: Array<{ returnable: number }> } }>("select public.after_sales_find_sale($1, $2) as r", [tenantId, sale.saleNumber])).rows[0]!.r.items[0]!.returnable).toBe(2);

    // Margem depois da devolução: receita 150 − 50; custo das 2 que ficaram com o cliente.
    expect(await marginRow()).toMatchObject({ returned_cents: 5000, net_revenue_cents: 10000, cost_cents: 2020, received_cents: 10000 });
    const { rows: applied } = await withSuperuser((c) =>
      c.query<{ returned_cents: string; restocked_cost_cents: string; lost_cost_cents: string }>("select * from public.sale_margin_returns where after_sales_case_id = $1", [opened.case_id]),
    );
    expect(applied.map((a) => [Number(a.returned_cents), Number(a.restocked_cost_cents), Number(a.lost_cost_cents)])).toEqual([[5000, 1010, 0]]);

    // 4. Rastreabilidade: cada movimento do estoque aponta para o seu documento.
    const moves = await movements();
    expect(moves.map((m) => [m.reason, m.delta, m.balance_after])).toEqual([
      ["purchase_receipt", 6, 6],
      ["purchase_receipt", 4, 10],
      ["sale", -3, 7],
      ["after_sales_restock", 1, 8],
    ]);
    expect(moves.map((m) => [m.reference_type, m.reference_id])).toEqual([
      ["purchase_receipt", first.receipt_id],
      ["purchase_receipt", second.receipt_id],
      ["pos_sale", sale.saleId],
      ["after_sales_case", opened.case_id],
    ]);
    // O custo de entrada fica no movimento do recebimento.
    expect(moves.slice(0, 2).map((m) => Number(m.unit_cost_cents))).toEqual([1010, 1010]);

    // A tela do item mostra o documento de cada movimento ao lojista.
    const state = (await operator<{ r: { movements: Array<{ reason: string; document: string | null }> } }>("select public.inventory_item_state($1, $2, null) as r", [tenantId, cable])).rows[0]!.r;
    const docs = state.movements.filter((m) => m.reason !== "opening_balance").map((m) => m.document);
    expect(docs).toEqual([expect.stringMatching(/^Atendimento AT-\d{6}$/), `Venda no PDV ${sale.saleNumber}`, "Compra #1", "Compra #1"]);
  });
});
