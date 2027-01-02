/**
 * Inventário, reservas, perdas e transferências (JON-187).
 *
 * Aceite: 10 físicas e 2 reservadas → 8 disponíveis; contagem; avaria;
 * transferência de 3 para outro depósito com os dois lados conciliados;
 * repetir o movimento preserva o total; contagem concorrente com venda.
 * Também: o disponível é o que os canais publicam, explicação de cada
 * movimento, permissões, isolamento e bloqueio com ERP conectado.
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

type State = { physical: number; reserved: number; available: number; locations: Array<{ location_id: string; name: string; quantity: number; is_default: boolean }> };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Inventário: físico, reservado e disponível", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let operatorId: string;
  let productId: string;
  let variantId: string;
  let defaultLocation: string;
  let depotB: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const owner = <T,>(sql: string, params: unknown[] = []) => as<T>(ownerId, sql, params);
  const key = (label: string) => `${label}-${runId}`;

  async function state(): Promise<State> {
    return (await owner<{ r: State }>("select public.inventory_item_state($1, $2, $3) as r", [tenantId, productId, variantId])).rows[0]!.r;
  }
  const qty = (s: State, id: string) => s.locations.find((l) => l.location_id === id)?.quantity ?? 0;

  beforeAll(async () => {
    fx = await buildFixtures();
    ({ tenantId, ownerId, operatorId } = await withSuperuser(async (c) => {
      const o = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-inv-${runId}@fixtures.test`]);
      const op = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`operator-inv-${runId}@fixtures.test`]);
      const t = await c.query<{ id: string }>(
        "insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja inventário', $1, $2, 'active', now()) returning id",
        [`inventario-${runId}`, o.rows[0]!.id],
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
    ({ productId, variantId } = await withSuperuser(async (c) => {
      const p = await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Fone Bluetooth', 'fone', 199, 'active') returning id", [tenantId]);
      const opt = await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Cor', 0) returning id", [tenantId, p.rows[0]!.id]);
      const val = await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, 'Preto', 0) returning id", [
        tenantId,
        opt.rows[0]!.id,
      ]);
      const v = await c.query<{ id: string }>(
        "insert into public.product_variants (tenant_id, product_id, sku, barcode, price, option_value_ids, is_active) values ($1, $2, $3, $4, 199, $5::uuid[], true) returning id",
        [tenantId, p.rows[0]!.id, `FONE-PT-${runId}`, `789${runId.replace(/\D/g, "").padEnd(10, "1").slice(0, 10)}`, [val.rows[0]!.id]],
      );
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 10)", [tenantId, p.rows[0]!.id, v.rows[0]!.id]);
      return { productId: p.rows[0]!.id, variantId: v.rows[0]!.id };
    }));
  });

  afterAll(async () => {
    await pool.end();
  });

  it("10 físicas e 2 reservadas mostram 8 disponíveis; o disponível é o que os canais vendem", async () => {
    let s = await state();
    expect(s).toMatchObject({ physical: 10, reserved: 0, available: 10 });
    defaultLocation = s.locations.find((l) => l.is_default)!.location_id;
    expect(s.locations).toEqual([expect.objectContaining({ name: "Estoque central", quantity: 10 })]);

    const r = await owner<{ r: { status: string } }>("select public.inventory_reserve($1, $2, $3, $4, 2, 'Separado para cliente', 'PED-77') as r", [
      tenantId,
      key("res"),
      productId,
      variantId,
    ]);
    expect(r.rows[0]!.r.status).toBe("applied");
    s = await state();
    expect(s).toMatchObject({ physical: 10, reserved: 2, available: 8 });
    const { rows } = await withSuperuser((c) => c.query<{ q: number }>("select stock_quantity as q from public.product_inventory where variant_id = $1", [variantId]));
    expect(rows[0]!.q).toBe(8); // número publicado pelos canais e vendido no site/PDV

    // Repetir a reserva com a mesma chave não reserva de novo.
    expect((await owner<{ r: { status: string } }>("select public.inventory_reserve($1, $2, $3, $4, 2, 'Separado para cliente', 'PED-77') as r", [tenantId, key("res"), productId, variantId])).rows[0]!.r.status).toBe(
      "duplicate",
    );
    expect(await state()).toMatchObject({ reserved: 2, available: 8 });
    await expectCode(owner("select public.inventory_reserve($1, $2, $3, $4, 9, 'x', null)", [tenantId, key("res-big"), productId, variantId]), "P0001");
  });

  it("contagem, avaria, transferência de 3 e conciliação dos dois depósitos; repetir preserva o total", async () => {
    depotB = (await owner<{ id: string }>("select public.inventory_save_location($1, null, 'Depósito B', true) as id", [tenantId])).rows[0]!.id;

    // Contagem do central confere 10 (sem divergência).
    const countId = (await as<{ id: string }>(operatorId, "select public.inventory_count_start($1, $2, null) as id", [tenantId, defaultLocation])).rows[0]!.id;
    await as(operatorId, "select public.inventory_count_record($1, $2, $3, $4, 10, 'set')", [tenantId, countId, productId, variantId]);
    expect((await as<{ r: { divergences: number } }>(operatorId, "select public.inventory_count_submit($1, $2) as r", [tenantId, countId])).rows[0]!.r.divergences).toBe(0);
    await expectCode(as(operatorId, "select public.inventory_count_review($1, $2, $3, true)", [tenantId, key("rev-op"), countId]), "42501"); // operador conta, não aprova
    await owner("select public.inventory_count_review($1, $2, $3, true)", [tenantId, key("rev-1"), countId]);

    // Avaria de 1 no central.
    await owner("select public.inventory_write_off($1, $2, $3, $4, $5, 1, 'damage', 'Caixa amassada na entrega')", [tenantId, key("dmg"), productId, variantId, defaultLocation]);
    let s = await state();
    expect(s).toMatchObject({ physical: 9, reserved: 2, available: 7 });

    // Transferência de 3 do central para o B.
    const t = await owner<{ r: { status: string } }>("select public.inventory_transfer($1, $2, $3, $4, $5, $6, 3, 'Reposição da loja B') as r", [
      tenantId,
      key("tr"),
      productId,
      variantId,
      defaultLocation,
      depotB,
    ]);
    expect(t.rows[0]!.r.status).toBe("applied");
    s = await state();
    expect([qty(s, defaultLocation), qty(s, depotB)]).toEqual([6, 3]);
    expect(s).toMatchObject({ physical: 9, reserved: 2, available: 7 });

    // Repetir a mesma transferência (rede, clique duplo) preserva o total.
    const again = await owner<{ r: { status: string } }>("select public.inventory_transfer($1, $2, $3, $4, $5, $6, 3, 'Reposição da loja B') as r", [
      tenantId,
      key("tr"),
      productId,
      variantId,
      defaultLocation,
      depotB,
    ]);
    expect(again.rows[0]!.r.status).toBe("duplicate");
    s = await state();
    expect([qty(s, defaultLocation), qty(s, depotB), s.physical]).toEqual([6, 3, 9]);

    // Conciliação: saída e entrada da mesma operação somam zero.
    const { rows: moves } = await withSuperuser((c) =>
      c.query<{ reason: string; delta: number; location_id: string }>(
        "select reason, delta, location_id from public.inventory_movements where inventory_id = (select id from public.product_inventory where variant_id = $1) and reason like 'transfer%' order by delta",
        [variantId],
      ),
    );
    expect(moves).toEqual([
      { reason: "transfer_out", delta: -3, location_id: defaultLocation },
      { reason: "transfer_in", delta: 3, location_id: depotB },
    ]);
    await expectCode(
      owner("select public.inventory_transfer($1, $2, $3, $4, $5, $6, 4, null)", [tenantId, key("tr-big"), productId, variantId, depotB, defaultLocation]),
      "P0001",
    );
  });

  it("venda externa sai do físico (central primeiro) e cada mudança tem explicação", async () => {
    // Venda pelo caminho que site/PDV/canais usam: baixa direta no disponível.
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = stock_quantity - 1 where variant_id = $1", [variantId]));
    const s = await state();
    expect(s).toMatchObject({ physical: 8, reserved: 2, available: 6 });
    expect([qty(s, defaultLocation), qty(s, depotB)]).toEqual([5, 3]);
    const reasons = (await state() as unknown as { movements: Array<{ reason: string }> }).movements.map((m) => m.reason);
    expect(reasons).toEqual(expect.arrayContaining(["opening_balance", "reservation", "damage", "transfer_out", "transfer_in", "external"]));

    // Reserva consumida (a peça separada saiu): físico −2, disponível igual.
    const { rows } = await withSuperuser((c) => c.query<{ id: string }>("select id from public.stock_reservations where tenant_id = $1 and status = 'active'", [tenantId]));
    await owner("select public.inventory_close_reservation($1, $2, $3, 'consume')", [tenantId, key("consume"), rows[0]!.id]);
    expect(await state()).toMatchObject({ physical: 6, reserved: 0, available: 6 });
  });

  it("contagem concorrente com venda: a venda feita depois da contagem não se perde", async () => {
    const countId = (await owner<{ id: string }>("select public.inventory_count_start($1, $2, null) as id", [tenantId, defaultLocation])).rows[0]!.id;
    // Leitor: cada leitura soma 1. O central tem 3 (6 físicas − 3 no B); achou só 2.
    const found = (await owner<{ product_id: string; variant_id: string }>("select * from public.inventory_lookup_code($1, $2)", [tenantId, `FONE-PT-${runId}`.toLowerCase()])).rows;
    expect(found.map((r) => [r.product_id, r.variant_id])).toEqual([[productId, variantId]]);
    const first = await owner<{ r: { counted: number; system_at_count: number } }>("select public.inventory_count_record($1, $2, $3, $4, 1, 'add') as r", [tenantId, countId, productId, variantId]);
    expect(first.rows[0]!.r).toEqual({ line_id: expect.any(String), counted: 1, system_at_count: 3 });

    // Venda de 1 acontece enquanto a contagem está aberta.
    const sale = withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = stock_quantity - 1 where variant_id = $1", [variantId]));
    const scan = owner("select public.inventory_count_record($1, $2, $3, $4, 1, 'add')", [tenantId, countId, productId, variantId]);
    await Promise.all([sale, scan]);

    expect((await owner<{ r: { divergences: number } }>("select public.inventory_count_submit($1, $2) as r", [tenantId, countId])).rows[0]!.r.divergences).toBe(1);
    await owner("select public.inventory_count_review($1, $2, $3, true)", [tenantId, key("rev-2"), countId]);
    // Central: 3 − 1 (venda) − 1 (faltou na contagem: 2 contadas contra 3) = 1.
    const s = await state();
    expect(qty(s, defaultLocation)).toBe(1);
    expect(s).toMatchObject({ physical: 4, reserved: 0, available: 4 });
    expect((await owner<{ r: { status: string } }>("select public.inventory_count_review($1, $2, $3, true) as r", [tenantId, key("rev-2"), countId])).rows[0]!.r.status).toBe(
      "duplicate",
    );
  });

  it("isolamento, permissões e ERP conectado bloqueando operações locais", async () => {
    await expectCode(as(fx.userBOwner, "select public.inventory_item_state($1, $2, $3)", [tenantId, productId, variantId]), "42501");
    await expectCode(as(fx.userBOwner, "select public.inventory_transfer($1, $2, $3, $4, $5, $6, 1, null)", [tenantId, key("x"), productId, variantId, defaultLocation, depotB]), "42501");
    await expectCode(as(operatorId, "select public.inventory_write_off($1, $2, $3, $4, $5, 1, 'loss', 'x')", [tenantId, key("op-loss"), productId, variantId, defaultLocation]), "42501");
    expect((await as(fx.userBOwner, "select * from public.stock_location_balances where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    expect((await as(fx.userBOwner, "select * from public.inventory_movements where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select * from public.inventory_overview($1, '')", [tenantId])), "42501");

    const overview = await owner<{ physical: number; reserved: number; available: number }>("select * from public.inventory_overview($1, 'fone')", [tenantId]);
    expect(overview.rows).toEqual([expect.objectContaining({ physical: 4, reserved: 0, available: 4 })]);

    await withSuperuser((c) =>
      c.query(
        "insert into public.tenant_erp_settings (tenant_id, mode, erp_name, authorities) values ($1, 'connected', 'ERP', '{\"catalog\":\"vexo\",\"price\":\"vexo\",\"stock\":\"erp\",\"fiscal\":\"vexo\",\"finance\":\"vexo\"}')",
        [tenantId],
      ),
    );
    await expectCode(owner("select public.inventory_reserve($1, $2, $3, $4, 1, 'x', null)", [tenantId, key("erp"), productId, variantId]), "P0001");
    expect(await state()).toMatchObject({ available: 4 }); // leitura continua liberada
  });
});
