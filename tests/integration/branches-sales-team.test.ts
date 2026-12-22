/**
 * Clientes, equipe comercial, múltiplos caixas e filiais (JON-194).
 *
 * Aceite: orçamento convertido duas vezes gera uma venda; dois caixas com
 * fechamentos independentes; retirada em outra filial; comissão ajustada
 * na devolução; acesso mínimo validado. Dados sintéticos: livro sem
 * variação e garrafa por capacidade.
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

type Register = { register_id: string; register_name: string; branch_id: string; branch_name: string; session_id: string | null };
type SaleResult = { saleId: string; saleNumber: string; replayed?: boolean; pickupCode?: string | null; pickupStatus?: string; status?: string };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Filiais, caixas, orçamentos e comissão", { timeout: 90_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let otherTenantId: string;
  let ownerId: string;
  let managerId: string;
  let sellerA: string;
  let sellerB: string;
  let supportId: string;
  let otherOwnerId: string;
  let book: string;
  let bottle: string;
  let bottle500: string;
  let bottle1l: string;
  let mainBranch: string;
  let centro: string;
  let centroLocation: string;
  let mainLocation: string;
  let caixa1: string;
  let caixa2: string;
  let caixaCentro: string;
  let sessionA: string;
  let sessionB: string;
  let customerId: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const one = async <T,>(userId: string, sql: string, params: unknown[] = []) => (await as<{ r: T }>(userId, sql, params)).rows[0]!.r;
  const key = (label: string) => `${label}-${runId}`;

  async function available(productId: string, variantId: string | null = null) {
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
  async function reserved(productId: string, variantId: string | null = null) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ q: number }>(
        "select coalesce(sum(r.quantity), 0)::int as q from public.stock_reservations r join public.product_inventory i on i.id = r.inventory_id where i.product_id = $1 and i.variant_id is not distinct from $2 and r.status = 'active'",
        [productId, variantId],
      ),
    );
    return rows[0]!.q;
  }
  async function physical(productId: string, variantId: string | null = null) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ q: number }>(
        "select coalesce(sum(b.quantity), 0)::int as q from public.stock_location_balances b join public.product_inventory i on i.id = b.inventory_id where i.product_id = $1 and i.variant_id is not distinct from $2",
        [productId, variantId],
      ),
    );
    return rows[0]!.q;
  }
  async function expectedCash(session: string) {
    const { rows } = await withSuperuser((c) => c.query<{ v: string }>("select (private.pos_session_totals($1)->>'expectedCash') as v", [session]));
    return Number(rows[0]!.v);
  }
  const sell = (user: string, session: string, items: unknown[], method: "cash" | "pix", total: number, extra: { customer?: string | null; seller?: string | null; pickup?: string | null } = {}) =>
    one<SaleResult>(user, "select public.pos_finalize_sale_ext($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10) as r", [
      tenantId,
      session,
      randomUUID(),
      JSON.stringify(items),
      method,
      method === "cash" ? total : null,
      total,
      extra.customer ?? null,
      extra.seller ?? null,
      extra.pickup ?? null,
    ]);
  const registers = (user: string) => one<Register[]>(user, "select public.pos_my_registers($1) as r", [tenantId]);

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const user = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-st-${runId}@fixtures.test`])).rows[0]!.id;
      ownerId = await user("owner");
      managerId = await user("manager");
      sellerA = await user("seller-a");
      sellerB = await user("seller-b");
      supportId = await user("support");
      otherOwnerId = await user("other-owner");
      await c.query("insert into public.profiles (id, email, full_name) values ($1, $2, 'Ana Vendedora'), ($3, $4, 'Bruno Vendedor') on conflict (id) do update set full_name = excluded.full_name", [
        sellerA,
        `seller-a-st-${runId}@fixtures.test`,
        sellerB,
        `seller-b-st-${runId}@fixtures.test`,
      ]);
      const tenant = async (slug: string, createdBy: string) =>
        (
          await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ($1, $1, $2, 'active', now()) returning id", [
            `${slug}-${runId}`,
            createdBy,
          ])
        ).rows[0]!.id;
      tenantId = await tenant("filiais", ownerId);
      otherTenantId = await tenant("outra", otherOwnerId);
      await c.query(
        "insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5), ($1, $6, $7), ($1, $8, $7), ($1, $9, $10), ($11, $12, $3)",
        [tenantId, ownerId, fx.roleIds.OWNER, managerId, fx.roleIds.MANAGER, sellerA, fx.roleIds.OPERATOR, sellerB, supportId, fx.roleIds.SUPPORT, otherTenantId, otherOwnerId],
      );
      await giveUnlimitedPlan(c, [tenantId, otherTenantId]);

      book = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Livro de contos', 'livro', 50, 'active') returning id", [tenantId])).rows[0]!.id;
      bottle = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Garrafa térmica', 'garrafa', 80, 'active') returning id", [tenantId])).rows[0]!.id;
      const opt = (await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Capacidade', 0) returning id", [tenantId, bottle])).rows[0]!.id;
      const [v500, v1l] = await Promise.all(
        ["500 ml", "1 L"].map(async (value, i) => (await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenantId, opt, value, i])).rows[0]!.id),
      );
      bottle500 = (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 80, $4::uuid[], true) returning id", [tenantId, bottle, `GAR-500-${runId}`, [v500]])).rows[0]!.id;
      bottle1l = (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 120, $4::uuid[], true) returning id", [tenantId, bottle, `GAR-1L-${runId}`, [v1l]])).rows[0]!.id;
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 20), ($1, $3, $4, 10), ($1, $3, $5, 10)", [tenantId, book, bottle, bottle500, bottle1l]);
    });

    // Filial principal e Caixa 1 nascem no primeiro uso; o dono cria o Caixa 2 e a filial Centro.
    const first = await registers(sellerA);
    expect(first).toEqual([expect.objectContaining({ branch_name: "Loja principal", register_name: "Caixa 1", session_id: null })]);
    mainBranch = first[0]!.branch_id;
    caixa1 = first[0]!.register_id;
    caixa2 = await one<string>(ownerId, "select public.pos_register_save($1, null, $2, 'Caixa 2', true) as r", [tenantId, mainBranch]);
    centro = await one<string>(ownerId, "select public.branch_save($1, null, 'Centro', true) as r", [tenantId]);
    const rows = await withSuperuser((c) =>
      c.query<{ id: string; location_id: string; is_default: boolean }>("select id, location_id, is_default from public.store_branches where tenant_id = $1", [tenantId]),
    );
    centroLocation = rows.rows.find((b) => b.id === centro)!.location_id;
    mainLocation = rows.rows.find((b) => b.is_default)!.location_id;
    caixaCentro = (await registers(ownerId)).find((r) => r.branch_id === centro)!.register_id;

    await one(ownerId, "select public.commission_save_rule($1, null, 500) as r", [tenantId]);
    await one(ownerId, "select public.commission_save_rule($1, $2, 1000) as r", [tenantId, sellerA]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it("dois caixas da mesma filial abrem, vendem e fecham de forma independente", async () => {
    sessionA = await one<string>(sellerA, "select public.pos_open_register_session($1, $2, 100) as r", [tenantId, caixa1]);
    sessionB = await one<string>(sellerB, "select public.pos_open_register_session($1, $2, 50) as r", [tenantId, caixa2]);
    // O mesmo caixa não abre duas vezes; a função antiga continua dizendo que o principal está aberto.
    await expectCode(as(sellerB, "select public.pos_open_register_session($1, $2, 10)", [tenantId, caixa1]), "P0001");
    await expectCode(as(sellerB, "select public.pos_open_cash_session($1, 10)", [tenantId]), "P0001");

    await sell(sellerA, sessionA, [{ product_id: book, quantity: 1 }], "cash", 50);
    await sell(sellerB, sessionB, [{ product_id: book, quantity: 2 }], "cash", 100);
    expect([await expectedCash(sessionA), await expectedCash(sessionB)]).toEqual([150, 150]);
    // Venda no balcão principal sai do depósito principal.
    expect(await atLocation(book, null, mainLocation)).toBe(17);

    const closedA = await one<{ status: string; expectedCash: string; cashDifference: string }>(sellerA, "select public.pos_close_cash_session($1, $2, 150) as r", [tenantId, sessionA]);
    expect(closedA).toMatchObject({ status: "closed" });
    expect(Number(closedA.expectedCash)).toBe(150);
    // O Caixa 2 segue aberto e vendendo depois do fechamento do Caixa 1.
    await sell(sellerB, sessionB, [{ product_id: book, quantity: 1 }], "cash", 50);
    expect(await expectedCash(sessionB)).toBe(200);
    const closedB = await one<{ expectedCash: string; cashDifference: string }>(sellerB, "select public.pos_close_cash_session($1, $2, 195) as r", [tenantId, sessionB]);
    expect([Number(closedB.expectedCash), Number(closedB.cashDifference)]).toEqual([200, -5]);
    // Venda pela sessão fechada é recusada.
    await expectCode(sell(sellerA, sessionA, [{ product_id: book, quantity: 1 }], "cash", 50), "P0001");

    sessionA = await one<string>(sellerA, "select public.pos_open_register_session($1, $2, 0) as r", [tenantId, caixa1]);
    const sessions = await withSuperuser((c) =>
      c.query<{ register_id: string; status: string }>("select register_id, status from public.pos_cash_sessions where tenant_id = $1 order by opened_at", [tenantId]),
    );
    expect(sessions.rows.map((s) => [s.register_id, s.status])).toEqual([
      [caixa1, "closed"],
      [caixa2, "closed"],
      [caixa1, "open"],
    ]);
  });

  it("cliente: o balcão cadastra, só quem gerencia edita; histórico reúne vendas e orçamentos", async () => {
    customerId = await one<string>(sellerA, "select public.customer_save($1, null, 'Carla Cliente', 'Carla@Exemplo.com ', '+5511988887777', '123.456.789-09', null) as r", [tenantId]);
    await expectCode(as(sellerA, "select public.customer_save($1, $2, 'Carla C.', null, null, null, null)", [tenantId, customerId]), "42501");
    await one(managerId, "select public.customer_save($1, $2, 'Carla Cliente', 'carla@exemplo.com', '+5511988887777', '12345678909', 'Prefere retirar no Centro') as r", [tenantId, customerId]);
    await expectCode(as(sellerB, "select public.customer_save($1, null, 'Outra Carla', 'carla@exemplo.com', null, null, null)", [tenantId]), "P0001");
    await expectCode(as(sellerA, "select public.customer_save($1, null, 'Sem doc', null, null, '123', null)", [tenantId]), "22023");
    await expectCode(as(supportId, "select public.customer_save($1, null, 'Suporte', null, null, null, null)", [tenantId]), "42501");

    await sell(sellerA, sessionA, [{ product_id: book, quantity: 1 }], "pix", 50, { customer: customerId });
    const history = await one<{ customer: { email: string; document: string }; events: Array<{ kind: string; branch: string }>; totals: { pos_sales: number } }>(
      sellerA,
      "select public.customer_history($1, $2) as r",
      [tenantId, customerId],
    );
    expect(history.customer).toMatchObject({ email: "carla@exemplo.com", document: "12345678909" });
    expect(history.events).toEqual([expect.objectContaining({ kind: "pos_sale", branch: "Loja principal" })]);
    expect(history.totals.pos_sales).toBe(1);

    // Outra loja não enxerga o cliente; suporte também não.
    await expectCode(as(otherOwnerId, "select public.customer_history($1, $2)", [tenantId, customerId]), "42501");
    await expectCode(as(otherOwnerId, "select public.customer_history($1, $2)", [otherTenantId, customerId]), "P0002");
    await expectCode(as(supportId, "select public.customer_history($1, $2)", [tenantId, customerId]), "42501");
    const visible = await as<{ n: number }>(otherOwnerId, "select count(*)::int as n from public.customers where id = $1", [customerId]);
    expect(visible.rows[0]!.n).toBe(0);
    // Cliente de outra loja não entra numa venda desta.
    const foreign = await one<string>(otherOwnerId, "select public.customer_save($1, null, 'Cliente alheio', null, null, null, null) as r", [otherTenantId]);
    await expectCode(sell(sellerA, sessionA, [{ product_id: book, quantity: 1 }], "pix", 50, { customer: foreign }), "P0002");
  });

  it("orçamento convertido duas vezes (inclusive ao mesmo tempo) gera uma venda só", async () => {
    const before = await available(bottle, bottle1l);
    const quote = await one<{ quote_id: string; code: string; total: string; status: string }>(
      sellerA,
      "select public.quote_save($1, $2, $3, $4, $5, $6::jsonb, 7, 'Entrega combinada') as r",
      [tenantId, key("orc1"), mainBranch, customerId, sellerA, JSON.stringify([{ product_id: bottle, variant_id: bottle1l, quantity: 1 }, { product_id: book, quantity: 2 }, { product_id: bottle, variant_id: bottle1l, quantity: 1 }])],
    );
    expect(quote).toMatchObject({ status: "applied", code: expect.stringMatching(/^ORC-\d{6}$/) });
    expect(Number(quote.total)).toBe(340);
    // Mesma chave: o mesmo orçamento.
    expect((await one<{ quote_id: string; status: string }>(sellerA, "select public.quote_save($1, $2, $3, null, null, $4::jsonb, 7, null) as r", [tenantId, key("orc1"), mainBranch, JSON.stringify([{ product_id: book, quantity: 1 }])]))).toMatchObject({ quote_id: quote.quote_id, status: "duplicate" });
    // Orçamento não mexe no estoque.
    expect(await available(bottle, bottle1l)).toBe(before);

    const convert = (user: string) => one<SaleResult>(user, "select public.quote_convert($1, $2, $3, 'cash', 340, null) as r", [tenantId, quote.quote_id, sessionA]);
    const results = await Promise.allSettled([convert(sellerA), convert(sellerB), convert(sellerA)]);
    const ok = results.filter((r): r is PromiseFulfilledResult<SaleResult> => r.status === "fulfilled").map((r) => r.value);
    expect(ok).toHaveLength(3);
    expect(new Set(ok.map((r) => r.saleId)).size).toBe(1);
    expect(ok.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(await convert(sellerA)).toMatchObject({ status: "duplicate", saleId: ok[0]!.saleId });

    const { rows } = await withSuperuser((c) =>
      c.query<{ n: number; total: string; customer_id: string; salesperson_name: string; branch_id: string }>(
        "select count(*) over ()::int as n, total, customer_id, salesperson_name, branch_id from public.pos_sales where tenant_id = $1 and idempotency_key = $2",
        [tenantId, quote.quote_id],
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ n: 1, customer_id: customerId, salesperson_name: "Ana Vendedora", branch_id: mainBranch });
    expect(Number(rows[0]!.total)).toBe(340);
    expect(await available(bottle, bottle1l)).toBe(before - 2);
    const commission = await withSuperuser((c) => c.query<{ amount_cents: string; rate_bps: number }>("select amount_cents, rate_bps from public.sales_commissions where pos_sale_id = $1", [ok[0]!.saleId]));
    expect(commission.rows.map((r) => [Number(r.amount_cents), r.rate_bps])).toEqual([[3400, 1000]]);

    // Cancelado não converte; preço mudou, o orçamento precisa ser refeito.
    await expectCode(as(sellerA, "select public.quote_cancel($1, $2)", [tenantId, quote.quote_id]), "P0001");
    const q2 = await one<{ quote_id: string }>(sellerB, "select public.quote_save($1, $2, $3, null, null, $4::jsonb, 3, null) as r", [tenantId, key("orc2"), mainBranch, JSON.stringify([{ product_id: book, quantity: 1 }])]);
    await withSuperuser((c) => c.query("update public.products set price = 55 where id = $1", [book]));
    await expectCode(as(sellerB, "select public.quote_convert($1, $2, $3, 'pix', null, null)", [tenantId, q2.quote_id, sessionA]), "P0001");
    await withSuperuser((c) => c.query("update public.products set price = 50 where id = $1", [book]));
    await one(sellerB, "select public.quote_cancel($1, $2) as r", [tenantId, q2.quote_id]);
    await expectCode(as(sellerB, "select public.quote_convert($1, $2, $3, 'pix', null, null)", [tenantId, q2.quote_id, sessionA]), "P0001");
  });

  it("venda na principal com retirada no Centro: reserva, transferência e entrega com código", async () => {
    expect(await atLocation(bottle, bottle500, centroLocation)).toBe(0);
    const sale = await sell(sellerA, sessionA, [{ product_id: bottle, variant_id: bottle500, quantity: 3 }], "pix", 240, { customer: customerId, seller: sellerA, pickup: centro });
    expect(sale).toMatchObject({ pickupStatus: "awaiting_transfer", pickupCode: expect.stringMatching(/^\d{6}$/) });
    // Disponível cai, físico fica e vira reserva.
    expect([await available(bottle, bottle500), await physical(bottle, bottle500), await reserved(bottle, bottle500)]).toEqual([7, 10, 3]);

    const pickup = (await withSuperuser((c) => c.query<{ id: string; code: string; status: string }>("select id, code, status from public.branch_pickups where pos_sale_id = $1", [sale.saleId]))).rows[0]!;
    expect(pickup.code).toMatch(/^RET-\d{6}$/);
    await expectCode(as(sellerB, "select public.branch_pickup_confirm($1, $2, $3, 'Carla')", [tenantId, pickup.id, sale.pickupCode]), "P0001");

    // Duas transferências ao mesmo tempo movem uma vez.
    const moves = await Promise.allSettled([
      one<{ status: string }>(sellerA, "select public.branch_pickup_transfer($1, $2, $3) as r", [tenantId, pickup.id, key("ret-a")]),
      one<{ status: string }>(sellerB, "select public.branch_pickup_transfer($1, $2, $3) as r", [tenantId, pickup.id, key("ret-b")]),
    ]);
    expect(moves.every((m) => m.status === "fulfilled")).toBe(true);
    expect(moves.map((m) => (m as PromiseFulfilledResult<{ status: string }>).value.status).sort()).toEqual(["applied", "duplicate"]);
    expect([await atLocation(bottle, bottle500, mainLocation), await atLocation(bottle, bottle500, centroLocation)]).toEqual([7, 3]);
    expect([await available(bottle, bottle500), await reserved(bottle, bottle500)]).toEqual([7, 3]);

    await expectCode(as(sellerB, "select public.branch_pickup_confirm($1, $2, '000000', 'Carla')", [tenantId, pickup.id]), "P0001");
    expect(await one<{ status: string }>(sellerB, "select public.branch_pickup_confirm($1, $2, $3, 'Carla Cliente') as r", [tenantId, pickup.id, sale.pickupCode])).toMatchObject({ status: "applied" });
    expect(await one<{ status: string }>(sellerB, "select public.branch_pickup_confirm($1, $2, $3, 'Carla Cliente') as r", [tenantId, pickup.id, sale.pickupCode])).toMatchObject({ status: "duplicate" });
    // Físico = disponível + reservado de novo, com a peça saída do Centro.
    expect([await available(bottle, bottle500), await physical(bottle, bottle500), await reserved(bottle, bottle500), await atLocation(bottle, bottle500, centroLocation)]).toEqual([7, 7, 0, 0]);

    // Com saldo já no destino, a retirada nasce pronta.
    await one(ownerId, "select public.inventory_transfer($1, $2, $3, null, $4, $5, 2, 'Abastecer Centro') as r", [tenantId, key("abastece"), book, mainLocation, centroLocation]);
    const ready = await sell(sellerA, sessionA, [{ product_id: book, quantity: 2 }], "pix", 100, { pickup: centro });
    expect(ready.pickupStatus).toBe("ready");
  });

  it("comissão: nasce com a venda atribuída e é ajustada na devolução", async () => {
    const sale = await sell(sellerB, sessionA, [{ product_id: book, quantity: 2 }, { product_id: bottle, variant_id: bottle500, quantity: 1 }], "pix", 180, { seller: sellerB });
    // Bruno usa a taxa padrão (5%): 180 → 9,00.
    const found = await one<{ sale_id: string; items: Array<{ sale_item_id: string; product_id: string }> }>(sellerB, "select public.after_sales_find_sale($1, $2) as r", [tenantId, sale.saleNumber.slice(-6)]);
    const bookItem = found.items.find((i) => i.product_id === book)!;
    const opened = await one<{ case_id: string; difference: string }>(sellerB, "select public.after_sales_open_case($1, $2, $3, 'return', 'Presente repetido', 'Carla', $4::jsonb, '[]'::jsonb) as r", [
      tenantId,
      key("dev"),
      found.sale_id,
      JSON.stringify([{ sale_item_id: bookItem.sale_item_id, quantity: 2 }]),
    ]);
    expect(Number(opened.difference)).toBe(-100);
    // Atendimento com vários caixas abertos usa o caixa de quem atende.
    const caseRow = await withSuperuser((c) => c.query<{ cash_session_id: string | null }>("select cash_session_id from public.after_sales_cases where id = $1", [opened.case_id]));
    expect(caseRow.rows[0]!.cash_session_id).toBe(sessionA);

    await one(ownerId, "select public.after_sales_settle($1, $2, $3, 'pix') as r", [tenantId, opened.case_id, key("dev-pix")]);
    const caseItem = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.after_sales_case_items where case_id = $1", [opened.case_id]))).rows[0]!.id;
    await as(sellerB, "select public.after_sales_receive($1, $2, $3, $4::jsonb)", [tenantId, opened.case_id, key("dev-rec"), JSON.stringify([{ case_item_id: caseItem, quantity: 2 }])]);
    await as(sellerB, "select public.after_sales_inspect($1, $2, $3, null, $4::jsonb)", [tenantId, opened.case_id, key("dev-insp"), JSON.stringify([{ case_item_id: caseItem, apt: 2, damaged: 0 }])]);

    const entries = await withSuperuser((c) =>
      c.query<{ kind: string; amount_cents: string; base_cents: string }>("select kind, amount_cents, base_cents from public.sales_commissions where pos_sale_id = $1 order by created_at, kind desc", [sale.saleId]),
    );
    expect(entries.rows.map((e) => [e.kind, Number(e.base_cents), Number(e.amount_cents)])).toEqual([
      ["sale", 18000, 900],
      ["adjustment", -10000, -500],
    ]);
    // Reaplicar o gatilho não duplica o ajuste.
    await withSuperuser((c) => c.query("update public.after_sales_cases set status = status where id = $1", [opened.case_id]));
    const again = await withSuperuser((c) => c.query<{ n: number }>("select count(*)::int as n from public.sales_commissions where pos_sale_id = $1", [sale.saleId]));
    expect(again.rows[0]!.n).toBe(2);

    const today = new Date().toISOString().slice(0, 10);
    type Statement = { scope: string; by_salesperson: Array<{ salesperson_id: string; amount_cents: number; adjustments_cents: number; sales: number }> };
    const all = await one<Statement>(managerId, "select public.commission_statement($1, $2::date - 1, $2::date + 1, null) as r", [tenantId, today]);
    expect(all.scope).toBe("all");
    expect(all.by_salesperson.find((s) => s.salesperson_id === sellerB)).toMatchObject({ sales: 1, amount_cents: 400, adjustments_cents: -500 });
    expect(all.by_salesperson.find((s) => s.salesperson_id === sellerA)).toMatchObject({ amount_cents: 3400 + 2400 });
    // O vendedor vê só o próprio extrato, mesmo pedindo o de outro.
    const own = await one<Statement>(sellerB, "select public.commission_statement($1, $2::date - 1, $2::date + 1, $3) as r", [tenantId, today, sellerA]);
    expect(own.scope).toBe("own");
    expect(own.by_salesperson.map((s) => s.salesperson_id)).toEqual([sellerB]);
    const ownRows = await as<{ n: number }>(sellerB, "select count(*)::int as n from public.sales_commissions where salesperson_id <> $1", [sellerB]);
    expect(ownRows.rows[0]!.n).toBe(0);
  });

  it("acesso por filial e permissões mínimas do painel", async () => {
    // Bruno passa a atuar só no Centro.
    await one(ownerId, "select public.branch_set_member_access($1, $2, $3::uuid[]) as r", [tenantId, sellerB, [centro]]);
    expect((await registers(sellerB)).map((r) => r.register_id)).toEqual([caixaCentro]);
    await expectCode(as(sellerB, "select public.pos_open_register_session($1, $2, 0)", [tenantId, caixa2]), "42501");
    await expectCode(as(sellerB, "select public.quote_save($1, $2, $3, null, null, $4::jsonb, 3, null)", [tenantId, key("orc-proibido"), mainBranch, JSON.stringify([{ product_id: book, quantity: 1 }])]), "42501");
    const centroSession = await one<string>(sellerB, "select public.pos_open_register_session($1, $2, 0) as r", [tenantId, caixaCentro]);
    // Vender pelo caixa da principal (aberto pela Ana) também é recusado.
    await expectCode(sell(sellerB, sessionA, [{ product_id: book, quantity: 1 }], "pix", 50), "42501");
    // A venda no Centro sai do depósito do Centro.
    const centroBefore = await atLocation(book, null, centroLocation);
    await sell(sellerB, centroSession, [{ product_id: book, quantity: 1 }], "pix", 50);
    expect(await atLocation(book, null, centroLocation)).toBe(centroBefore - 1);
    // Lista vazia devolve o acesso a todas as filiais.
    await one(ownerId, "select public.branch_set_member_access($1, $2, '{}'::uuid[]) as r", [tenantId, sellerB]);
    expect((await registers(sellerB)).length).toBe(3);

    // Operador não gerencia filiais, comissões, nem vê a visão por filial.
    await expectCode(as(sellerA, "select public.branch_save($1, null, 'Shopping', true)", [tenantId]), "42501");
    await expectCode(as(sellerA, "select public.pos_register_save($1, null, $2, 'Caixa 9', true)", [tenantId, mainBranch]), "42501");
    await expectCode(as(sellerA, "select public.commission_save_rule($1, null, 300)", [tenantId]), "42501");
    await expectCode(as(sellerA, "select public.branch_overview($1, current_date, current_date)", [tenantId]), "42501");
    await expectCode(as(managerId, "select public.branch_set_member_access($1, $2, '{}'::uuid[])", [tenantId, sellerA]), "42501");
    // Suporte não opera balcão nem orçamentos.
    await expectCode(as(supportId, "select public.pos_my_registers($1)", [tenantId]), "42501");
    await expectCode(as(supportId, "select public.quote_save($1, $2, $3, null, null, $4::jsonb, 3, null)", [tenantId, key("orc-sup"), mainBranch, JSON.stringify([{ product_id: book, quantity: 1 }])]), "42501");
    await expectCode(as(supportId, "select public.commission_statement($1, current_date, current_date, null)", [tenantId]), "42501");
    const supportQuotes = await as<{ n: number }>(supportId, "select count(*)::int as n from public.sales_quotes where tenant_id = $1", [tenantId]);
    expect(supportQuotes.rows[0]!.n).toBe(0);
    // Outra loja não usa caixa nem filial desta.
    await expectCode(as(otherOwnerId, "select public.pos_open_register_session($1, $2, 0)", [otherTenantId, caixa2]), "P0002");
    await expectCode(as(otherOwnerId, "select public.pos_register_save($1, null, $2, 'Invasor', true)", [otherTenantId, mainBranch]), "P0002");
    const foreignBranches = await as<{ n: number }>(otherOwnerId, "select count(*)::int as n from public.store_branches where tenant_id = $1", [tenantId]);
    expect(foreignBranches.rows[0]!.n).toBe(0);

    // Gerente vê a visão por filial.
    const overview = await one<Array<{ name: string; sales: number; open_registers: number; registers: unknown[]; pickups_to_deliver: number }>>(
      managerId,
      "select public.branch_overview($1, current_date - 1, current_date + 1) as r",
      [tenantId],
    );
    expect(overview.map((b) => b.name)).toEqual(["Loja principal", "Centro"]);
    expect(overview[1]).toMatchObject({ open_registers: 1, pickups_to_deliver: 1 });
    expect(overview[0]!.registers).toHaveLength(2);
    expect(overview[0]!.sales).toBeGreaterThan(5);
  });
});
