/**
 * Modos ERP principal (nativo) e ERP conectado (JON-185).
 *
 * Aceite: a mesma venda nos dois modos, inclusive com confirmação repetida
 * e fora de ordem; o saldo passa de 10 para 9 uma única vez. Trocar de modo
 * com divergência exige resolução explícita e fica no histórico.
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

const CONNECTED_STOCK = { catalog: "vexo", price: "vexo", stock: "erp", fiscal: "vexo", finance: "vexo" };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Modos ERP: nativo e conectado", { timeout: 60_000 }, () => {
  let fx: Fixtures;

  async function newStore(label: string) {
    return withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-erp-${label}-${runId}@fixtures.test`]);
      const manager = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`manager-erp-${label}-${runId}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>(
        `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at)
         values ($1, $2, $3, 'active', now()) returning id`,
        [`Loja ERP ${label}`, `erp-${label}-${runId}`, owner.rows[0]!.id],
      );
      const tenantId = tenant.rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [
        tenantId,
        owner.rows[0]!.id,
        fx.roleIds.OWNER,
        manager.rows[0]!.id,
        fx.roleIds.MANAGER,
      ]);
      await giveUnlimitedPlan(c, [tenantId]);
      const p = await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Garrafa 500 ml', 'garrafa', 49.9, 'active') returning id", [
        tenantId,
      ]);
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, 10)", [tenantId, p.rows[0]!.id]);
      return { tenantId, ownerId: owner.rows[0]!.id, managerId: manager.rows[0]!.id, productId: p.rows[0]!.id };
    });
  }
  type Store = Awaited<ReturnType<typeof newStore>>;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const service = <T,>(sql: string, params: unknown[] = []) =>
    asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });

  async function stock(s: Store) {
    const { rows } = await withSuperuser((c) => c.query<{ q: number }>("select stock_quantity as q from public.product_inventory where product_id = $1", [s.productId]));
    return rows[0]!.q;
  }
  /** A mesma venda nos dois modos: 1 unidade no PDV. */
  const sessions = new Map<string, string>();
  async function sellOne(s: Store) {
    if (!sessions.has(s.tenantId)) {
      const session = await as<{ id: string }>(s.ownerId, "select public.pos_open_cash_session($1, 0) as id", [s.tenantId]);
      sessions.set(s.tenantId, session.rows[0]!.id);
    }
    await as(s.ownerId, "select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 49.9)", [
      s.tenantId,
      sessions.get(s.tenantId),
      randomUUID(),
      JSON.stringify([{ product_id: s.productId, quantity: 1 }]),
    ]);
  }
  const confirm = (s: Store, balance: number, version: number, absorbed: string[]) =>
    service<{ r: { status: string; stock_quantity: number } }>("select public.erp_confirm_stock($1, $2, null, $3, $4, $5::uuid[]) as r", [
      s.tenantId,
      s.productId,
      balance,
      version,
      absorbed,
    ]).then((r) => r.rows[0]!.r);
  const pending = (s: Store) =>
    service<{ id: string; delta: number }>("select * from public.erp_pending_stock_events($1, 100)", [s.tenantId]).then((r) => r.rows);
  const settings = (s: Store, userId = s.ownerId) =>
    as<{ r: { mode: string; authorities: Record<string, string>; erp_name: string | null } }>(userId, "select public.erp_get_settings($1) as r", [s.tenantId]).then((r) => r.rows[0]!.r);

  beforeAll(async () => {
    fx = await buildFixtures();
  });
  afterAll(async () => {
    await pool.end();
  });

  it("modo nativo (padrão): VEXO controla tudo; venda baixa 10→9 uma vez e nada vai para o ERP", async () => {
    const s = await newStore("nativo");
    expect(await settings(s)).toMatchObject({ mode: "native", authorities: { catalog: "vexo", price: "vexo", stock: "vexo", fiscal: "vexo", finance: "vexo" } });
    await sellOne(s);
    expect(await stock(s)).toBe(9);
    expect(await pending(s)).toHaveLength(0);
    await expectCode(confirm(s, 10, 1, []), "P0001"); // ERP não manda no estoque nativo
    expect(await stock(s)).toBe(9);
  });

  it("modo conectado: a venda vai ao ERP; confirmações repetidas e fora de ordem não baixam de novo", async () => {
    const s = await newStore("conectado");
    await service("select public.erp_stage_stock_baseline($1, $2::jsonb)", [s.tenantId, JSON.stringify([{ product_id: s.productId, variant_id: null, erp_balance: 10 }])]);
    const preview = await as<{ r: { divergences: unknown[]; stock_authority_changes: boolean } }>(s.ownerId, "select public.erp_preview_mode_change($1, 'connected', $2::jsonb) as r", [
      s.tenantId,
      JSON.stringify(CONNECTED_STOCK),
    ]);
    expect(preview.rows[0]!.r).toMatchObject({ divergences: [], stock_authority_changes: true });
    await as(s.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP Exemplo', null)", [s.tenantId, JSON.stringify(CONNECTED_STOCK)]);
    expect(await settings(s)).toMatchObject({ mode: "connected", erp_name: "ERP Exemplo", authorities: CONNECTED_STOCK });

    await sellOne(s);
    expect(await stock(s)).toBe(9); // baixa local imediata: não vende o que não existe
    const events = await pending(s);
    expect(events).toEqual([expect.objectContaining({ delta: -1 })]);
    const saleEvent = events[0]!.id;

    // Fora de ordem: o retrato v2 (já com a venda) chega antes do v1.
    expect(await confirm(s, 9, 2, [saleEvent])).toMatchObject({ status: "applied", stock_quantity: 9 });
    expect(await confirm(s, 10, 1, [])).toMatchObject({ status: "stale", stock_quantity: 9 });
    // Repetida.
    expect(await confirm(s, 9, 2, [saleEvent])).toMatchObject({ status: "stale", stock_quantity: 9 });
    expect(await stock(s)).toBe(9);
    expect(await pending(s)).toHaveLength(0);

    // ERP ainda sem a venda (v3 sem absorver): mantém 9, não "desfaz" a baixa.
    await sellOne(s);
    expect(await stock(s)).toBe(8);
    const [second] = await pending(s);
    expect(await confirm(s, 9, 3, [])).toMatchObject({ status: "applied", stock_quantity: 8 });
    // ERP recebeu 5 unidades e absorveu a venda: 9 - 1 + 5 = 13.
    expect(await confirm(s, 13, 4, [second!.id])).toMatchObject({ status: "applied", stock_quantity: 13 });
    expect(await pending(s)).toHaveLength(0); // aplicar a confirmação não vira evento novo
  });

  it("troca com divergência exige resolução explícita e fica no histórico", async () => {
    const s = await newStore("troca");
    // Sem saldo de partida do ERP: divergência.
    await expectCode(as(s.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP X', null)", [s.tenantId, JSON.stringify(CONNECTED_STOCK)]), "P0001");
    // ERP diz 7, VEXO tem 10.
    await service("select public.erp_stage_stock_baseline($1, $2::jsonb)", [s.tenantId, JSON.stringify([{ product_id: s.productId, variant_id: null, erp_balance: 7 }])]);
    const preview = await as<{ r: { divergences: Array<{ vexo_quantity: number; erp_quantity: number; reason: string }> } }>(
      s.ownerId,
      "select public.erp_preview_mode_change($1, 'connected', $2::jsonb) as r",
      [s.tenantId, JSON.stringify(CONNECTED_STOCK)],
    );
    expect(preview.rows[0]!.r.divergences).toEqual([expect.objectContaining({ vexo_quantity: 10, erp_quantity: 7, reason: "different_balance" })]);
    await expectCode(as(s.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP X', null)", [s.tenantId, JSON.stringify(CONNECTED_STOCK)]), "P0001");
    await expectCode(as(s.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP X', 'whatever')", [s.tenantId, JSON.stringify(CONNECTED_STOCK)]), "22023");
    await as(s.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP X', 'use_erp')", [s.tenantId, JSON.stringify(CONNECTED_STOCK)]);
    expect(await stock(s)).toBe(7);
    expect(await pending(s)).toHaveLength(0); // a resolução não vira venda

    // Volta para o nativo com venda não confirmada pelo ERP: precisa decidir.
    await sellOne(s);
    expect(await stock(s)).toBe(6);
    await expectCode(as(s.ownerId, "select public.erp_change_mode($1, 'native', '{}'::jsonb, null, null)", [s.tenantId]), "P0001");
    await as(s.ownerId, "select public.erp_change_mode($1, 'native', '{}'::jsonb, null, 'keep_vexo')", [s.tenantId]);
    expect(await stock(s)).toBe(6);
    expect(await settings(s)).toMatchObject({ mode: "native", erp_name: null });
    expect(await pending(s)).toHaveLength(0);

    const history = await as<{ from_mode: string; to_mode: string; divergences: number; resolution: string | null }>(
      s.ownerId,
      "select from_mode, to_mode, divergences, resolution from public.tenant_erp_mode_changes where tenant_id = $1 order by created_at",
      [s.tenantId],
    );
    expect(history.rows).toEqual([
      { from_mode: "native", to_mode: "connected", divergences: 1, resolution: "use_erp" },
      { from_mode: "connected", to_mode: "native", divergences: 1, resolution: "keep_vexo" },
    ]);
    const audit = await withSuperuser((c) => c.query("select 1 from public.audit_logs where tenant_id = $1 and action = 'ERP_MODE_CHANGED'", [s.tenantId]));
    expect(audit.rows).toHaveLength(2);
  });

  it("modo conectado sem ERP nomeado ou sem dado no ERP é recusado", async () => {
    const s = await newStore("invalido");
    await service("select public.erp_stage_stock_baseline($1, $2::jsonb)", [s.tenantId, JSON.stringify([{ product_id: s.productId, variant_id: null, erp_balance: 10 }])]);
    await expectCode(as(s.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, null, null)", [s.tenantId, JSON.stringify(CONNECTED_STOCK)]), "23514");
    await expectCode(as(s.ownerId, "select public.erp_change_mode($1, 'connected', '{}'::jsonb, 'ERP', null)", [s.tenantId]), "23514");
  });

  it("permissões e isolamento: gerente só vê; outra loja não vê nem troca; anon e cliente sem acesso", async () => {
    const s = await newStore("perm");
    expect(await settings(s, s.managerId)).toMatchObject({ mode: "native" });
    await expectCode(as(s.managerId, "select public.erp_change_mode($1, 'native', '{}'::jsonb, null, null)", [s.tenantId]), "42501");
    await expectCode(as(fx.userBOwner, "select public.erp_get_settings($1)", [s.tenantId]), "42501");
    await expectCode(as(fx.userBOwner, "select public.erp_preview_mode_change($1, 'connected', '{}'::jsonb)", [s.tenantId]), "42501");
    await expectCode(as(fx.userBOwner, "select public.erp_confirm_stock($1, $2, null, 1, 1, '{}')", [s.tenantId, s.productId]), "42501");
    await expectCode(as(fx.userBOwner, "select * from public.erp_pending_stock_events($1, 10)", [s.tenantId]), "42501");
    await expectCode(
      asActor({ role: "anon" }, (c) => c.query("select public.erp_get_settings($1)", [s.tenantId])),
      "42501",
    );
    const { rows } = await as(fx.userBOwner, "select * from public.tenant_erp_mode_changes where tenant_id = $1", [s.tenantId]);
    expect(rows).toHaveLength(0);
  });

  it("confirmações concorrentes da mesma versão aplicam uma vez", async () => {
    const s = await newStore("concorrencia");
    await service("select public.erp_stage_stock_baseline($1, $2::jsonb)", [s.tenantId, JSON.stringify([{ product_id: s.productId, variant_id: null, erp_balance: 10 }])]);
    await as(s.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'ERP Y', null)", [s.tenantId, JSON.stringify(CONNECTED_STOCK)]);
    await sellOne(s);
    const [sale] = await pending(s);
    const results = await Promise.all([1, 2, 3, 4].map(() => confirm(s, 9, 1, [sale!.id])));
    expect(results.filter((r) => r.status === "applied")).toHaveLength(1);
    expect(results.filter((r) => r.status === "stale")).toHaveLength(3);
    expect(await stock(s)).toBe(9);
  });
});
