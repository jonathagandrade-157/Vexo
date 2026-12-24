/**
 * Financeiro do lojista (JON-189).
 *
 * Aceite: compra parcelada; recebimento em duas datas; estorno; o mesmo
 * arquivo importado duas vezes; repasse esperado de R$ 80 que chega como
 * R$ 77 deixa diferença de R$ 3 rastreável. Também: títulos nascidos das
 * fontes (PDV, site, marketplace), previsão x realizado, reprocessamento,
 * permissões, isolamento e separação da assinatura SaaS.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

/** Data de hoje em Brasília, a mesma de private.finance_today(): current_date segue o fuso da sessão (UTC no CI) e das 21h à meia-noite já é amanhã. */
const HOJE = "(now() at time zone 'America/Sao_Paulo')::date";

const runId = randomUUID().slice(0, 8);

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

type Title = { id: string; code: string; direction: string; counterparty: string | null; description: string; source_type: string; source_ref: string | null; installment: number; due_date: string; amount_cents: string; paid_cents: string; adjusted_cents: string; status: string };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Financeiro: pagar, receber e conciliar", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let managerId: string;
  let book: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const owner = <T,>(sql: string, params: unknown[] = []) => as<T>(ownerId, sql, params);
  const service = <T,>(sql: string, params: unknown[] = []) => asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const key = (label: string) => `${label}-${runId}`;
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  async function titles(where: string, params: unknown[] = []) {
    const { rows } = await withSuperuser((c) => c.query<Title>(`select * from public.finance_titles where tenant_id = $1 and ${where} order by code`, [tenantId, ...params]));
    return rows;
  }
  const n = (v: string | number) => Number(v);

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const o = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-fin-${runId}@fixtures.test`]);
      const m = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`manager-fin-${runId}@fixtures.test`]);
      ownerId = o.rows[0]!.id;
      managerId = m.rows[0]!.id;
      tenantId = (
        await c.query<{ id: string }>(
          "insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja financeiro', $1, $2, 'active', now()) returning id",
          [`financeiro-${runId}`, ownerId],
        )
      ).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [tenantId, ownerId, fx.roleIds.OWNER, managerId, fx.roleIds.MANAGER]);
      await giveUnlimitedPlan(c, [tenantId]);
      book = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Livro', 'livro', 50, 'active') returning id", [tenantId])).rows[0]!.id;
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 10)", [tenantId, book]);
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("compra parcelada vira duas contas a pagar; liquidar a parcela espelha na compra", async () => {
    const supplier = (await owner<{ id: string }>("select public.purchase_save_supplier($1, null, 'Editora Exemplo', null, null, null, null, true) as id", [tenantId])).rows[0]!.id;
    const order = (
      await owner<{ r: { id: string } }>("select public.purchase_order_create($1, $2, $3::jsonb, 0, null, array[30, 60], null) as r", [
        tenantId,
        supplier,
        JSON.stringify([{ product_id: book, variant_id: null, quantity: 10, unit_cost_cents: 2001 }]),
      ])
    ).rows[0]!.r;
    const { rows: items } = await withSuperuser((c) => c.query<{ id: string }>("select id from public.purchase_order_items where purchase_order_id = $1", [order.id]));
    await owner("select public.purchase_receive($1, $2, $3, $4::jsonb, null, null)", [tenantId, order.id, key("rec"), JSON.stringify([{ item_id: items[0]!.id, received: 10 }])]);

    const payables = await titles("source_type = 'purchase_payable'");
    expect(payables.map((t) => [t.direction, n(t.amount_cents), t.status])).toEqual([
      ["payable", 10005, "open"],
      ["payable", 10005, "open"],
    ]);
    const dueGap = (Date.parse(payables[1]!.due_date) - Date.parse(payables[0]!.due_date)) / 86_400_000;
    expect(dueGap).toBe(30);

    const r = await owner<{ r: { status: string; title: { status: string } } }>(`select public.finance_settle($1, $2, $3, 10005, ${HOJE}, 'boleto', null) as r`, [tenantId, key("boleto1"), payables[0]!.id]);
    expect(r.rows[0]!.r.title.status).toBe("paid");
    const { rows: events } = await withSuperuser((c) =>
      c.query<{ status: string }>("select e.status from public.accounts_payable_events e join public.finance_titles t on t.source_id = e.id where t.id = $1", [payables[0]!.id]),
    );
    expect(events[0]!.status).toBe("settled");
    // A mesma chave não paga duas vezes.
    expect((await owner<{ r: { status: string } }>(`select public.finance_settle($1, $2, $3, 10005, ${HOJE}, 'boleto', null) as r`, [tenantId, key("boleto1"), payables[0]!.id])).rows[0]!.r.status).toBe(
      "duplicate",
    );
  });

  it("recebimento em duas datas, estorno e previsão x realizado", async () => {
    const created = await owner<{ r: { title_ids: string[] } }>(`select public.finance_create_title($1, $2, 'receivable', 'Cliente Atacado', 'Venda a prazo', ${HOJE}, 10000, 1) as r`, [tenantId, key("prazo")]);
    const titleId = created.rows[0]!.r.title_ids[0]!;
    // Repetir a criação não duplica.
    expect((await owner<{ r: { status: string } }>(`select public.finance_create_title($1, $2, 'receivable', 'Cliente Atacado', 'Venda a prazo', ${HOJE}, 10000, 1) as r`, [tenantId, key("prazo")])).rows[0]!.r.status).toBe("duplicate");

    const first = await owner<{ r: { settlement_id: string; title: { status: string } } }>(`select public.finance_settle($1, $2, $3, 4000, ${HOJE} - 1, 'pix', null) as r`, [tenantId, key("rec1"), titleId]);
    expect(first.rows[0]!.r.title.status).toBe("partial");
    await expectCode(owner(`select public.finance_settle($1, $2, $3, 7000, ${HOJE}, 'pix', null)`, [tenantId, key("rec-mais"), titleId]), "P0001");
    const second = await owner<{ r: { settlement_id: string; title: { status: string } } }>(`select public.finance_settle($1, $2, $3, 6000, ${HOJE}, 'pix', null) as r`, [tenantId, key("rec2"), titleId]);
    expect(second.rows[0]!.r.title.status).toBe("paid");

    // Estorno da segunda: volta a parcial com R$ 60 em aberto.
    await expectCode(owner("select public.finance_reverse_settlement($1, $2, '  ')", [tenantId, second.rows[0]!.r.settlement_id]), "22023");
    const rev = await owner<{ r: { status: string; settlement_id: string } }>("select public.finance_reverse_settlement($1, $2, 'Pix devolvido pelo banco') as r", [tenantId, second.rows[0]!.r.settlement_id]);
    expect(rev.rows[0]!.r.status).toBe("applied");
    expect((await owner<{ r: { status: string } }>("select public.finance_reverse_settlement($1, $2, 'de novo') as r", [tenantId, second.rows[0]!.r.settlement_id])).rows[0]!.r.status).toBe("duplicate");
    await expectCode(owner("select public.finance_reverse_settlement($1, $2, 'estorno do estorno')", [tenantId, rev.rows[0]!.r.settlement_id]), "P0001");
    const [t] = await titles("id = $2", [titleId]);
    expect([n(t!.paid_cents), t!.status]).toEqual([4000, "partial"]);

    // Fluxo: ontem +40 realizado; hoje +60 −60 (estorno) realizado e 60 previsto.
    const { rows: flow } = await owner<{ day: string; forecast_in: string; realized_in: string }>(`select * from public.finance_cash_flow($1, ${HOJE} - 1, ${HOJE})`, [tenantId]);
    const today = flow[1]!;
    expect([n(flow[0]!.realized_in), n(today.realized_in)]).toEqual([4000, 0]);
    expect(n(today.forecast_in)).toBeGreaterThanOrEqual(6000);
  });

  it("vendas do PDV, do site e de marketplace viram títulos; Pix liquida na hora, cartão fica a receber", async () => {
    const session = (await owner<{ id: string }>("select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
    const sell = async (method: string) =>
      (
        await owner<{ r: { saleNumber: string } }>("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, $5, null, 50) as r", [
          tenantId,
          session,
          randomUUID(),
          JSON.stringify([{ product_id: book, quantity: 1 }]),
          method,
        ])
      ).rows[0]!.r.saleNumber;
    const pix = await sell("pix");
    const card = await sell("card");
    const [pixTitle] = await titles("source_ref = $2", [pix]);
    const [cardTitle] = await titles("source_ref = $2", [card]);
    expect([pixTitle!.status, n(pixTitle!.paid_cents)]).toEqual(["paid", 5000]);
    expect([cardTitle!.status, (Date.parse(cardTitle!.due_date) - Date.parse(pixTitle!.due_date)) / 86_400_000]).toEqual(["open", 30]);

    // Pedido do site: aprovado liquida; estornado estorna.
    const orderNumber = `SITE-${runId}`;
    await withSuperuser((c) =>
      c.query(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente Site', 'cliente@example.test', '11999999999', '{"zip":"01310100","street":"Rua","number":"1","neighborhood":"C","city":"SP","state":"SP"}', 120, 120)`,
        [tenantId, orderNumber],
      ),
    );
    expect((await titles("source_ref = $2", [orderNumber]))[0]!.status).toBe("open");
    await withSuperuser((c) => c.query("update public.orders set payment_status = 'APPROVED' where order_number = $1", [orderNumber]));
    expect((await titles("source_ref = $2", [orderNumber]))[0]!.status).toBe("paid");
    await withSuperuser((c) => c.query("update public.orders set payment_status = 'REFUNDED' where order_number = $1", [orderNumber]));
    const [refunded] = await titles("source_ref = $2", [orderNumber]);
    expect([refunded!.status, n(refunded!.paid_cents)]).toEqual(["cancelled", 0]);
  });

  it("repasse esperado de R$ 80 chega como R$ 77: diferença de R$ 3 rastreável; mesmo arquivo duas vezes não duplica", async () => {
    const account = `FIN-ML-${runId}`;
    const connection = (
      await service<{ id: string }>("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tenantId, account])
    ).rows[0]!.id;
    const external = `20000${runId.replace(/\D/g, "").padEnd(6, "7").slice(0, 6)}`;
    const late = `${external}9`;
    await withSuperuser((c) =>
      c.query(
        `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
         values ($1, $2, 'mercadolivre', $3, $4, 'paid', 'PAID', 'BRL', 80, 80, now())`,
        [tenantId, connection, account, external],
      ),
    );
    const [expected] = await titles("source_type = 'channel_order' and source_ref = $2", [external]);
    expect([expected!.direction, n(expected!.amount_cents), expected!.counterparty]).toEqual(["receivable", 8000, "Mercado Livre"]);

    const file = `data;pedido;lote;bruto;taxa;frete;ajuste;liquido\n2026-12-20;${external};L-1;80,00;3,00;0,00;0,00;77,00\n2026-12-20;${late};L-1;50,00;0,00;0,00;0,00;50,00`;
    const lines = [
      { line_no: 1, date: "2026-12-20", reference: external, batch: "L-1", gross_cents: 8000, fee_cents: 300, shipping_cents: 0, adjustment_cents: 0, net_cents: 7700 },
      { line_no: 2, date: "2026-12-20", reference: late, batch: "L-1", gross_cents: 5000, fee_cents: 0, shipping_cents: 0, adjustment_cents: 0, net_cents: 5000 },
    ];
    const imported = await owner<{ r: { status: string; import_id: string; result: Record<string, number> } }>("select public.finance_import_statement($1, 'payout', 'repasse.csv', $2, $3::jsonb) as r", [
      tenantId,
      sha(file),
      JSON.stringify(lines),
    ]);
    expect(imported.rows[0]!.r).toMatchObject({ status: "applied", result: { difference: 1, unmatched: 1 } });
    const importId = imported.rows[0]!.r.import_id;

    // Diferença rastreável: linha → título, esperado 80, recebido 77, diferença 3.
    const { rows: diffLines } = await withSuperuser((c) =>
      c.query<{ id: string; status: string; expected_cents: string; amount_cents: string; difference_cents: string; fee_cents: string; title_id: string }>(
        "select * from public.finance_statement_lines where import_id = $1 and line_no = 1",
        [importId],
      ),
    );
    const line = diffLines[0]!;
    expect([line.status, n(line.expected_cents), n(line.amount_cents), n(line.difference_cents), n(line.fee_cents), line.title_id]).toEqual(["difference", 8000, 7700, 300, 300, expected!.id]);
    const [afterPayout] = await titles("id = $2", [expected!.id]);
    expect([afterPayout!.status, n(afterPayout!.paid_cents)]).toEqual(["partial", 7700]);

    // O mesmo arquivo de novo: nada muda.
    const again = await owner<{ r: { status: string; import_id: string } }>("select public.finance_import_statement($1, 'payout', 'repasse (cópia).csv', $2, $3::jsonb) as r", [tenantId, sha(file), JSON.stringify(lines)]);
    expect(again.rows[0]!.r).toEqual({ status: "duplicate", import_id: importId });
    const { rows: counts } = await withSuperuser((c) =>
      c.query<{ lines: string; settlements: string }>(
        "select (select count(*) from public.finance_statement_lines where tenant_id = $1) as lines, (select count(*) from public.finance_settlements where title_id = $2) as settlements",
        [tenantId, expected!.id],
      ),
    );
    expect([n(counts[0]!.lines), n(counts[0]!.settlements)]).toEqual([2, 1]);

    // Revisão: a diferença era taxa do marketplace → título quitado com ajuste rastreado.
    await expectCode(as(managerId, "select public.finance_resolve_difference($1, $2, 'fee', null)", [tenantId, line.id]), "42501");
    await owner("select public.finance_resolve_difference($1, $2, 'fee', 'Tarifa de venda')", [tenantId, line.id]);
    const [resolved] = await titles("id = $2", [expected!.id]);
    expect([resolved!.status, n(resolved!.paid_cents), n(resolved!.adjusted_cents)]).toEqual(["paid", 7700, 300]);
    const { rows: adj } = await withSuperuser((c) => c.query<{ kind: string; amount_cents: string; statement_line_id: string }>("select * from public.finance_adjustments where title_id = $1", [expected!.id]));
    expect(adj.map((a) => [a.kind, n(a.amount_cents), a.statement_line_id])).toEqual([["fee", 300, line.id]]);

    // Reprocessar: o pedido que chegou depois casa agora.
    await withSuperuser((c) =>
      c.query(
        `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
         values ($1, $2, 'mercadolivre', $3, $4, 'paid', 'PAID', 'BRL', 50, 50, now())`,
        [tenantId, connection, account, late],
      ),
    );
    const re = await owner<{ r: { result: Record<string, number> } }>("select public.finance_reprocess_import($1, $2) as r", [tenantId, importId]);
    expect(re.rows[0]!.r.result).toEqual({ matched: 1 });
    expect((await titles("source_ref = $2", [late]))[0]!.status).toBe("paid");
    expect((await owner<{ r: { result: Record<string, number> } }>("select public.finance_reprocess_import($1, $2) as r", [tenantId, importId])).rows[0]!.r.result).toEqual({});
  });

  it("extrato bancário casa pelo código do título; permissões, isolamento e assinatura SaaS fora", async () => {
    const [card] = await titles("source_type = 'pos_sale' and status = 'open'");
    const file = `2026-12-21;Adquirente;${card!.code};50,00`;
    const r = await owner<{ r: { result: Record<string, number> } }>("select public.finance_import_statement($1, 'bank', 'extrato.csv', $2, $3::jsonb) as r", [
      tenantId,
      sha(file),
      JSON.stringify([{ line_no: 1, date: "2026-12-21", description: "Adquirente", reference: card!.code, amount_cents: 5000 }]),
    ]);
    expect(r.rows[0]!.r.result).toEqual({ matched: 1 });
    expect((await titles("id = $2", [card!.id]))[0]!.status).toBe("paid");

    // Gerente vê, não opera; outra loja e anon não veem nada.
    expect((await as(managerId, "select id from public.finance_titles where tenant_id = $1", [tenantId])).rows.length).toBeGreaterThan(0);
    await expectCode(as(managerId, `select public.finance_settle($1, $2, $3, 1, ${HOJE}, 'pix', null)`, [tenantId, key("ger"), card!.id]), "42501");
    expect((await as(fx.userBOwner, "select id from public.finance_titles where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(as(fx.userBOwner, `select * from public.finance_cash_flow($1, ${HOJE}, ${HOJE})`, [tenantId]), "42501");
    await expectCode(asActor({ role: "anon" }, (c) => c.query(`select * from public.finance_cash_flow($1, ${HOJE}, ${HOJE})`, [tenantId])), "42501");

    // A assinatura do VEXO não vira conta do lojista.
    const { rows } = await withSuperuser((c) => c.query<{ s: string }>("select distinct source_type as s from public.finance_titles where tenant_id = $1 order by 1", [tenantId]));
    expect(rows.map((x) => x.s).every((s) => ["purchase_payable", "purchase_credit", "pos_sale", "after_sales", "site_order", "channel_order", "manual"].includes(s))).toBe(true);
  });
});
