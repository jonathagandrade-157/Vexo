/**
 * PDV de balcão — o que só o Postgres real prova (migration
 * 20261222150000_pdv_balcao.sql):
 * - abertura com R$ 100, venda de R$ 80 em dinheiro recebendo R$ 100
 *   (troco R$ 20) e venda de R$ 50 em Pix: esperado na gaveta R$ 180;
 * - repetir a finalização com a mesma chave devolve a mesma venda, uma
 *   única baixa (camiseta preta M 10 → 9) e a G intacta;
 * - duas vendas simultâneas pela última unidade: só uma consome;
 * - isolamento entre lojas (RLS e funções) e caixa fechado;
 * - operador vem de auth.uid() e permissão pos.operate é exigida;
 * - checkout online continua baixando o mesmo estoque, sem interferência.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

interface SaleResult {
  saleId: string;
  saleNumber: string;
  total: number;
  paymentMethod: string;
  receivedAmount: number;
  changeAmount: number;
  replayed: boolean;
}

interface SessionSummary {
  id: string;
  status: string;
  openingAmount: number;
  cashSalesTotal: number;
  expectedCash: number;
  pixTotal: number;
  cardTotal: number;
  saleCount: number;
  countedCash: number | null;
  cashDifference: number | null;
}

interface SaleItemInput {
  product_id: string;
  variant_id?: string | null;
  quantity: number;
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("PDV de balcão", { timeout: 30_000 }, () => {
  let fx: Fixtures;
  let operatorA: string;
  let supportA: string;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (client) => {
      await giveUnlimitedPlan(client, [fx.tenantA, fx.tenantB]);
      const operator = await client.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`pdv-operator-${runId}@fixtures.test`]);
      operatorA = operator.rows[0]!.id;
      const support = await client.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`pdv-support-${runId}@fixtures.test`]);
      supportA = support.rows[0]!.id;
      await client.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [
        fx.tenantA,
        operatorA,
        fx.roleIds.OPERATOR,
        supportA,
        fx.roleIds.SUPPORT,
      ]);
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  /** Fecha só os caixas das lojas deste arquivo: fechar todos derrubava o caixa
   * aberto por outro arquivo rodando em paralelo (jornada multicanal, JON-222). */
  async function closeAllSessions() {
    await withSuperuser((c) =>
      c.query(
        `update public.pos_cash_sessions
            set status = 'closed', closed_at = now(), expected_cash = 0, counted_cash = 0, cash_difference = 0
          where status = 'open' and tenant_id = any($1::uuid[])`,
        [[fx.tenantA, fx.tenantB]],
      ),
    );
  }

  async function createSimpleProduct(tenantId: string, price: number, stock: number | null, extra: { sku?: string; barcode?: string } = {}) {
    return withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into public.products (tenant_id, name, slug, price, status, sku, barcode)
         values ($1, $2, $3, $4, 'active', $5, $6) returning id`,
        [tenantId, `Produto PDV ${price}`, `pdv-${runId}-${randomUUID().slice(0, 8)}`, price, extra.sku ?? null, extra.barcode ?? null],
      );
      if (stock !== null) {
        await c.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [tenantId, rows[0]!.id, stock]);
      }
      return rows[0]!.id;
    });
  }

  /** Camiseta com Cor × Tamanho: Preta/M e Preta/G, cada uma com estoque próprio. */
  async function createShirt(tenantId: string, stockM: number, stockG: number) {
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
      const insertValue = async (optionId: string, value: string, position: number) =>
        (
          await c.query<{ id: string }>(
            "insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id",
            [tenantId, optionId, value, position],
          )
        ).rows[0]!.id;
      const black = await insertValue(color.rows[0]!.id, "Preta", 0);
      const m = await insertValue(size.rows[0]!.id, "M", 0);
      const g = await insertValue(size.rows[0]!.id, "G", 1);
      const insertVariant = async (valueIds: string[], sku: string, barcode: string, stock: number) => {
        const sorted = [...valueIds].sort();
        const variant = await c.query<{ id: string }>(
          `insert into public.product_variants (tenant_id, product_id, sku, barcode, price, option_value_ids, is_active)
           values ($1, $2, $3, $4, 50, $5::uuid[], true) returning id`,
          [tenantId, productId, sku, barcode, sorted],
        );
        await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, $4)", [
          tenantId,
          productId,
          variant.rows[0]!.id,
          stock,
        ]);
        return variant.rows[0]!.id;
      };
      const tag = randomUUID().slice(0, 6);
      const variantM = await insertVariant([black, m], `CAM-PRETA-M-${tag}`, `789${tag}01`, stockM);
      const variantG = await insertVariant([black, g], `CAM-PRETA-G-${tag}`, `789${tag}02`, stockG);
      return { productId, variantM, variantG, skuM: `CAM-PRETA-M-${tag}`, barcodeG: `789${tag}02` };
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

  function openSql(c: PoolClient, tenantId: string, amount: number) {
    return c.query<{ id: string }>("select public.pos_open_cash_session($1, $2) as id", [tenantId, amount]);
  }

  async function openSession(userId: string, tenantId: string, amount: number) {
    const { rows } = await asActor({ role: "authenticated", userId }, (c) => openSql(c, tenantId, amount), { commit: true });
    return rows[0]!.id;
  }

  function finalizeSql(
    c: PoolClient,
    args: { tenantId: string; sessionId: string; key: string; items: SaleItemInput[]; method: string; received: number | null; expected: number },
  ) {
    return c.query<{ r: SaleResult }>("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, $5, $6, $7) as r", [
      args.tenantId,
      args.sessionId,
      args.key,
      JSON.stringify(args.items),
      args.method,
      args.received,
      args.expected,
    ]);
  }

  async function finalize(userId: string, args: Parameters<typeof finalizeSql>[1]) {
    const { rows } = await asActor({ role: "authenticated", userId }, (c) => finalizeSql(c, args), { commit: true });
    return rows[0]!.r;
  }

  async function summary(userId: string, tenantId: string, sessionId: string) {
    const { rows } = await asActor({ role: "authenticated", userId }, (c) =>
      c.query<{ s: SessionSummary }>("select public.pos_cash_session_summary($1, $2) as s", [tenantId, sessionId]),
    );
    return rows[0]!.s;
  }

  it("abre com R$ 100, vende R$ 80 em dinheiro (troco R$ 20) e R$ 50 em Pix, e fecha esperando R$ 180", async () => {
    await closeAllSessions();
    const product80 = await createSimpleProduct(fx.tenantA, 80, 5);
    const product50 = await createSimpleProduct(fx.tenantA, 50, 5);
    const sessionId = await openSession(operatorA, fx.tenantA, 100);

    const cash = await finalize(operatorA, {
      tenantId: fx.tenantA,
      sessionId,
      key: randomUUID(),
      items: [{ product_id: product80, quantity: 1 }],
      method: "cash",
      received: 100,
      expected: 80,
    });
    expect(Number(cash.total)).toBe(80);
    expect(Number(cash.changeAmount)).toBe(20);
    expect(cash.replayed).toBe(false);

    const pix = await finalize(operatorA, {
      tenantId: fx.tenantA,
      sessionId,
      key: randomUUID(),
      items: [{ product_id: product50, quantity: 1 }],
      method: "pix",
      received: null,
      expected: 50,
    });
    expect(Number(pix.total)).toBe(50);
    expect(Number(pix.changeAmount)).toBe(0);

    const open = await summary(operatorA, fx.tenantA, sessionId);
    expect(Number(open.openingAmount)).toBe(100);
    expect(Number(open.cashSalesTotal)).toBe(80);
    expect(Number(open.expectedCash)).toBe(180);
    expect(Number(open.pixTotal)).toBe(50);
    expect(Number(open.cardTotal)).toBe(0);
    expect(open.saleCount).toBe(2);

    // Origem PDV, vínculo com loja, operador e caixa; Pix marcado como manual.
    const { rows: sales } = await withSuperuser((c) =>
      c.query(
        `select s.source, s.tenant_id, s.operator_id, s.cash_session_id, p.method, p.received_amount, p.change_amount, p.confirmation
           from public.pos_sales s join public.pos_sale_payments p on p.sale_id = s.id
          where s.cash_session_id = $1 order by s.created_at`,
        [sessionId],
      ),
    );
    expect(sales).toHaveLength(2);
    for (const sale of sales) {
      expect(sale).toMatchObject({ source: "pdv", tenant_id: fx.tenantA, operator_id: operatorA, cash_session_id: sessionId });
    }
    expect(sales[0]).toMatchObject({ method: "cash", received_amount: "100.00", change_amount: "20.00", confirmation: null });
    expect(sales[1]).toMatchObject({ method: "pix", received_amount: "50.00", change_amount: "0.00", confirmation: "manual" });

    const { rows: closeRows } = await asActor(
      { role: "authenticated", userId: operatorA },
      (c) => c.query<{ s: SessionSummary }>("select public.pos_close_cash_session($1, $2, $3, 'Fechamento de teste') as s", [fx.tenantA, sessionId, 175]),
      { commit: true },
    );
    const closed = closeRows[0]!.s;
    expect(closed.status).toBe("closed");
    expect(Number(closed.expectedCash)).toBe(180);
    expect(Number(closed.countedCash)).toBe(175);
    expect(Number(closed.cashDifference)).toBe(-5);
    expect(Number(closed.pixTotal)).toBe(50);
    expect(Number(closed.cardTotal)).toBe(0);
  });

  it("repetir a finalização devolve a mesma venda: camiseta preta M fica em 9, G intacta, uma venda no histórico", async () => {
    await closeAllSessions();
    const shirt = await createShirt(fx.tenantA, 10, 7);
    const sessionId = await openSession(fx.userAOwner, fx.tenantA, 0);
    const request = {
      tenantId: fx.tenantA,
      sessionId,
      key: randomUUID(),
      items: [{ product_id: shirt.productId, variant_id: shirt.variantM, quantity: 1 }],
      method: "card",
      received: null,
      expected: 50,
    };

    const first = await finalize(fx.userAOwner, request);
    const second = await finalize(fx.userAOwner, request);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(second.saleId).toBe(first.saleId);
    expect(second.saleNumber).toBe(first.saleNumber);

    // Clique duplo: as duas chamadas ao mesmo tempo, em conexões diferentes.
    const doubleClick = { ...request, key: randomUUID() };
    const [a, b] = await Promise.all([finalize(fx.userAOwner, doubleClick), finalize(fx.userAOwner, doubleClick)]);
    expect(a.saleId).toBe(b.saleId);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);

    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(8);
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(7);

    const { rows } = await withSuperuser((c) =>
      c.query<{ n: string }>(
        "select count(*) as n from public.pos_sales s join public.pos_sale_items i on i.sale_id = s.id where i.variant_id = $1",
        [shirt.variantM],
      ),
    );
    expect(Number(rows[0]!.n)).toBe(2);
    const { rows: item } = await withSuperuser((c) =>
      c.query("select variant_label, sku, unit_price, stock_tracked from public.pos_sale_items where sale_id = $1", [first.saleId]),
    );
    expect(item[0]).toMatchObject({ variant_label: "Preta / M", sku: shirt.skuM, unit_price: "50.00", stock_tracked: true });

    // A mesma chave com outro conteúdo é recusada (nunca reaproveita a venda errada).
    const reuse = await expectPgError(finalize(fx.userAOwner, { ...request, items: [{ product_id: shirt.productId, variant_id: shirt.variantG, quantity: 1 }] }));
    expect(reuse.message).toMatch(/already used for a different sale/);
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(7);
  });

  it("cenário literal: 10 camisetas pretas M, vende uma e repete — saldo 9, uma venda, G igual", async () => {
    await closeAllSessions();
    const shirt = await createShirt(fx.tenantA, 10, 4);
    const sessionId = await openSession(operatorA, fx.tenantA, 50);
    const request = {
      tenantId: fx.tenantA,
      sessionId,
      key: randomUUID(),
      items: [{ product_id: shirt.productId, variant_id: shirt.variantM, quantity: 1 }],
      method: "cash",
      received: 50,
      expected: 50,
    };
    await finalize(operatorA, request);
    await finalize(operatorA, request);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(9);
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(4);
    const { rows } = await withSuperuser((c) => c.query<{ n: string }>("select count(*) as n from public.pos_sales where cash_session_id = $1", [sessionId]));
    expect(Number(rows[0]!.n)).toBe(1);
    const { rows: movements } = await withSuperuser((c) =>
      c.query<{ n: string }>("select count(*) as n from public.pos_cash_movements where cash_session_id = $1 and kind = 'sale'", [sessionId]),
    );
    expect(Number(movements[0]!.n)).toBe(1);
  });

  it("duas vendas simultâneas pela última unidade: só uma consome, a outra falha sem deixar rastro", async () => {
    await closeAllSessions();
    const productId = await createSimpleProduct(fx.tenantA, 30, 1);
    const sessionId = await openSession(operatorA, fx.tenantA, 0);
    const attempt = (userId: string) =>
      finalize(userId, {
        tenantId: fx.tenantA,
        sessionId,
        key: randomUUID(),
        items: [{ product_id: productId, quantity: 1 }],
        method: "pix",
        received: null,
        expected: 30,
      });

    const results = await Promise.allSettled([attempt(operatorA), attempt(fx.userAOwner)]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0]!.reason.message)).toMatch(/insufficient stock/);
    expect(await stockOf(productId, null)).toBe(0);

    const { rows } = await withSuperuser((c) =>
      c.query<{ sales: string; payments: string }>(
        `select (select count(*) from public.pos_sales where cash_session_id = $1) as sales,
                (select count(*) from public.pos_sale_payments p join public.pos_sales s on s.id = p.sale_id where s.cash_session_id = $1) as payments`,
        [sessionId],
      ),
    );
    expect(Number(rows[0]!.sales)).toBe(1);
    expect(Number(rows[0]!.payments)).toBe(1);
  });

  it("caixa fechado: não vende, não fecha de novo; um caixa aberto por loja", async () => {
    await closeAllSessions();
    const productId = await createSimpleProduct(fx.tenantA, 10, 3);
    const sessionId = await openSession(operatorA, fx.tenantA, 20);

    const second = await expectPgError(openSession(fx.userAOwner, fx.tenantA, 0));
    expect(second.message).toMatch(/already open/);

    await asActor({ role: "authenticated", userId: operatorA }, (c) => c.query("select public.pos_close_cash_session($1, $2, 20)", [fx.tenantA, sessionId]), {
      commit: true,
    });

    const sale = await expectPgError(
      finalize(operatorA, { tenantId: fx.tenantA, sessionId, key: randomUUID(), items: [{ product_id: productId, quantity: 1 }], method: "cash", received: 10, expected: 10 }),
    );
    expect(sale.message).toMatch(/cash session is closed/);
    expect(await stockOf(productId, null)).toBe(3);

    const reclose = await expectPgError(
      asActor({ role: "authenticated", userId: operatorA }, (c) => c.query("select public.pos_close_cash_session($1, $2, 20)", [fx.tenantA, sessionId])),
    );
    expect(reclose.message).toMatch(/cash session is closed/);

    // Depois de fechar, um novo caixa pode ser aberto.
    const next = await openSession(operatorA, fx.tenantA, 0);
    expect(next).not.toBe(sessionId);
  });

  it("isolamento entre lojas: outra loja não opera nem enxerga o caixa, as vendas ou o catálogo", async () => {
    await closeAllSessions();
    const productA = await createSimpleProduct(fx.tenantA, 25, 5, { sku: `ISO-${runId}` });
    const productB = await createSimpleProduct(fx.tenantB, 25, 5);
    const sessionA = await openSession(operatorA, fx.tenantA, 10);
    const sale = await finalize(operatorA, {
      tenantId: fx.tenantA,
      sessionId: sessionA,
      key: randomUUID(),
      items: [{ product_id: productA, quantity: 1 }],
      method: "cash",
      received: 25,
      expected: 25,
    });

    // Dono da loja B tentando operar a loja A.
    const foreignOpen = await expectPgError(openSession(fx.userBOwner, fx.tenantA, 0));
    expect(foreignOpen.message).toMatch(/insufficient permission/);
    const foreignSummary = await expectPgError(summary(fx.userBOwner, fx.tenantA, sessionA));
    expect(foreignSummary.message).toMatch(/insufficient permission/);

    // Dono da loja B usando o próprio tenant, mas o caixa da loja A.
    const sessionB = await openSession(fx.userBOwner, fx.tenantB, 0);
    const crossSession = await expectPgError(
      finalize(fx.userBOwner, { tenantId: fx.tenantB, sessionId: sessionA, key: randomUUID(), items: [{ product_id: productB, quantity: 1 }], method: "pix", received: null, expected: 25 }),
    );
    expect(crossSession.message).toMatch(/cash session not found/);

    // Produto da loja A no caixa da loja B.
    const crossProduct = await expectPgError(
      finalize(fx.userBOwner, { tenantId: fx.tenantB, sessionId: sessionB, key: randomUUID(), items: [{ product_id: productA, quantity: 1 }], method: "pix", received: null, expected: 25 }),
    );
    expect(crossProduct.message).toMatch(/product is not available/);
    expect(await stockOf(productA, null)).toBe(4);

    // Reaproveitar a chave de uma venda da loja A na loja B não devolve a venda da A.
    const { rows: keyRows } = await withSuperuser((c) => c.query<{ idempotency_key: string }>("select idempotency_key from public.pos_sales where id = $1", [sale.saleId]));
    const crossKey = await finalize(fx.userBOwner, {
      tenantId: fx.tenantB,
      sessionId: sessionB,
      key: keyRows[0]!.idempotency_key,
      items: [{ product_id: productB, quantity: 1 }],
      method: "pix",
      received: null,
      expected: 25,
    });
    expect(crossKey.saleId).not.toBe(sale.saleId);
    expect(crossKey.replayed).toBe(false);

    // Catálogo: a busca na loja B não encontra o SKU da loja A.
    const { rows: search } = await asActor({ role: "authenticated", userId: fx.userBOwner }, (c) =>
      c.query("select * from public.pos_search_catalog($1, $2)", [fx.tenantB, `ISO-${runId}`]),
    );
    expect(search).toHaveLength(0);

    // RLS: o dono da loja B não lê nenhuma linha da loja A.
    await asActor({ role: "authenticated", userId: fx.userBOwner }, async (c) => {
      for (const table of ["pos_cash_sessions", "pos_sales", "pos_sale_items", "pos_sale_payments", "pos_cash_movements"]) {
        const { rows } = await c.query(`select 1 from public.${table} where tenant_id = $1`, [fx.tenantA]);
        expect(rows, table).toHaveLength(0);
      }
    });
    // A equipe da loja A lê o próprio histórico.
    await asActor({ role: "authenticated", userId: operatorA }, async (c) => {
      const { rows } = await c.query("select id from public.pos_sales where id = $1", [sale.saleId]);
      expect(rows).toHaveLength(1);
    });
  });

  it("permissões: SUPPORT e quem não é membro não operam; anon não executa; escrita direta é negada", async () => {
    await closeAllSessions();
    const support = await expectPgError(openSession(supportA, fx.tenantA, 0));
    expect(support.message).toMatch(/insufficient permission/);
    const outsider = await expectPgError(openSession(fx.userOutsider, fx.tenantA, 0));
    expect(outsider.message).toMatch(/insufficient permission/);

    const anon = await expectPgError(asActor({ role: "anon" }, (c) => openSql(c, fx.tenantA, 0)));
    expect(anon.message).toMatch(/permission denied/);

    const sessionId = await openSession(fx.userAManager, fx.tenantA, 0);
    const directInsert = await expectPgError(
      asActor({ role: "authenticated", userId: fx.userAOwner }, (c) =>
        c.query("insert into public.pos_cash_movements (tenant_id, cash_session_id, kind, amount) values ($1, $2, 'opening', 1000)", [fx.tenantA, sessionId]),
      ),
    );
    expect(directInsert.message).toMatch(/permission denied/);
    const directUpdate = await expectPgError(
      asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("update public.pos_cash_sessions set opening_amount = 999 where id = $1", [sessionId])),
    );
    expect(directUpdate.message).toMatch(/permission denied/);
  });

  it("valida a venda no servidor: dinheiro insuficiente, total divergente, variante obrigatória e quantidade inválida", async () => {
    await closeAllSessions();
    const shirt = await createShirt(fx.tenantA, 3, 3);
    const simple = await createSimpleProduct(fx.tenantA, 40, 2);
    const sessionId = await openSession(operatorA, fx.tenantA, 0);
    const base = { tenantId: fx.tenantA, sessionId, method: "cash", received: 100, expected: 40 };

    const short = await expectPgError(finalize(operatorA, { ...base, key: randomUUID(), items: [{ product_id: simple, quantity: 1 }], received: 30 }));
    expect(short.message).toMatch(/received amount is less/);
    const changed = await expectPgError(finalize(operatorA, { ...base, key: randomUUID(), items: [{ product_id: simple, quantity: 1 }], expected: 35 }));
    expect(changed.message).toMatch(/sale total changed/);
    const needsVariant = await expectPgError(finalize(operatorA, { ...base, key: randomUUID(), items: [{ product_id: shirt.productId, quantity: 1 }], expected: 50 }));
    expect(needsVariant.message).toMatch(/requires selecting a variant/);
    const badQuantity = await expectPgError(finalize(operatorA, { ...base, key: randomUUID(), items: [{ product_id: simple, quantity: 1.5 }] }));
    expect(badQuantity.message).toMatch(/invalid sale item/);
    const tooMany = await expectPgError(finalize(operatorA, { ...base, key: randomUUID(), items: [{ product_id: simple, quantity: 3 }], expected: 120, received: 200 }));
    expect(tooMany.message).toMatch(/insufficient stock/);

    // Nenhuma tentativa deixou venda, pagamento ou baixa.
    expect(await stockOf(simple, null)).toBe(2);
    const { rows } = await withSuperuser((c) => c.query<{ n: string }>("select count(*) as n from public.pos_sales where cash_session_id = $1", [sessionId]));
    expect(Number(rows[0]!.n)).toBe(0);

    // Itens repetidos da mesma variante são somados numa linha e baixados juntos.
    const merged = await finalize(operatorA, {
      ...base,
      key: randomUUID(),
      items: [
        { product_id: shirt.productId, variant_id: shirt.variantM, quantity: 1 },
        { product_id: shirt.productId, variant_id: shirt.variantM, quantity: 1 },
        { product_id: shirt.productId, variant_id: shirt.variantG, quantity: 1 },
      ],
      expected: 150,
      received: 150,
    });
    expect(Number(merged.total)).toBe(150);
    expect(await stockOf(shirt.productId, shirt.variantM)).toBe(1);
    expect(await stockOf(shirt.productId, shirt.variantG)).toBe(2);
  });

  it("busca por nome, SKU e código de barras devolve preço e saldo por variante", async () => {
    await closeAllSessions();
    const shirt = await createShirt(fx.tenantA, 6, 2);
    const search = (query: string) =>
      asActor({ role: "authenticated", userId: operatorA }, (c) =>
        c.query<{ variant_id: string | null; variant_label: string; unit_price: string; stock_quantity: number | null; exact_match: boolean }>(
          "select * from public.pos_search_catalog($1, $2)",
          [fx.tenantA, query],
        ),
      ).then((r) => r.rows);

    const bySku = await search(shirt.skuM);
    expect(bySku[0]).toMatchObject({ variant_id: shirt.variantM, variant_label: "Preta / M", unit_price: "50.00", stock_quantity: 6, exact_match: true });
    const byBarcode = await search(shirt.barcodeG);
    expect(byBarcode).toHaveLength(1);
    expect(byBarcode[0]).toMatchObject({ variant_id: shirt.variantG, stock_quantity: 2, exact_match: true });
    const byName = await search("camiseta b");
    expect(byName.some((row) => row.variant_id === shirt.variantM)).toBe(true);
    expect(byName.some((row) => row.variant_id === shirt.variantG)).toBe(true);
    // Curinga do LIKE digitado pelo operador é literal.
    expect(await search("%%")).toHaveLength(0);
  });

  it("checkout online continua baixando o mesmo estoque e não cria venda de PDV", async () => {
    await closeAllSessions();
    const productId = await createSimpleProduct(fx.tenantA, 20, 2);
    await withSuperuser((c) => c.query("update public.shipping_settings set enabled = false where tenant_id = $1", [fx.tenantA]));
    const cartId = randomUUID();
    const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, fx.tenantA, ownerHash]);
        await c.query("insert into public.cart_items (cart_id, tenant_id, product_id, quantity) values ($1, $2, $3, 1)", [cartId, fx.tenantA, productId]);
      },
      { commit: true },
    );
    await asActor(
      { role: "service_role" },
      (c) =>
        c.query(
          `select public.checkout_cart_secure(
             $1::uuid, $2::uuid, $3::text, 'Cliente online', 'online@example.test', '+5511999999999',
             $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
             'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer
           )`,
          [fx.tenantA, cartId, ownerHash, JSON.stringify({ zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" })],
        ),
      { commit: true },
    );
    expect(await stockOf(productId, null)).toBe(1);

    const sessionId = await openSession(operatorA, fx.tenantA, 0);
    await finalize(operatorA, { tenantId: fx.tenantA, sessionId, key: randomUUID(), items: [{ product_id: productId, quantity: 1 }], method: "pix", received: null, expected: 20 });
    expect(await stockOf(productId, null)).toBe(0);

    const { rows } = await withSuperuser((c) =>
      c.query<{ orders: string }>("select count(*) as orders from public.order_items where product_id = $1", [productId]),
    );
    expect(Number(rows[0]!.orders)).toBe(1);
  });
});
