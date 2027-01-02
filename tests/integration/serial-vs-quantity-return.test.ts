/**
 * JON-222 etapa 4 — produto comum × produto com número de série.
 *
 * Simulação local para os pilotos (sem loja real): a mesma compra traz 10
 * cabos (controle por quantidade) e 2 celulares (controle por série); a
 * mesma venda leva 3 cabos e os 2 celulares; o cliente devolve 1 celular.
 * Confere a rastreabilidade individual de cada série (entrada, venda,
 * devolução, revenda), que o saldo dos cabos não é afetado e que série e
 * estoque físico nunca divergem.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

async function expectRefusal(promise: Promise<unknown>, code: string, message?: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
  if (message) expect(err.message).toContain(message);
}

type Unit = { id: string; serial: string; status: string; source_ref: string | null; customer_name: string | null; events: Array<{ kind: string; reference: string | null }> };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Produto comum × série: compra, venda e devolução de um celular (JON-222)", { timeout: 60_000 }, () => {
  let tenantId: string;
  let ownerId: string;
  let operatorId: string;
  let cable: string;
  let phone: string;
  let rita: string;
  let bruno: string;
  let session: string;
  let purchaseOrder: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const asR = async <T,>(userId: string, sql: string, params: unknown[] = []) => (await as<{ r: T }>(userId, sql, params)).rows[0]!.r;
  const key = (label: string) => `${label}-${runId}`;
  const sn = (n: string) => `CEL-${runId}-${n}`;

  async function balance(productId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ available: number; physical: number; in_stock_serials: number }>(
        `select i.stock_quantity as available,
                coalesce((select sum(quantity) from public.stock_location_balances b where b.inventory_id = i.id), 0)::int as physical,
                (select count(*) from public.product_serials s where s.product_id = i.product_id and s.status = 'in_stock')::int as in_stock_serials
           from public.product_inventory i where i.product_id = $1 and i.variant_id is null`,
        [productId],
      ),
    );
    return rows[0]!;
  }
  const unit = async (serial: string) => (await asR<Unit[]>(operatorId, "select public.serial_lookup($1, $2) as r", [tenantId, serial]))[0]!;
  const sell = (items: Array<{ product_id: string; quantity: number }>, serials: string[], total: number, customer: string) =>
    asR<{ saleId: string; saleNumber: string }>(operatorId, "select public.pos_finalize_sale_serial($1, $2, $3, $4::jsonb, 'pix', null, $5, $6, null, null, $7::jsonb) as r", [
      tenantId,
      session,
      randomUUID(),
      JSON.stringify(items.map((i) => ({ ...i, variant_id: null }))),
      total,
      customer,
      JSON.stringify(serials.length ? [{ product_id: phone, variant_id: null, serials }] : []),
    ]);

  beforeAll(async () => {
    const fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const user = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-sq-${runId}@fixtures.test`])).rows[0]!.id;
      ownerId = await user("owner");
      operatorId = await user("operator");
      tenantId = (
        await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja eletrônicos', $1, $2, 'active', now()) returning id", [
          `eletronicos-${runId}`,
          ownerId,
        ])
      ).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [tenantId, ownerId, fx.roleIds.OWNER, operatorId, fx.roleIds.OPERATOR]);
      await giveUnlimitedPlan(c, [tenantId]);
      const product = async (name: string, slug: string, price: number) => {
        const id = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, $4, 'active') returning id", [tenantId, name, slug, price])).rows[0]!.id;
        await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 0)", [tenantId, id]);
        return id;
      };
      cable = await product("Cabo USB-C", "cabo", 40);
      phone = await product("Celular X", "celular-x", 1500);
      const customer = async (name: string) => (await c.query<{ id: string }>("insert into public.customers (tenant_id, name) values ($1, $2) returning id", [tenantId, name])).rows[0]!.id;
      rita = await customer("Rita Cliente");
      bruno = await customer("Bruno Cliente");
    });
    await as(ownerId, "select public.serial_configure_product($1, $2, true, 12)", [tenantId, phone]);
    session = (await as<{ id: string }>(operatorId, "select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("10 cabos por quantidade e 2 celulares por série; devolução de 1 celular rastreada pela série; cabos intactos", async () => {
    // 1. Mesma compra, mesmo recebimento.
    const supplier = await asR<string>(ownerId, "select public.purchase_save_supplier($1, null, 'Distribuidora', null, null, null, null, true) as r", [tenantId]);
    purchaseOrder = (
      await asR<{ id: string }>(ownerId, "select public.purchase_order_create($1, $2, $3::jsonb, 0, null, null, null) as r", [
        tenantId,
        supplier,
        JSON.stringify([
          { product_id: cable, variant_id: null, quantity: 10, unit_cost_cents: 1000 },
          { product_id: phone, variant_id: null, quantity: 2, unit_cost_cents: 90000 },
        ]),
      ])
    ).id;
    const lines = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.purchase_order_items where purchase_order_id = $1 order by position", [purchaseOrder]))).rows;
    await as(ownerId, "select public.purchase_receive($1, $2, $3, $4::jsonb, null, null)", [
      tenantId,
      purchaseOrder,
      key("rec"),
      JSON.stringify([
        { item_id: lines[0]!.id, received: 10 },
        { item_id: lines[1]!.id, received: 2 },
      ]),
    ]);
    // Cada celular entra com a sua série; o cabo não tem série.
    await as(ownerId, "select public.serial_register($1, $2, $3, null, $4::text[], $5, null)", [tenantId, key("series"), phone, [sn("A"), sn("B")], purchaseOrder]);
    await expectRefusal(as(ownerId, "select public.serial_register($1, $2, $3, null, $4::text[], $5, null)", [tenantId, key("series-cabo"), cable, ["CABO-1"], purchaseOrder]), "P0001", "does not track");
    expect(await balance(cable)).toEqual({ available: 10, physical: 10, in_stock_serials: 0 });
    expect(await balance(phone)).toEqual({ available: 2, physical: 2, in_stock_serials: 2 });

    // 2. Uma venda: 3 cabos (sem série) e os 2 celulares (com série), para a Rita.
    const sale = await sell([{ product_id: cable, quantity: 3 }, { product_id: phone, quantity: 2 }], [sn("A"), sn("B")], 3120, rita);
    expect(await balance(cable)).toEqual({ available: 7, physical: 7, in_stock_serials: 0 });
    expect(await balance(phone)).toEqual({ available: 0, physical: 0, in_stock_serials: 0 });
    expect(await unit(sn("B"))).toMatchObject({ status: "sold", source_ref: sale.saleNumber, customer_name: "Rita Cliente" });

    // 3. Rita devolve 1 celular (o B). A série só volta à venda depois que a peça voltou.
    const found = await asR<{ sale_id: string; items: Array<{ sale_item_id: string; product_id: string; returnable: number }> }>(operatorId, "select public.after_sales_find_sale($1, $2) as r", [
      tenantId,
      sale.saleNumber,
    ]);
    const phoneLine = found.items.find((i) => i.product_id === phone)!;
    const opened = await asR<{ case_id: string; difference: string }>(
      operatorId,
      "select public.after_sales_open_case($1, $2, $3, 'return', 'Arrependimento', 'Rita Cliente', $4::jsonb, '[]'::jsonb) as r",
      [tenantId, key("dev"), found.sale_id, JSON.stringify([{ sale_item_id: phoneLine.sale_item_id, quantity: 1 }])],
    );
    expect(Number(opened.difference)).toBe(-1500);
    const b = await unit(sn("B"));
    await expectRefusal(as(ownerId, "select public.serial_restock($1, $2, 'Devolução AT')", [tenantId, b.id]), "P0001", "return the unit to stock first"); // peça ainda não voltou
    await as(ownerId, "select public.after_sales_settle($1, $2, $3, 'pix')", [tenantId, opened.case_id, key("dev-pix")]);
    const caseItem = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.after_sales_case_items where case_id = $1", [opened.case_id]))).rows[0]!.id;
    await as(operatorId, "select public.after_sales_receive($1, $2, $3, $4::jsonb)", [tenantId, opened.case_id, key("dev-rec"), JSON.stringify([{ case_item_id: caseItem, quantity: 1 }])]);
    await as(operatorId, "select public.after_sales_inspect($1, $2, $3, null, $4::jsonb)", [tenantId, opened.case_id, key("dev-insp"), JSON.stringify([{ case_item_id: caseItem, apt: 1 }])]);
    expect(await balance(phone)).toEqual({ available: 1, physical: 1, in_stock_serials: 0 });
    // Operador não escolhe a série que volta; o dono escolhe a unidade devolvida.
    await expectRefusal(as(operatorId, "select public.serial_restock($1, $2, 'Devolução AT')", [tenantId, b.id]), "42501");
    await as(ownerId, "select public.serial_restock($1, $2, 'Devolução AT')", [tenantId, b.id]);
    expect(await balance(phone)).toEqual({ available: 1, physical: 1, in_stock_serials: 1 });
    // Só uma série volta para uma peça física: a A não pode voltar também.
    await expectRefusal(as(ownerId, "select public.serial_restock($1, $2, 'Indevido')", [tenantId, (await unit(sn("A"))).id]), "P0001", "return the unit to stock first");

    // 4. Rastreabilidade individual.
    expect(await unit(sn("A"))).toMatchObject({ status: "sold", source_ref: sale.saleNumber, customer_name: "Rita Cliente" });
    expect((await unit(sn("A"))).events.map((e) => e.kind)).toEqual(["received", "sold"]);
    expect(await unit(sn("B"))).toMatchObject({ status: "in_stock", source_ref: null, customer_name: null });
    expect((await unit(sn("B"))).events.map((e) => [e.kind, e.reference])).toEqual([
      ["received", expect.stringMatching(/^Pedido de compra #\d+$/)],
      ["sold", sale.saleNumber],
      ["returned", sale.saleNumber],
    ]);

    // 5. Cabos não foram afetados pela devolução do celular.
    expect(await balance(cable)).toEqual({ available: 7, physical: 7, in_stock_serials: 0 });

    // 6. O celular B é revendido para o Bruno; a série conta a história inteira.
    const resale = await sell([{ product_id: phone, quantity: 1 }], [sn("B")], 1500, bruno);
    expect(await unit(sn("B"))).toMatchObject({ status: "sold", source_ref: resale.saleNumber, customer_name: "Bruno Cliente" });
    expect((await unit(sn("B"))).events.map((e) => e.kind)).toEqual(["received", "sold", "returned", "sold"]);
    expect(await balance(phone)).toEqual({ available: 0, physical: 0, in_stock_serials: 0 });

    // 7. Histórico do estoque: cada movimento do celular aponta para o seu documento.
    const { rows: moves } = await withSuperuser((c) =>
      c.query<{ reason: string; delta: number; document: string | null }>(
        `select reason, delta, private.inventory_movement_document(reference_type, reference_id) as document
           from public.inventory_movements where product_id = $1 and reason <> 'opening_balance' order by created_at, id`,
        [phone],
      ),
    );
    expect(moves.map((m) => [m.reason, m.delta, m.document])).toEqual([
      ["purchase_receipt", 2, expect.stringMatching(/^Compra #\d+$/)],
      ["sale", -2, `Venda no PDV ${sale.saleNumber}`],
      ["after_sales_restock", 1, expect.stringMatching(/^Atendimento AT-\d{6}$/)],
      ["sale", -1, `Venda no PDV ${resale.saleNumber}`],
    ]);
  });
});
