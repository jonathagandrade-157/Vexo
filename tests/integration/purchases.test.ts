/**
 * Compras, fornecedores e recebimento parcial (JON-186).
 *
 * Aceite: pedido de 20 peças, entrega de 18 e depois 2; estoque 18→20,
 * pendência 2→0, rateio do frete em centavos (soma exata) e reenvio do
 * recebimento sem duplicar. Também: recusa, devolução ao fornecedor,
 * contas a pagar pela condição negociada, custo médio, encerramento,
 * permissões, isolamento e concorrência.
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

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Compras e recebimento parcial", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let operatorId: string;
  let supplierId: string;
  // Camiseta M (variação, começa em 0), garrafa (simples, começa em 5), livro (simples, sem estoque controlado).
  let shirt: string;
  let shirtM: string;
  let bottle: string;
  let book: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const owner = <T,>(sql: string, params: unknown[] = []) => as<T>(ownerId, sql, params);

  async function stockOf(productId: string, variantId: string | null) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ q: number; avg: string | null }>(
        "select stock_quantity as q, average_cost_cents as avg from public.product_inventory where product_id = $1 and variant_id is not distinct from $2",
        [productId, variantId],
      ),
    );
    return rows[0] ? { q: rows[0].q, avg: rows[0].avg === null ? null : Number(rows[0].avg) } : null;
  }
  async function items(orderId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ id: string; product_id: string; quantity_ordered: number; quantity_received: number; quantity_rejected: number; quantity_returned: number; freight_share_cents: string }>(
        "select * from public.purchase_order_items where purchase_order_id = $1 order by position",
        [orderId],
      ),
    );
    return rows.map((r) => ({ ...r, freight_share_cents: Number(r.freight_share_cents) }));
  }
  const receive = (orderId: string, key: string, lines: Array<{ item_id: string; received: number; rejected?: number; reason?: string }>, userId = ownerId) =>
    as<{ r: { status: string; pending: number; order_status: string; total_cents: number; receipt_id: string } }>(
      userId,
      "select public.purchase_receive($1, $2, $3, $4::jsonb, 'Depósito', null) as r",
      [tenantId, orderId, key, JSON.stringify(lines)],
    ).then((r) => r.rows[0]!.r);

  beforeAll(async () => {
    fx = await buildFixtures();
    ({ tenantId, ownerId, operatorId } = await withSuperuser(async (c) => {
      const o = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-buy-${runId}@fixtures.test`]);
      const op = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`operator-buy-${runId}@fixtures.test`]);
      const t = await c.query<{ id: string }>(
        "insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja compras', $1, $2, 'active', now()) returning id",
        [`compras-${runId}`, o.rows[0]!.id],
      );
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [
        t.rows[0]!.id,
        o.rows[0]!.id,
        fx.roleIds.OWNER,
        op.rows[0]!.id,
        fx.roleIds.OPERATOR,
      ]);
      await giveUnlimitedPlan(c, [t.rows[0]!.id]);
      return { tenantId: t.rows[0]!.id, ownerId: o.rows[0]!.id, operatorId: op.rows[0]!.id };
    }));
    ({ shirt, shirtM, bottle, book } = await withSuperuser(async (c) => {
      const product = async (name: string, slug: string) =>
        (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, 99, 'active') returning id", [tenantId, name, slug])).rows[0]!.id;
      const shirt = await product("Camiseta", "camiseta");
      const opt = await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Tamanho', 0) returning id", [tenantId, shirt]);
      const val = await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, 'M', 0) returning id", [
        tenantId,
        opt.rows[0]!.id,
      ]);
      const v = await c.query<{ id: string }>(
        "insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 99, $4::uuid[], true) returning id",
        [tenantId, shirt, `CAM-M-${runId}`, [val.rows[0]!.id]],
      );
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 0)", [tenantId, shirt, v.rows[0]!.id]);
      const bottle = await product("Garrafa 750 ml", "garrafa");
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity, average_cost_cents) values ($1, $2, null, 5, 2000)", [tenantId, bottle]);
      const book = await product("Livro", "livro");
      return { shirt, shirtM: v.rows[0]!.id, bottle, book };
    }));
    supplierId = (
      await owner<{ id: string }>("select public.purchase_save_supplier($1, null, 'Malharia Exemplo', '12.345.678/0001-90', 'compras@example.test', null, null, true) as id", [tenantId])
    ).rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("rateio do frete em centavos com soma exata (maior resto)", async () => {
    const { rows } = await withSuperuser((c) =>
      c.query<{ a: string[] }>("select private.allocate_cents(1000, array[2331, 5005, 2000]::bigint[])::text[] as a"),
    );
    expect(rows[0]!.a.map(Number)).toEqual([250, 536, 214]);
    const { rows: eq } = await withSuperuser((c) => c.query<{ a: string[] }>("select private.allocate_cents(100, array[0,0,0]::bigint[])::text[] as a"));
    expect(eq[0]!.a.map(Number)).toEqual([34, 33, 33]);
  });

  it("aceite: 20 peças, entrega de 18 e depois 2; estoque 18→20, pendência 2→0, sem duplicar no reenvio", async () => {
    const created = await owner<{ r: { id: string; number: number } }>(
      "select public.purchase_order_create($1, $2, $3::jsonb, 1000, current_date + 7, array[30, 60], 'Coleção verão') as r",
      [
        tenantId,
        supplierId,
        JSON.stringify([
          { product_id: shirt, variant_id: shirtM, quantity: 20, unit_cost_cents: 2500 },
          { product_id: bottle, variant_id: null, quantity: 7, unit_cost_cents: 333 },
          { product_id: book, variant_id: null, quantity: 8, unit_cost_cents: 1001 },
        ]),
      ],
    );
    const orderId = created.rows[0]!.r.id;
    expect(created.rows[0]!.r.number).toBe(1);

    let lines = await items(orderId);
    // Pesos 50000, 2331, 8008 → 1000 centavos: 828,65 / 38,63 / 132,71; os 2 de resto vão aos maiores restos.
    expect(lines.map((l) => l.freight_share_cents)).toEqual([829, 38, 133]);
    expect(lines.reduce((s, l) => s + l.freight_share_cents, 0)).toBe(1000);
    const [m, b, k] = lines;

    // Entrega 1: 18 M, 7 garrafas (1 recusada quebrada → só 6), 8 livros.
    const first = await receive(orderId, `rec-1-${runId}`, [
      { item_id: m!.id, received: 18 },
      { item_id: b!.id, received: 6, rejected: 1, reason: "quebrada" },
      { item_id: k!.id, received: 8 },
    ]);
    expect(first).toMatchObject({ status: "received", order_status: "partially_received", pending: 3 });
    expect((await stockOf(shirt, shirtM))!.q).toBe(18);
    // Reenvio do mesmo recebimento (rede caiu, clique duplo): nada muda.
    const again = await receive(orderId, `rec-1-${runId}`, [{ item_id: m!.id, received: 18 }]);
    expect(again).toMatchObject({ status: "duplicate", receipt_id: first.receipt_id, pending: 3 });
    expect((await stockOf(shirt, shirtM))!.q).toBe(18);

    // Acima do pendente é recusado.
    await expectCode(receive(orderId, `rec-x-${runId}`, [{ item_id: m!.id, received: 3 }]), "P0001");

    // Entrega 2: as 2 M restantes e a garrafa de reposição.
    const second = await receive(orderId, `rec-2-${runId}`, [
      { item_id: m!.id, received: 2 },
      { item_id: b!.id, received: 1 },
    ]);
    expect(second).toMatchObject({ status: "received", order_status: "received", pending: 0 });
    expect((await stockOf(shirt, shirtM))!.q).toBe(20);
    lines = await items(orderId);
    expect(lines.map((l) => [l.quantity_received, l.quantity_rejected])).toEqual([
      [20, 0],
      [7, 1],
      [8, 0],
    ]);
    await expectCode(receive(orderId, `rec-3-${runId}`, [{ item_id: k!.id, received: 1 }]), "P0001"); // pedido já recebido

    // Livro passou a ter estoque controlado; garrafa: custo médio ponderado.
    expect(await stockOf(book, null)).toEqual({ q: 8, avg: 1018 }); // (8 × 1001 + 133) / 8 = 1017,6
    // 5 a 2000; recebe 6 (frete 33) e depois 1 (frete 5): média ponderada 1031.
    expect(await stockOf(bottle, null)).toEqual({ q: 12, avg: 1031 });

    // Frete pago por inteiro, sem sobra de centavos entre as duas entregas.
    const { rows: freight } = await withSuperuser((c) =>
      c.query<{ f: string }>(
        "select sum(ri.freight_cents) as f from public.purchase_receipt_items ri join public.purchase_receipts r on r.id = ri.receipt_id where r.purchase_order_id = $1",
        [orderId],
      ),
    );
    expect(Number(freight[0]!.f)).toBe(1000);

    // Contas a pagar: 2 parcelas (30 e 60 dias) por recebimento; total = mercadoria + frete.
    const { rows: payables } = await withSuperuser((c) =>
      c.query<{ amount_cents: string; installment: number; due_date: string; d: number }>(
        "select amount_cents, installment, (due_date - (created_at at time zone 'America/Sao_Paulo')::date) as d from public.accounts_payable_events where purchase_order_id = $1 order by created_at, installment",
        [orderId],
      ),
    );
    expect(payables.map((p) => [p.installment, p.d])).toEqual([
      [1, 30],
      [2, 60],
      [1, 30],
      [2, 60],
    ]);
    const goods = 20 * 2500 + 7 * 333 + 8 * 1001;
    expect(payables.reduce((s, p) => s + Number(p.amount_cents), 0)).toBe(goods + 1000);

    // Histórico de movimentos do estoque central: 18 e depois 2 para a M.
    const { rows: moves } = await withSuperuser((c) =>
      c.query<{ delta: number; balance_after: number; location_label: string }>(
        "select delta, balance_after, location_label from public.inventory_movements where variant_id = $1 and reason like 'purchase%' order by created_at",
        [shirtM],
      ),
    );
    expect(moves).toEqual([
      { delta: 18, balance_after: 18, location_label: "Depósito" },
      { delta: 2, balance_after: 20, location_label: "Depósito" },
    ]);

    // Devolução de 3 M com defeito: estoque 20→17, crédito com o fornecedor.
    const ret = await owner<{ r: { status: string; total_cents: number } }>("select public.purchase_return($1, $2, $3, $4::jsonb, null) as r", [
      tenantId,
      orderId,
      `ret-1-${runId}`,
      JSON.stringify([{ item_id: m!.id, quantity: 3, reason: "defeito" }]),
    ]);
    expect(ret.rows[0]!.r).toMatchObject({ status: "returned", total_cents: 7500 });
    expect((await owner<{ r: { status: string } }>("select public.purchase_return($1, $2, $3, $4::jsonb, null) as r", [
      tenantId,
      orderId,
      `ret-1-${runId}`,
      JSON.stringify([{ item_id: m!.id, quantity: 3 }]),
    ])).rows[0]!.r.status).toBe("duplicate");
    expect((await stockOf(shirt, shirtM))!.q).toBe(17);
    await expectCode(
      owner("select public.purchase_return($1, $2, $3, $4::jsonb, null)", [tenantId, orderId, `ret-2-${runId}`, JSON.stringify([{ item_id: m!.id, quantity: 18 }])]),
      "P0001",
    );
    const { rows: credit } = await withSuperuser((c) =>
      c.query<{ s: string }>("select sum(amount_cents) as s from public.accounts_payable_events where purchase_order_id = $1 and source_type = 'purchase_return'", [orderId]),
    );
    expect(Number(credit[0]!.s)).toBe(-7500);
  });

  it("recusado não baixa a pendência; encerrar abandona o restante", async () => {
    const created = await owner<{ r: { id: string; number: number } }>("select public.purchase_order_create($1, $2, $3::jsonb, 0, null, null, null) as r", [
      tenantId,
      supplierId,
      JSON.stringify([{ product_id: bottle, variant_id: null, quantity: 10, unit_cost_cents: 2100 }]),
    ]);
    const orderId = created.rows[0]!.r.id;
    expect(created.rows[0]!.r.number).toBe(2);
    const [line] = await items(orderId);
    const r = await receive(orderId, `rec-b-${runId}`, [{ item_id: line!.id, received: 4, rejected: 2 }]);
    expect(r).toMatchObject({ pending: 6, order_status: "partially_received" });
    expect((await owner<{ s: string }>("select public.purchase_order_close($1, $2) as s", [tenantId, orderId])).rows[0]!.s).toBe("closed");
    await expectCode(receive(orderId, `rec-c-${runId}`, [{ item_id: line!.id, received: 1 }]), "P0001");
  });

  it("validação: item de outra loja, produto com variação sem variação, fornecedor de outra loja", async () => {
    const other = await withSuperuser(async (c) => {
      await giveUnlimitedPlan(c, [fx.tenantB]);
      return c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto B', $2, 10, 'active') returning id", [fx.tenantB, `produto-b-${runId}`]);
    });
    await expectCode(
      owner("select public.purchase_order_create($1, $2, $3::jsonb, 0, null, null, null)", [
        tenantId,
        supplierId,
        JSON.stringify([{ product_id: other.rows[0]!.id, variant_id: null, quantity: 1, unit_cost_cents: 1 }]),
      ]),
      "P0002",
    );
    await expectCode(
      owner("select public.purchase_order_create($1, $2, $3::jsonb, 0, null, null, null)", [
        tenantId,
        supplierId,
        JSON.stringify([{ product_id: shirt, variant_id: null, quantity: 1, unit_cost_cents: 1 }]),
      ]),
      "P0002",
    );
    const foreignSupplier = (
      await withSuperuser((c) => c.query<{ id: string }>("insert into public.suppliers (tenant_id, name) values ($1, 'Fornecedor B') returning id", [fx.tenantB]))
    ).rows[0]!.id;
    await expectCode(
      owner("select public.purchase_order_create($1, $2, $3::jsonb, 0, null, null, null)", [
        tenantId,
        foreignSupplier,
        JSON.stringify([{ product_id: bottle, variant_id: null, quantity: 1, unit_cost_cents: 1 }]),
      ]),
      "P0002",
    );
  });

  it("permissões e isolamento: operador e outra loja não veem nem compram; anon sem acesso", async () => {
    await expectCode(as(operatorId, "select public.purchase_save_supplier($1, null, 'X', null, null, null, null, true)", [tenantId]), "42501");
    expect((await as(operatorId, "select * from public.purchase_orders where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(as(fx.userBOwner, "select * from public.purchase_catalog($1, '')", [tenantId]), "42501");
    await expectCode(
      as(fx.userBOwner, "select public.purchase_order_create($1, $2, '[]'::jsonb, 0, null, null, null)", [tenantId, supplierId]),
      "42501",
    );
    expect((await as(fx.userBOwner, "select * from public.suppliers where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    expect((await as(fx.userBOwner, "select * from public.accounts_payable_events where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select * from public.purchase_catalog($1, '')", [tenantId])), "42501");
    const catalog = await owner<{ product_name: string; variant_label: string | null }>("select * from public.purchase_catalog($1, 'cami')", [tenantId]);
    expect(catalog.rows).toEqual([expect.objectContaining({ product_name: "Camiseta", variant_label: expect.stringContaining("M") })]);
  });

  it("recebimentos concorrentes com a mesma chave gravam uma vez", async () => {
    const created = await owner<{ r: { id: string } }>("select public.purchase_order_create($1, $2, $3::jsonb, 0, null, null, null) as r", [
      tenantId,
      supplierId,
      JSON.stringify([{ product_id: bottle, variant_id: null, quantity: 5, unit_cost_cents: 2000 }]),
    ]);
    const orderId = created.rows[0]!.r.id;
    const [line] = await items(orderId);
    const before = (await stockOf(bottle, null))!.q;
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => receive(orderId, `rec-par-${runId}`, [{ item_id: line!.id, received: 5 }])));
    const ok = results.filter((r): r is PromiseFulfilledResult<{ status: string; pending: number; order_status: string; total_cents: number; receipt_id: string }> => r.status === "fulfilled");
    expect(ok.filter((r) => r.value.status === "received")).toHaveLength(1);
    expect(ok.filter((r) => r.value.status === "duplicate")).toHaveLength(ok.length - 1);
    expect((await stockOf(bottle, null))!.q).toBe(before + 5);
  });
});
