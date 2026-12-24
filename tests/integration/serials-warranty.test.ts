/**
 * Extensão eletrônicos (JON-196): número de série e garantia.
 *
 * Aceite: rastrear a unidade vendida até o atendimento em garantia —
 * série entra com a compra, é vendida no PDV para um cliente, a consulta
 * mostra venda, cliente e prazo, e o atendimento troca a unidade.
 * Também: nunca mais séries que unidades físicas, a mesma unidade não é
 * vendida duas vezes (concorrência), série inválida desfaz a venda inteira,
 * reenvio não duplica, pendências do site, fora da garantia, isolamento e
 * permissões mínimas.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

/** Data de hoje em Brasília, a mesma de private.finance_today(): current_date segue o fuso da sessão (UTC no CI) e das 21h à meia-noite já é amanhã. */
const HOJE = "(now() at time zone 'America/Sao_Paulo')::date";

const runId = randomUUID().slice(0, 8);

async function expectCode(promise: Promise<unknown>, code: string, message?: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
  if (message) expect(err.message).toContain(message);
}

type Lookup = Array<{
  id: string;
  serial: string;
  status: string;
  source_ref: string | null;
  customer_name: string | null;
  warranty_until: string | null;
  in_warranty: boolean;
  replaces: string | null;
  replaced_by: string | null;
  events: Array<{ kind: string; reference: string | null }>;
  claims: Array<{ code: string; status: string; resolution: string | null }>;
}>;

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Número de série e garantia", { timeout: 90_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let otherTenant: string;
  let ownerId: string;
  let managerId: string;
  let operatorId: string;
  let otherOwner: string;
  let dryer: string;
  let v127: string;
  let v220: string;
  let cable: string;
  let session: string;
  let customer: string;
  let purchaseOrder: string;
  let firstSale: { saleId: string; saleNumber: string };

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const asR = async <T,>(userId: string, sql: string, params: unknown[] = []) => (await as<{ r: T }>(userId, sql, params)).rows[0]!.r;
  const key = (label: string) => `${label}-${runId}`;
  const sn = (n: number) => `SN220-${runId}-${n}`;

  async function stock(variantId: string | null, productId = dryer) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ available: number; physical: number }>(
        `select i.stock_quantity as available, coalesce((select sum(quantity) from public.stock_location_balances b where b.inventory_id = i.id), 0)::int as physical
           from public.product_inventory i where i.product_id = $1 and i.variant_id is not distinct from $2`,
        [productId, variantId],
      ),
    );
    return rows[0]!;
  }
  const register = (serials: string[], k: string, user = ownerId, variant = v220) =>
    asR<{ status_code: string; registered: number }>(user, "select public.serial_register($1, $2, $3, $4, $5::text[], $6, null) as r", [tenantId, k, dryer, variant, serials, purchaseOrder]);
  const lookup = (serial: string, user = operatorId) => asR<Lookup>(user, "select public.serial_lookup($1, $2) as r", [tenantId, serial]);
  const sell = (k: string, items: Array<{ product_id: string; variant_id: string | null; quantity: number }>, serials: unknown[], total: number, user = operatorId) =>
    asR<{ saleId: string; saleNumber: string; replayed: boolean; serials?: { assigned: number; duplicate: number } }>(
      user,
      "select public.pos_finalize_sale_serial($1, $2, $3, $4::jsonb, 'pix', null, $5, $6, null, null, $7::jsonb) as r",
      [tenantId, session, k, JSON.stringify(items), total, customer, JSON.stringify(serials)],
    );
  const salesCount = async () => (await withSuperuser((c) => c.query<{ n: number }>("select count(*)::int as n from public.pos_sales where tenant_id = $1", [tenantId]))).rows[0]!.n;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const user = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-sn-${runId}@fixtures.test`])).rows[0]!.id;
      ownerId = await user("owner");
      managerId = await user("manager");
      operatorId = await user("operator");
      otherOwner = await user("other");
      const tenant = async (slug: string, by: string) =>
        (await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ($1, $1, $2, 'active', now()) returning id", [`${slug}-${runId}`, by])).rows[0]!.id;
      tenantId = await tenant("serie", ownerId);
      otherTenant = await tenant("serie-b", otherOwner);
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5), ($1, $6, $7), ($8, $9, $3)", [
        tenantId, ownerId, fx.roleIds.OWNER, managerId, fx.roleIds.MANAGER, operatorId, fx.roleIds.OPERATOR, otherTenant, otherOwner,
      ]);
      await giveUnlimitedPlan(c, [tenantId, otherTenant]);
      dryer = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Secador', 'secador', 200, 'active') returning id", [tenantId])).rows[0]!.id;
      const opt = (await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Voltagem', 0) returning id", [tenantId, dryer])).rows[0]!.id;
      const variant = async (value: string, i: number) => {
        const val = (await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenantId, opt, value, i])).rows[0]!.id;
        const id = (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 200, array[$4]::uuid[], true) returning id", [tenantId, dryer, `SEC-${value}-${runId}`, val])).rows[0]!.id;
        await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 0)", [tenantId, dryer, id]);
        return id;
      };
      v127 = await variant("127", 0);
      v220 = await variant("220", 1);
      cable = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status, sku) values ($1, 'Cabo', 'cabo', 40, 'active', $2) returning id", [tenantId, `CABO-${runId}`])).rows[0]!.id;
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 10)", [tenantId, cable]);
      customer = (await c.query<{ id: string }>("insert into public.customers (tenant_id, name, phone) values ($1, 'Rita Cliente', '+5511988887777') returning id", [tenantId])).rows[0]!.id;
    });
    // Compra: 4 secadores 220 V chegam.
    const supplier = await asR<string>(ownerId, "select public.purchase_save_supplier($1, null, 'Distribuidora', null, null, null, null, true) as r", [tenantId]);
    purchaseOrder = (await asR<{ id: string }>(ownerId, "select public.purchase_order_create($1, $2, $3::jsonb, 0, null, null, null) as r", [tenantId, supplier, JSON.stringify([{ product_id: dryer, variant_id: v220, quantity: 4, unit_cost_cents: 11000 }])])).id;
    const item = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.purchase_order_items where purchase_order_id = $1", [purchaseOrder]))).rows[0]!.id;
    await as(ownerId, "select public.purchase_receive($1, $2, $3, $4::jsonb, null, null)", [tenantId, purchaseOrder, key("rec"), JSON.stringify([{ item_id: item, received: 4 }])]);
    session = (await as<{ id: string }>(operatorId, "select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
  });

  afterAll(async () => {
    await pool.end();
  });

  it("configuração por produto e entrada das séries limitada ao estoque físico", async () => {
    await expectCode(as(operatorId, "select public.serial_configure_product($1, $2, true, 12)", [tenantId, dryer]), "42501");
    await expectCode(as(otherOwner, "select public.serial_configure_product($1, $2, true, 12)", [tenantId, dryer]), "42501");
    await expectCode(as(ownerId, "select public.serial_configure_product($1, $2, true, 121)", [tenantId, dryer]), "22023");
    await expectCode(register([sn(1)], key("antes")), "P0001", "does not track");
    await as(managerId, "select public.serial_configure_product($1, $2, true, 12)", [tenantId, dryer]);

    await expectCode(register([sn(1)], key("op"), operatorId), "42501");
    await expectCode(register([sn(1), ` ${sn(1).toLowerCase()} `], key("rep")), "22023"); // repetida na lista (normalizada)
    await expectCode(register([sn(1)], key("var"), ownerId, null as unknown as string), "22023"); // produto com variação exige a variação
    expect(await register([sn(1), sn(2)], key("ent-1"))).toMatchObject({ status_code: "applied", registered: 2 });
    expect((await register([sn(1), sn(2)], key("ent-1"))).status_code).toBe("duplicate");
    await expectCode(register([sn(2)], key("ent-dup")), "P0001", "already registered");
    await expectCode(register([sn(3), sn(4), sn(5)], key("ent-mais")), "P0001", "more serial numbers than units");

    // Duas entradas ao mesmo tempo: 2 + 2 + 1 passaria das 4 unidades físicas; só uma entra.
    const results = await Promise.allSettled([register([sn(3), sn(4)], key("ent-a")), register([sn(5)], key("ent-b"))]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    if (results[1]!.status === "fulfilled") await register([sn(3)], key("ent-c"));
    const series = (await withSuperuser((c) => c.query<{ serial: string }>("select serial from public.product_serials where product_id = $1 order by serial", [dryer]))).rows.map((r) => r.serial);
    expect(series.length).toBe(4);
    expect((await lookup(sn(1)))[0]).toMatchObject({ status: "in_stock", events: [{ kind: "received", reference: expect.stringMatching(/^Pedido de compra #\d+$/) }] });
  });

  it("venda no PDV com a série na mesma transação; sem série ou série inválida desfaz a venda; reenvio não duplica", async () => {
    const before = await stock(v220);
    const count = await salesCount();
    const items = [{ product_id: dryer, variant_id: v220, quantity: 1 }, { product_id: cable, variant_id: null, quantity: 1 }];
    await expectCode(sell(randomUUID(), items, [], 240), "P0001", "serial numbers required");
    await expectCode(sell(randomUUID(), items, [{ product_id: dryer, variant_id: v220, serials: ["NAO-EXISTE-1"] }], 240), "P0001", "serial number not found");
    expect([await stock(v220), await salesCount()]).toEqual([before, count]); // nada baixou, nenhuma venda

    const k = randomUUID();
    const serials = [{ product_id: dryer, variant_id: v220, serials: [sn(1).toLowerCase()] }];
    const sale = await sell(k, items, serials, 240);
    expect(sale.serials).toEqual({ assigned: 1, duplicate: 0 });
    firstSale = sale;
    const replay = await sell(k, items, serials, 240);
    expect([replay.saleId, replay.replayed, replay.serials]).toEqual([firstSale.saleId, true, { assigned: 0, duplicate: 1 }]);
    expect((await stock(v220)).available).toBe(before.available - 1);

    // A mesma série numa nova venda: recusada, venda desfeita.
    await expectCode(sell(randomUUID(), [items[0]!], serials, 200), "P0001", "not available");
    expect((await stock(v220)).available).toBe(before.available - 1);
  });

  it("duas vendas simultâneas da mesma unidade: só uma passa e o estoque baixa uma vez", async () => {
    const before = (await stock(v220)).available;
    const one = [{ product_id: dryer, variant_id: v220, quantity: 1 }];
    const serial = [{ product_id: dryer, variant_id: v220, serials: [sn(2)] }];
    const results = await Promise.allSettled([sell(randomUUID(), one, serial, 200), sell(randomUUID(), one, serial, 200)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((await stock(v220)).available).toBe(before - 1);
  });

  it("consulta pela série: venda, cliente e prazo de 12 meses", async () => {
    const [unit] = await lookup(` ${sn(1).toLowerCase()} `);
    // Prazo contado da data de Brasília da venda (não da data UTC, que das 21h à meia-noite já é amanhã).
    const { rows } = await withSuperuser((c) => c.query<{ until: string }>(`select (${HOJE} + interval '12 months')::date::text as until`));
    expect(unit).toMatchObject({ status: "sold", source_ref: firstSale.saleNumber, customer_name: "Rita Cliente", in_warranty: true });
    expect(unit!.warranty_until).toBe(rows[0]!.until);
    expect(unit!.events.map((e) => e.kind)).toEqual(["received", "sold"]);
    // Outra loja não consulta; leitura direta também não vaza.
    await expectCode(as(otherOwner, "select public.serial_lookup($1, $2)", [tenantId, sn(1)]), "42501");
    expect((await as(otherOwner, "select id from public.product_serials where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
  });

  it("garantia: abre, diagnostica e troca a unidade; a nova herda o prazo e a original fica defeituosa", async () => {
    const [unit] = await lookup(sn(1));
    await expectCode(as(otherOwner, "select public.warranty_open($1, $2, $3, 'Não liga')", [tenantId, key("gar-x"), unit!.id]), "42501");
    const opened = await asR<{ claim_id: string; code: string; within_warranty: boolean; status_code: string }>(operatorId, "select public.warranty_open($1, $2, $3, 'Não liga') as r", [
      tenantId,
      key("gar-1"),
      unit!.id,
    ]);
    expect(opened).toMatchObject({ code: expect.stringMatching(/^GAR-\d{6}$/), within_warranty: true, status_code: "applied" });
    expect((await asR<{ status_code: string }>(operatorId, "select public.warranty_open($1, $2, $3, 'Não liga') as r", [tenantId, key("gar-1"), unit!.id])).status_code).toBe("duplicate");
    await expectCode(as(operatorId, "select public.warranty_open($1, $2, $3, 'De novo')", [tenantId, key("gar-2"), unit!.id]), "P0001", "open warranty claim");
    await as(operatorId, "select public.warranty_diagnose($1, $2, 'Motor queimado')", [tenantId, opened.claim_id]);

    const remaining = (await withSuperuser((c) => c.query<{ serial: string }>("select serial from public.product_serials where product_id = $1 and status = 'in_stock' order by serial limit 1", [dryer]))).rows[0]!.serial;
    const before = await stock(v220);
    await expectCode(as(operatorId, "select public.warranty_resolve($1, $2, 'replaced', $3, null)", [tenantId, opened.claim_id, sn(2)]), "P0001", "not available"); // já vendida
    const resolved = await asR<{ status_code: string; replacement: string }>(operatorId, "select public.warranty_resolve($1, $2, 'replaced', $3, null) as r", [tenantId, opened.claim_id, remaining]);
    expect(resolved).toEqual({ status: "resolved", resolution: "replaced", status_code: "applied", replacement: remaining });
    expect((await asR<{ status_code: string }>(operatorId, "select public.warranty_resolve($1, $2, 'repaired', null, null) as r", [tenantId, opened.claim_id])).status_code).toBe("duplicate");
    const after = await stock(v220);
    expect([after.available, after.physical]).toEqual([before.available - 1, before.physical - 1]);

    const [old] = await lookup(sn(1));
    const [replacement] = await lookup(remaining);
    expect(old).toMatchObject({ status: "defective", replaced_by: remaining, claims: [{ status: "resolved", resolution: "replaced" }] });
    expect(old!.events.map((e) => e.kind)).toEqual(["received", "sold", "warranty_opened", "diagnosed", "replaced_out"]);
    expect(replacement).toMatchObject({ status: "sold", replaces: sn(1), customer_name: "Rita Cliente", source_ref: firstSale.saleNumber, warranty_until: old!.warranty_until });

    // Defeituosa volta ao fornecedor; só defeituosa pode.
    await expectCode(as(managerId, "select public.serial_return_supplier($1, $2, null)", [tenantId, replacement!.id]), "P0001");
    expect((await asR<{ status: string }>(managerId, "select public.serial_return_supplier($1, $2, 'RMA 123') as r", [tenantId, old!.id])).status).toBe("returned_supplier");
    // Movimento de estoque da troca tem motivo próprio.
    const { rows } = await withSuperuser((c) => c.query<{ n: number }>("select count(*)::int as n from public.inventory_movements where product_id = $1 and reason = 'warranty_replacement'", [dryer]));
    expect(rows[0]!.n).toBe(1);
  });

  it("fora da garantia: não troca; recusa exige motivo", async () => {
    const [unit] = await lookup(sn(2));
    await withSuperuser((c) => c.query(`update public.product_serials set warranty_until = ${HOJE} - 1 where id = $1`, [unit!.id]));
    const opened = await asR<{ claim_id: string; within_warranty: boolean }>(operatorId, "select public.warranty_open($1, $2, $3, 'Tela quebrada') as r", [tenantId, key("gar-fora"), unit!.id]);
    expect(opened.within_warranty).toBe(false);
    await expectCode(as(operatorId, "select public.warranty_resolve($1, $2, 'replaced', 'X', null)", [tenantId, opened.claim_id]), "P0001", "out of warranty");
    await expectCode(as(operatorId, "select public.warranty_resolve($1, $2, 'rejected', null, ' ')", [tenantId, opened.claim_id]), "22023");
    expect((await asR<{ resolution: string }>(operatorId, `select public.warranty_resolve($1, $2, 'rejected', null, 'Garantia vencida em ' || ${HOJE}) as r`, [tenantId, opened.claim_id])).resolution).toBe("rejected");
  });

  it("venda do site sem série aparece nas pendências e recebe a série depois", async () => {
    // Uma unidade 220 V a mais chega para a venda do site.
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = stock_quantity + 1 where variant_id = $1", [v220]));
    await register([sn(9)], key("ent-site"));
    const order = await withSuperuser(async (c) => {
      const id = (await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, status, payment_status, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'PAID', 'APPROVED', 'Cliente Site', 'site@example.test', '11999999999', '{"zip":"01310100","street":"Rua","number":"1","neighborhood":"C","city":"SP","state":"SP"}', 200, 200) returning id`,
        [tenantId, `SN-${runId}`],
      )).rows[0]!.id;
      const item = (await c.query<{ id: string }>(
        "insert into public.order_items (tenant_id, order_id, product_id, product_name, product_slug, quantity, unit_price, subtotal, variant_id, variant_sku, variant_label, stock_reserved) values ($1, $2, $3, 'Secador', 'secador', 1, 200, 200, $4, 'SEC-220', 'Voltagem: 220', true) returning id",
        [tenantId, id, dryer, v220],
      )).rows[0]!.id;
      return { id, item };
    });
    const pending = await asR<Array<{ reference: string; item_id: string; assigned: number }>>(operatorId, "select public.serial_pending_sales($1) as r", [tenantId]);
    expect(pending.find((p) => p.reference === `SN-${runId}`)).toMatchObject({ item_id: order.item, assigned: 0 });
    await expectCode(as(otherOwner, "select public.serial_pending_sales($1)", [tenantId]), "42501");
    const assigned = await asR<{ assigned: number }>(operatorId, "select public.serial_assign_sale($1, 'site_order', $2, $3::jsonb) as r", [tenantId, order.id, JSON.stringify([{ item_id: order.item, serials: [sn(9)] }])]);
    expect(assigned.assigned).toBe(1);
    await expectCode(as(operatorId, "select public.serial_assign_sale($1, 'site_order', $2, $3::jsonb)", [tenantId, order.id, JSON.stringify([{ item_id: order.item, serials: [sn(3)] }])]), "P0001");
    const after = await asR<Array<{ reference: string }>>(operatorId, "select public.serial_pending_sales($1) as r", [tenantId]);
    expect(after.find((p) => p.reference === `SN-${runId}`)).toBeUndefined();
    expect((await lookup(sn(9)))[0]).toMatchObject({ status: "sold", customer_name: "Cliente Site", source_ref: `SN-${runId}` });
  });

  it("desligar o rastreio com séries ativas é recusado; produto sem rastreio vende como antes", async () => {
    await expectCode(as(ownerId, "select public.serial_configure_product($1, $2, false, 0)", [tenantId, dryer]), "P0001");
    const r = await sell(randomUUID(), [{ product_id: cable, variant_id: null, quantity: 1 }], [], 40);
    expect(r.serials).toBeUndefined();
  });

  it("item anterior ao controle por depósito (sem saldo por local) recebe séries pelo disponível", async () => {
    // Simula loja antiga: o cabo perde as linhas de saldo e o movimento de abertura.
    const available = (await withSuperuser((c) =>
      c.query<{ id: string; stock_quantity: number }>("select id, stock_quantity from public.product_inventory where product_id = $1", [cable]),
    )).rows[0]!;
    await withSuperuser(async (c) => {
      await c.query("delete from public.stock_location_balances where inventory_id = $1", [available.id]);
    });
    await as(ownerId, "select public.serial_configure_product($1, $2, true, 3)", [tenantId, cable]);
    const k = randomUUID();
    const r = await asR<{ registered: number; physical: number }>(ownerId, "select public.serial_register($1, $2, $3, null, $4::text[], null, null) as r", [
      tenantId,
      k,
      cable,
      [`CABO-${runId}-1`, `CABO-${runId}-2`],
    ]);
    expect([r.registered, r.physical]).toEqual([2, available.stock_quantity]);
  });
});
