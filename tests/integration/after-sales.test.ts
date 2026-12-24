/**
 * Trocas, devoluções parciais e atendimento pós-venda (JON-188).
 *
 * Aceite: troca M→G com diferença; devolução parcial de outra venda; peça
 * avariada; reembolso repetido. A recomposição só afeta itens aptos, no
 * depósito certo; histórico com operador, motivo e caixa.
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

type CaseResult = { case_id: string; protocol: string; status: string; difference: string; settlement_status: string; status_code: string; store_credit_code?: string };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Pós-venda: trocas e devoluções", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let operatorId: string;
  let shirt: string;
  let sizeM: string;
  let sizeG: string;
  let book: string;
  let session: string;
  let depotB: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const owner = <T,>(sql: string, params: unknown[] = []) => as<T>(ownerId, sql, params);
  const operator = <T,>(sql: string, params: unknown[] = []) => as<T>(operatorId, sql, params);
  const key = (label: string) => `${label}-${runId}`;

  async function available(productId: string, variantId: string | null) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ q: number }>("select stock_quantity as q from public.product_inventory where product_id = $1 and variant_id is not distinct from $2", [productId, variantId]),
    );
    return rows[0]!.q;
  }
  async function atLocation(productId: string, variantId: string | null, locationId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ q: number }>(
        "select coalesce((select b.quantity from public.stock_location_balances b join public.product_inventory i on i.id = b.inventory_id where i.product_id = $1 and i.variant_id is not distinct from $2 and b.location_id = $3), 0) as q",
        [productId, variantId, locationId],
      ),
    );
    return rows[0]!.q;
  }
  async function expectedCash() {
    const { rows } = await withSuperuser((c) => c.query<{ v: string }>("select (private.pos_session_totals($1)->>'expectedCash') as v", [session]));
    return Number(rows[0]!.v);
  }
  async function sell(items: Array<{ product_id: string; variant_id?: string; quantity: number }>, method: "cash" | "pix", total: number) {
    const r = await operator<{ r: { saleId: string; saleNumber: string } }>("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, $5, $6, $7) as r", [
      tenantId,
      session,
      randomUUID(),
      JSON.stringify(items),
      method,
      method === "cash" ? total : null,
      total,
    ]);
    return r.rows[0]!.r;
  }
  async function saleItems(saleNumber: string) {
    const r = await operator<{ r: { sale_id: string; items: Array<{ sale_item_id: string; product_id: string; variant_id: string | null; returnable: number }> } }>(
      "select public.after_sales_find_sale($1, $2) as r",
      [tenantId, saleNumber],
    );
    return r.rows[0]!.r;
  }
  const openCase = (user: (sql: string, p?: unknown[]) => Promise<{ rows: Array<{ r: CaseResult }> }>, k: string, saleId: string, kind: string, items: unknown[], newItems: unknown[] = []) =>
    user("select public.after_sales_open_case($1, $2, $3, $4, 'Tamanho não serviu', 'Cliente Teste', $5::jsonb, $6::jsonb) as r", [
      tenantId,
      k,
      saleId,
      kind,
      JSON.stringify(items),
      JSON.stringify(newItems),
    ]).then((r) => r.rows[0]!.r);

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const o = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-pv-${runId}@fixtures.test`]);
      const op = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`operator-pv-${runId}@fixtures.test`]);
      ownerId = o.rows[0]!.id;
      operatorId = op.rows[0]!.id;
      tenantId = (
        await c.query<{ id: string }>(
          "insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja pós-venda', $1, $2, 'active', now()) returning id",
          [`posvenda-${runId}`, ownerId],
        )
      ).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [tenantId, ownerId, fx.roleIds.OWNER, operatorId, fx.roleIds.OPERATOR]);
      await giveUnlimitedPlan(c, [tenantId]);

      shirt = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Camiseta', 'camiseta', 100, 'active') returning id", [tenantId])).rows[0]!.id;
      const opt = (await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Tamanho', 0) returning id", [tenantId, shirt])).rows[0]!.id;
      const [m, g] = await Promise.all(
        ["M", "G"].map(async (value, i) => (await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenantId, opt, value, i])).rows[0]!.id),
      );
      sizeM = (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 100, $4::uuid[], true) returning id", [tenantId, shirt, `CAM-M-${runId}`, [m]])).rows[0]!.id;
      sizeG = (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 120, $4::uuid[], true) returning id", [tenantId, shirt, `CAM-G-${runId}`, [g]])).rows[0]!.id;
      book = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Livro', 'livro', 50, 'active') returning id", [tenantId])).rows[0]!.id;
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 5), ($1, $2, $4, 5), ($1, $5, null, 10)", [tenantId, shirt, sizeM, sizeG, book]);
    });
    session = (await operator<{ id: string }>("select public.pos_open_cash_session($1, 200) as id", [tenantId])).rows[0]!.id;
    depotB = (await owner<{ id: string }>("select public.inventory_save_location($1, null, 'Loja centro', true) as id", [tenantId])).rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("troca M por G com diferença paga em dinheiro; a M apta volta no depósito escolhido", async () => {
    const sale = await sell([{ product_id: shirt, variant_id: sizeM, quantity: 1 }], "cash", 100);
    expect(await available(shirt, sizeM)).toBe(4);
    expect(await expectedCash()).toBe(300);

    const found = await saleItems(sale.saleNumber.slice(-6));
    expect(found.items).toEqual([expect.objectContaining({ variant_id: sizeM, returnable: 1 })]);

    const opened = await openCase(operator, key("troca"), found.sale_id, "exchange", [{ sale_item_id: found.items[0]!.sale_item_id, quantity: 1 }], [
      { product_id: shirt, variant_id: sizeG, quantity: 1 },
    ]);
    expect(opened).toMatchObject({ protocol: expect.stringMatching(/^AT-\d{6}$/), status: "open", settlement_status: "pending", status_code: "applied" });
    expect(Number(opened.difference)).toBe(20);
    expect(await available(shirt, sizeG)).toBe(4); // o cliente leva a G na hora
    // Reenvio da abertura não duplica a baixa.
    expect((await openCase(operator, key("troca"), found.sale_id, "exchange", [{ sale_item_id: found.items[0]!.sale_item_id, quantity: 1 }], [{ product_id: shirt, variant_id: sizeG, quantity: 1 }])).status_code).toBe("duplicate");
    expect(await available(shirt, sizeG)).toBe(4);

    // Diferença a pagar não vira vale.
    await expectCode(operator("select public.after_sales_settle($1, $2, $3, 'store_credit')", [tenantId, opened.case_id, key("troca-vale")]), "22023");
    const paid = await operator<{ r: CaseResult & { amount: string } }>("select public.after_sales_settle($1, $2, $3, 'cash') as r", [tenantId, opened.case_id, key("troca-pg")]);
    expect(Number(paid.rows[0]!.r.amount)).toBe(20);
    expect(await expectedCash()).toBe(320);

    // Financeiro separado do físico: a M ainda não chegou, então não volta.
    expect(await available(shirt, sizeM)).toBe(4);
    await expectCode(operator("select public.after_sales_inspect($1, $2, $3, null, $4::jsonb)", [tenantId, opened.case_id, key("troca-insp0"), JSON.stringify([{ case_item_id: await caseItem(opened.case_id), apt: 1 }])]), "P0001");
    const item = await caseItem(opened.case_id);
    await operator("select public.after_sales_receive($1, $2, $3, $4::jsonb)", [tenantId, opened.case_id, key("troca-rec"), JSON.stringify([{ case_item_id: item, quantity: 1 }])]);
    const insp = await operator<{ r: CaseResult & { restocked: number } }>("select public.after_sales_inspect($1, $2, $3, $4, $5::jsonb) as r", [
      tenantId,
      opened.case_id,
      key("troca-insp"),
      depotB,
      JSON.stringify([{ case_item_id: item, apt: 1, damaged: 0 }]),
    ]);
    expect(insp.rows[0]!.r).toMatchObject({ status: "resolved", restocked: 1 });
    expect(await available(shirt, sizeM)).toBe(5);
    expect(await atLocation(shirt, sizeM, depotB)).toBe(1); // no local certo
    // Repetir a inspeção não recompõe de novo.
    expect(
      (await operator<{ r: CaseResult }>("select public.after_sales_inspect($1, $2, $3, $4, $5::jsonb) as r", [tenantId, opened.case_id, key("troca-insp"), depotB, JSON.stringify([{ case_item_id: item, apt: 1 }])])).rows[0]!.r
        .status_code,
    ).toBe("duplicate");
    expect(await available(shirt, sizeM)).toBe(5);
  });

  async function caseItem(caseId: string, index = 0) {
    const { rows } = await withSuperuser((c) => c.query<{ id: string }>("select id from public.after_sales_case_items where case_id = $1 order by label", [caseId]));
    return rows[index]!.id;
  }

  it("devolução parcial de outra venda: reembolso único, peça avariada não volta ao estoque", async () => {
    const sale = await sell(
      [
        { product_id: book, quantity: 2 },
        { product_id: shirt, variant_id: sizeM, quantity: 1 },
      ],
      "pix",
      200,
    );
    const found = await saleItems(sale.saleNumber);
    const bookLine = found.items.find((i) => i.product_id === book)!;
    const shirtLine = found.items.find((i) => i.variant_id === sizeM)!;
    const bookBefore = await available(book, null);
    const mBefore = await available(shirt, sizeM);

    const opened = await openCase(operator, key("dev"), found.sale_id, "return", [
      { sale_item_id: bookLine.sale_item_id, quantity: 1 },
      { sale_item_id: shirtLine.sale_item_id, quantity: 1 },
    ]);
    expect(Number(opened.difference)).toBe(-150);
    // Não dá para devolver mais do que sobrou na venda.
    await expectCode(openCase(operator, key("dev-mais"), found.sale_id, "return", [{ sale_item_id: bookLine.sale_item_id, quantity: 2 }]), "P0001");

    // Operador não devolve dinheiro; gerente/dono sim. Reembolso repetido não duplica.
    await expectCode(operator("select public.after_sales_settle($1, $2, $3, 'pix')", [tenantId, opened.case_id, key("dev-op")]), "42501");
    const [a, b] = await Promise.allSettled([
      owner<{ r: CaseResult }>("select public.after_sales_settle($1, $2, $3, 'pix') as r", [tenantId, opened.case_id, key("dev-pix-1")]),
      owner<{ r: CaseResult }>("select public.after_sales_settle($1, $2, $3, 'pix') as r", [tenantId, opened.case_id, key("dev-pix-2")]),
    ]);
    const outcomes = [a, b].map((r) => (r.status === "fulfilled" ? "ok" : (r.reason as { code?: string }).code));
    expect(outcomes.sort()).toEqual(["P0001", "ok"]);
    const winner = a.status === "fulfilled" ? "dev-pix-1" : "dev-pix-2";
    expect((await owner<{ r: CaseResult }>("select public.after_sales_settle($1, $2, $3, 'pix') as r", [tenantId, opened.case_id, key(winner)])).rows[0]!.r.status_code).toBe("duplicate");
    const { rows: settlements } = await withSuperuser((c) => c.query<{ n: string }>("select count(*) as n from public.after_sales_settlements where case_id = $1", [opened.case_id]));
    expect(Number(settlements[0]!.n)).toBe(1);

    // Recebe as duas; o livro está apto, a camiseta avariada.
    const items = { book: await caseItem(opened.case_id, 1), shirt: await caseItem(opened.case_id, 0) };
    await operator("select public.after_sales_receive($1, $2, $3, $4::jsonb)", [
      tenantId,
      opened.case_id,
      key("dev-rec"),
      JSON.stringify([
        { case_item_id: items.book, quantity: 1 },
        { case_item_id: items.shirt, quantity: 1 },
      ]),
    ]);
    await expectCode(
      operator("select public.after_sales_inspect($1, $2, $3, null, $4::jsonb)", [tenantId, opened.case_id, key("dev-semnota"), JSON.stringify([{ case_item_id: items.shirt, damaged: 1 }])]),
      "22023",
    );
    const insp = await operator<{ r: CaseResult & { restocked: number; damaged: number } }>("select public.after_sales_inspect($1, $2, $3, null, $4::jsonb) as r", [
      tenantId,
      opened.case_id,
      key("dev-insp"),
      JSON.stringify([
        { case_item_id: items.book, apt: 1 },
        { case_item_id: items.shirt, damaged: 1, note: "Costura rasgada" },
      ]),
    ]);
    expect(insp.rows[0]!.r).toMatchObject({ status: "resolved", restocked: 1, damaged: 1 });
    expect(await available(book, null)).toBe(bookBefore + 1);
    expect(await available(shirt, sizeM)).toBe(mBefore); // avariada não volta à venda

    // Histórico do balcão: abertura, reembolso, recebimento e inspeção com operador e caixa.
    const { rows: events } = await withSuperuser((c) =>
      c.query<{ kind: string; actor_id: string; cash_session_id: string }>("select kind, actor_id, cash_session_id from public.after_sales_events where case_id = $1 order by created_at", [opened.case_id]),
    );
    expect(events.map((e) => e.kind)).toEqual(["opened", "settled", "received", "inspected"]);
    expect(events.map((e) => e.actor_id)).toEqual([operatorId, ownerId, operatorId, operatorId]);
    expect(new Set(events.map((e) => e.cash_session_id))).toEqual(new Set([session]));
  });

  it("vale para o restante da venda e reembolso em dinheiro sai da gaveta", async () => {
    // Livro restante da venda anterior vira vale.
    const { rows } = await withSuperuser((c) =>
      c.query<{ sale_number: string }>("select s.sale_number from public.pos_sales s where s.tenant_id = $1 order by created_at desc limit 1", [tenantId]),
    );
    const found = await saleItems(rows[0]!.sale_number);
    const bookLine = found.items.find((i) => i.product_id === book)!;
    expect(bookLine.returnable).toBe(1);
    const credit = await openCase(operator, key("vale"), found.sale_id, "return", [{ sale_item_id: bookLine.sale_item_id, quantity: 1 }]);
    const settled = await operator<{ r: CaseResult }>("select public.after_sales_settle($1, $2, $3, 'store_credit') as r", [tenantId, credit.case_id, key("vale-pg")]);
    expect(settled.rows[0]!.r.store_credit_code).toMatch(/^[0-9A-F]{8}$/);
    const { rows: credits } = await withSuperuser((c) => c.query<{ amount: string; balance: string }>("select amount, balance from public.store_credits where case_id = $1", [credit.case_id]));
    expect(credits.map((r) => [Number(r.amount), Number(r.balance)])).toEqual([[50, 50]]);

    // Venda em dinheiro devolvida em dinheiro: gaveta volta ao que era.
    const before = await expectedCash();
    const sale = await sell([{ product_id: book, quantity: 1 }], "cash", 50);
    expect(await expectedCash()).toBe(before + 50);
    const cashFound = await saleItems(sale.saleNumber);
    const ret = await openCase(owner, key("din"), cashFound.sale_id, "return", [{ sale_item_id: cashFound.items[0]!.sale_item_id, quantity: 1 }]);
    await owner("select public.after_sales_settle($1, $2, $3, 'cash')", [tenantId, ret.case_id, key("din-pg")]);
    expect(await expectedCash()).toBe(before);
  });

  it("isolamento e permissões", async () => {
    await expectCode(as(fx.userBOwner, "select public.after_sales_find_sale($1, 'PDV')", [tenantId]), "42501");
    expect((await as(fx.userBOwner, "select * from public.after_sales_cases where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    expect((await as(fx.userBOwner, "select * from public.store_credits where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select public.after_sales_find_sale($1, 'PDV')", [tenantId])), "42501");
    expect((await operator("select id from public.after_sales_cases where tenant_id = $1", [tenantId])).rows.length).toBeGreaterThanOrEqual(4);
  });
});
