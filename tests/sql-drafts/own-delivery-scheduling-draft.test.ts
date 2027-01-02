/**
 * JON-266 F-1b — rascunho `supabase/migrations/20270102141000_own_delivery_scheduling.sql` (agendamento da entrega própria) exercitado num banco
 * descartável, SOBRE o rascunho da F-1a (o agendamento redefine `apply_shipping_to_order` a partir dele).
 *
 * Cada teste abre uma transação, aplica os dois arquivos como superusuário, age como `authenticated` / `anon` / `service_role`
 * (o mesmo `SET ROLE` do PostgREST) e desfaz tudo no fim.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, slotKey, validateScheduleChoice, type DeliveryScheduleConfig } from "@/features/shipping/delivery-schedule";
import { expectPgError, holdDraftDdl, pool, withSuperuser } from "../integration/helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "../integration/helpers/fixtures";

const ZONES = readFileSync("supabase/migrations/20270102140000_own_delivery_zones.sql", "utf8");
const DRAFT = readFileSync("supabase/migrations/20270102141000_own_delivery_scheduling.sql", "utf8");

type Actor = { role: "authenticated"; userId: string } | { role: "anon" } | { role: "service_role" };
type As = (actor: Actor) => Promise<void>;

async function session<T>(fn: (c: PoolClient, as: As) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    await client.query(ZONES);
    await client.query(DRAFT);
    const as: As = async (actor) => {
      await client.query("reset role");
      await client.query(`set local role ${actor.role}`);
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(actor.role === "authenticated" ? { role: "authenticated", sub: actor.userId } : { role: actor.role })]);
    };
    return await fn(client, as);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

/** Erro esperado dentro de uma transação que continua: usa um savepoint para não abortar o resto do teste. */
async function fails(c: PoolClient, sql: string, values: unknown[] = []) {
  await c.query("savepoint expect_fail");
  try {
    return (await expectPgError(c.query(sql, values))) as Error & { code?: string };
  } finally {
    await c.query("rollback to savepoint expect_fail");
  }
}

const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
const zone = { name: "Centro", price: 8, estimatedDays: 1, minOrder: null, freeAbove: null, zipRanges: [{ from: 1000000, to: 1999999 }], neighborhoods: [], city: null, state: null, active: true };

const config = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  leadHours: 2,
  maxDaysAhead: 7,
  weekdays: [0, 1, 2, 3, 4, 5, 6],
  slots: [
    { id: "manha", start: "09:00", end: "12:00", capacity: 2 },
    { id: "tarde", start: "13:00", end: "18:00", capacity: null },
  ],
  ...over,
});

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("F-1b: agendamento da entrega própria (rascunho)", { timeout: 90_000 }, () => {
  let fx: Fixtures;
  let releaseDdl: () => Promise<void>;
  let userSupport: string;

  beforeAll(async () => {
    releaseDdl = await holdDraftDdl();
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      await giveUnlimitedPlan(c, [fx.tenantA, fx.tenantB]);
      const { rows } = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`f1b-support-${randomUUID().slice(0, 8)}@fixtures.test`]);
      userSupport = rows[0]!.id;
      await c.query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT')", [userSupport]);
    });
  });
  afterAll(async () => {
    await releaseDdl();
    await pool.end();
  });

  const saveCfg = (c: PoolClient, tenantId: string, cfg: unknown, reason: string | null = null) =>
    c.query<{ r: { config: Record<string, unknown>; byMaster: boolean } }>("select public.save_own_delivery_schedule($1, $2::jsonb, $3) as r", [tenantId, JSON.stringify(cfg), reason]);
  const today = async (c: PoolClient) => (await c.query<{ d: string }>("select to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM-DD') as d")).rows[0]!.d;

  /** Loja A com zona, agendamento ligado e um pedido com o endereço (mais as escolhas) congelado. */
  async function setup(c: PoolClient, as: As, cfg: unknown = config()) {
    await as({ role: "authenticated", userId: fx.userAOwner });
    await c.query("select public.save_own_delivery_zones($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify([zone])]);
    await saveCfg(c, fx.tenantA, cfg);
    await as({ role: "service_role" });
    const method = await c.query<{ id: string }>(
      "insert into public.shipping_methods (tenant_id, name, price, status, estimated_days, type) values ($1, 'Motoboy', 0, 'active', 3, 'own_delivery') on conflict (tenant_id, type) where type in ('own_delivery', 'pickup') do update set status = 'active' returning id",
      [fx.tenantA],
    );
    return method.rows[0]!.id;
  }
  async function order(c: PoolClient, address: Record<string, string>) {
    const r = await c.query<{ id: string }>(
      `insert into public.orders (tenant_id, order_number, status, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
       values ($1, $2, 'PENDING', 'Cliente', 'cliente@example.com', '11912345678', $3, 100, 100) returning id`,
      [fx.tenantA, `F1B${randomUUID().slice(0, 10)}`, address],
    );
    return r.rows[0]!.id;
  }
  const apply = (c: PoolClient, orderId: string, methodId: string, price = 8) => c.query("select public.apply_shipping_to_order($1, $2, $3, $4)", [fx.tenantA, orderId, methodId, price]);
  const sched = (date: string, slot: string) => ({ ...ADDRESS, scheduledDate: date, scheduledSlot: slot });

  describe("quem grava a configuração da loja", () => {
    it("o dono e o administrador gravam; gerente, dono de outra loja, suporte, quem é de fora e anônimo não", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await saveCfg(c, fx.tenantA, config())).rows[0]!.r.byMaster).toBe(false);
        await as({ role: "authenticated", userId: fx.userAAdmin });
        await saveCfg(c, fx.tenantA, config({ leadHours: 4 }));
        for (const [name, userId] of [["gerente", fx.userAManager], ["dono da B", fx.userBOwner], ["suporte", userSupport], ["de fora", fx.userOutsider]] as const) {
          await as({ role: "authenticated", userId });
          expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, 'motivo qualquer')", [fx.tenantA, JSON.stringify(config())])).code, name).toBe("42501");
        }
        await as({ role: "anon" });
        expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config())])).code).toBe("42501");
      });
    });

    it("o MASTER grava com a própria sessão, só com motivo; auditoria `master` com motivo, antes e depois e sem dado de cliente", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await saveCfg(c, fx.tenantA, config({ leadHours: 2 }));
        await as({ role: "authenticated", userId: fx.userMaster });
        expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config())])).message).toMatch(/reason required/);
        const res = await saveCfg(c, fx.tenantA, config({ leadHours: 5 }), "Lojista pediu ajuste pelo suporte");
        expect(res.rows[0]!.r.byMaster).toBe(true);
        await as({ role: "service_role" });
        const { rows } = await c.query<{ actor_type: string; actor_user_id: string; reason: string; before: { leadHours: number }; after: { leadHours: number } }>(
          "select actor_type, actor_user_id, reason, before, after from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_SCHEDULE_UPDATED' order by created_at desc, id desc",
          [fx.tenantA],
        );
        const master = rows.find((r) => r.actor_type === "master")!;
        expect(master.actor_user_id).toBe(fx.userMaster);
        expect(master.reason).toBe("Lojista pediu ajuste pelo suporte");
        expect([master.before.leadHours, master.after.leadHours]).toEqual([2, 5]);
        expect(JSON.stringify([master.before, master.after])).not.toMatch(/email|phone|customer|cpf|address/i);
      });
    });

    it("plano sem a chave: recusado; salvar sem mudar nada não gera registro; a loja B não enxerga a configuração da A (RLS)", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await saveCfg(c, fx.tenantA, config());
        await saveCfg(c, fx.tenantA, config());
        await as({ role: "service_role" });
        expect((await c.query("select 1 from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_SCHEDULE_UPDATED'", [fx.tenantA])).rowCount).toBe(1);

        await as({ role: "authenticated", userId: fx.userBOwner });
        expect((await c.query("select 1 from public.own_delivery_schedule where tenant_id = $1", [fx.tenantA])).rowCount).toBe(0);
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await c.query("select 1 from public.own_delivery_schedule where tenant_id = $1", [fx.tenantA])).rowCount).toBe(1);
        await as({ role: "anon" });
        expect((await fails(c, "select * from public.own_delivery_schedule")).code).toBe("42501");

        await as({ role: "service_role" });
        await c.query("delete from public.plan_features where feature_id = (select id from public.features where key = 'own_delivery_scheduling')");
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config())])).message).toMatch(/feature disabled/);
      });
    });
  });

  describe("configuração inválida e tetos da plataforma", () => {
    it("recusa faixa fora do formato, invertida, sobreposta, id repetido, capacidade e dias inválidos", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        const call = (cfg: unknown) => fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(cfg)]);
        const slot = (id: string, start: string, end: string, capacity: number | null = null) => ({ id, start, end, capacity });
        expect((await call(config({ slots: [] }))).message).toMatch(/invalid schedule: slot count/);
        expect((await call(config({ slots: [slot("a", "9:00", "12:00")] }))).message).toMatch(/slot time/);
        expect((await call(config({ slots: [slot("a", "12:00", "12:00")] }))).message).toMatch(/slot time/);
        expect((await call(config({ slots: [slot("a", "09:00", "12:00"), slot("b", "11:59", "15:00")] }))).message).toMatch(/slots overlap/);
        expect((await call(config({ slots: [slot("a", "09:00", "10:00"), slot("a", "11:00", "12:00")] }))).message).toMatch(/slot id/);
        expect((await call(config({ slots: [slot("A b", "09:00", "10:00")] }))).message).toMatch(/slot id/);
        expect((await call(config({ slots: [slot("a", "09:00", "10:00", 0)] }))).message).toMatch(/capacity/);
        expect((await call(config({ weekdays: [] }))).message).toMatch(/weekdays/);
        expect((await call(config({ weekdays: [1, 1] }))).message).toMatch(/weekdays/);
        expect((await call(config({ weekdays: [7] }))).message).toMatch(/weekdays/);
        expect((await call(config({ maxDaysAhead: 0 }))).message).toMatch(/days ahead/);
        expect((await call(config({ leadHours: -1 }))).message).toMatch(/lead/);
        // Faixas que se tocam no limite (12:00 = 12:00) não se sobrepõem.
        await saveCfg(c, fx.tenantA, config({ slots: [slot("a", "09:00", "12:00"), slot("b", "12:00", "15:00")] }));
      });
    });

    it("o lojista não passa dos tetos; o MASTER muda os tetos e os padrões (só ele, com motivo e auditoria sem loja)", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config({ maxDaysAhead: 31 }))])).message).toMatch(/days ahead/);
        const limits = (await c.query<{ m: number; slots: number }>("select max_days_ahead as m, max_slots as slots from public.own_delivery_platform_limits")).rows[0]!;
        expect(limits).toEqual({ m: 30, slots: 8 });

        const values = { maxDaysAhead: 14, maxSlots: 3, maxCapacity: 50, maxLeadHours: 24, defaultLeadHours: 3, defaultMaxDaysAhead: 5, defaultWeekdays: [1, 2, 3, 4, 5], suggestedSlots: [{ start: "08:00", end: "12:00" }] };
        const set = (v: unknown, reason: string | null) => c.query("select public.save_own_delivery_platform_limits($1::jsonb, $2)", [JSON.stringify(v), reason]);
        const refused = (v: unknown, reason: string | null) => fails(c, "select public.save_own_delivery_platform_limits($1::jsonb, $2)", [JSON.stringify(v), reason]);
        expect((await refused(values, "motivo valido")).code, "lojista").toBe("42501");
        await as({ role: "authenticated", userId: userSupport });
        expect((await refused(values, "motivo valido")).code, "suporte").toBe("42501");
        await as({ role: "anon" });
        expect((await refused(values, "motivo valido")).code, "anon").toBe("42501");

        await as({ role: "authenticated", userId: fx.userMaster });
        expect((await refused(values, null)).message).toMatch(/reason required/);
        expect((await refused({ ...values, maxDaysAhead: 91 }, "motivo valido")).message).toMatch(/invalid limits/);
        expect((await refused({ ...values, defaultLeadHours: 25 }, "motivo valido")).message).toMatch(/invalid limits/);
        expect((await refused({ ...values, defaultMaxDaysAhead: 15 }, "motivo valido")).message).toMatch(/invalid limits/);
        expect((await refused({ ...values, suggestedSlots: Array.from({ length: 4 }, (_, i) => ({ start: `0${i + 1}:00`, end: `0${i + 1}:30` })) }, "motivo valido")).message).toMatch(/invalid limits/);
        await set(values, "Padrão do piloto de entregas");

        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config({ maxDaysAhead: 15 }))])).message).toMatch(/days ahead/);
        expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config({ leadHours: 25 }))])).message).toMatch(/lead/);
        expect((await fails(c, "select public.save_own_delivery_schedule($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config({ slots: [{ id: "a", start: "09:00", end: "10:00", capacity: 51 }] }))])).message).toMatch(/capacity/);
        await saveCfg(c, fx.tenantA, config({ maxDaysAhead: 14, slots: [{ id: "a", start: "09:00", end: "10:00", capacity: 50 }] }));
        // Os padrões ficam legíveis para o painel de qualquer lojista logado.
        expect((await c.query<{ s: unknown }>("select suggested_slots as s from public.own_delivery_platform_limits")).rows[0]!.s).toEqual([{ start: "08:00", end: "12:00" }]);

        await as({ role: "service_role" });
        const { rows } = await c.query<{ tenant_id: string | null; actor_type: string; reason: string; before: { maxDaysAhead: number }; after: { maxDaysAhead: number } }>(
          "select tenant_id, actor_type, reason, before, after from public.audit_logs where action = 'OWN_DELIVERY_PLATFORM_LIMITS_UPDATED'",
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ tenant_id: null, actor_type: "master", reason: "Padrão do piloto de entregas" });
        expect([rows[0]!.before.maxDaysAhead, rows[0]!.after.maxDaysAhead]).toEqual([30, 14]);
      });
    });
  });

  describe("o portão do checkout (apply_shipping_to_order)", () => {
    it("com a loja agendando, exige dia e faixa; com a escolha boa grava nas colunas e tira as chaves do endereço", async () => {
      await session(async (c, as) => {
        const methodId = await setup(c, as);
        const day = addDays(await today(c), 2);
        const semEscolha = await order(c, ADDRESS);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, semEscolha, methodId])).message).toMatch(/delivery schedule required/);
        const soDia = await order(c, { ...ADDRESS, scheduledDate: day });
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, soDia, methodId])).message).toMatch(/delivery schedule required/);

        const ok = await order(c, sched(day, "tarde"));
        await apply(c, ok, methodId);
        const row = (await c.query<{ delivery_date: Date; delivery_slot_id: string; start: string; end: string; shipping_address: Record<string, string>; shipping_zone_name: string }>(
          "select delivery_date, delivery_slot_id, to_char(delivery_slot_start, 'HH24:MI') as start, to_char(delivery_slot_end, 'HH24:MI') as end, shipping_address, shipping_zone_name from public.orders where id = $1", [ok])).rows[0]!;
        expect(row.delivery_slot_id).toBe("tarde");
        expect([row.start, row.end]).toEqual(["13:00", "18:00"]);
        expect(row.delivery_date.toISOString().slice(0, 10)).toBe(day);
        expect(row.shipping_zone_name).toBe("Centro");
        expect(Object.keys(row.shipping_address)).not.toContain("scheduledDate");
        expect(Object.keys(row.shipping_address)).not.toContain("scheduledSlot");
        expect(row.shipping_address.zip).toBe("01310100");
      });
    });

    it("recusa com o motivo: data inválida, fora da janela, dia não atendido, faixa inexistente, já passou, perto demais", async () => {
      await session(async (c, as) => {
        const d = await today(c);
        const methodId = await setup(c, as, config({ weekdays: [0, 1, 2, 3, 4, 5, 6], leadHours: 72, maxDaysAhead: 7, slots: [{ id: "cedo", start: "00:00", end: "00:01", capacity: null }, { id: "noite", start: "23:58", end: "23:59", capacity: null }, { id: "dia", start: "09:00", end: "12:00", capacity: null }] }));
        const refuse = async (date: string, slot: string) => {
          const o = await order(c, sched(date, slot));
          return (await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, o, methodId])).message;
        };
        expect(await refuse("2027-1-5", "dia")).toMatch(/bad date/);
        expect(await refuse("2027-02-30", "dia")).toMatch(/bad date/);
        expect(await refuse("nao-e-data", "dia")).toMatch(/bad date/);
        expect(await refuse(addDays(d, -1), "dia")).toMatch(/out of window/);
        expect(await refuse(addDays(d, 8), "dia")).toMatch(/out of window/);
        expect(await refuse(addDays(d, 3), "nao-existe")).toMatch(/slot unknown/);
        expect(await refuse(d, "cedo")).toMatch(/slot past/);
        expect(await refuse(d, "noite")).toMatch(/slot too soon/);
        // Antecedência de 72 h: a faixa de daqui a 2 dias ainda é cedo; a de 4 dias (fora da janela de 7? não: dentro) vale.
        expect(await refuse(addDays(d, 2), "dia")).toMatch(/slot too soon/);
      });
    });

    it("dia da semana não atendido é recusado (mesma regra da vitrine)", async () => {
      await session(async (c, as) => {
        const d = addDays(await today(c), 3);
        const weekday = (await c.query<{ w: number }>("select extract(dow from $1::date)::int as w", [d])).rows[0]!.w;
        const methodId = await setup(c, as, config({ weekdays: [0, 1, 2, 3, 4, 5, 6].filter((w) => w !== weekday) }));
        const o = await order(c, sched(d, "tarde"));
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, o, methodId])).message).toMatch(/day not served/);
      });
    });

    it("lotação: a faixa com limite 2 aceita 2 pedidos e recusa o 3º; pedido cancelado libera a vaga; faixa sem limite nunca lota; outro dia e outra faixa seguem livres", async () => {
      await session(async (c, as) => {
        const methodId = await setup(c, as);
        const day = addDays(await today(c), 2);
        const a = await order(c, sched(day, "manha"));
        const b = await order(c, sched(day, "manha"));
        const third = await order(c, sched(day, "manha"));
        await apply(c, a, methodId);
        await apply(c, b, methodId);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, third, methodId])).message).toMatch(/slot full/);
        // Reaplicar o mesmo pedido não conta duas vezes contra si mesmo.
        await apply(c, a, methodId);

        await c.query("update public.orders set status = 'CANCELLED' where id = $1", [b]);
        await apply(c, third, methodId);

        const other = await order(c, sched(addDays(day, 1), "manha"));
        await apply(c, other, methodId);
        for (let i = 0; i < 5; i += 1) await apply(c, await order(c, sched(day, "tarde")), methodId);
      });
    });

    it("loja que não agenda (desligada, sem linha ou plano sem a chave): as chaves são ignoradas e tiradas do endereço; nada é gravado", async () => {
      await session(async (c, as) => {
        const day = addDays(await today(c), 2);
        const methodId = await setup(c, as, config({ enabled: false }));
        const o = await order(c, sched(day, "manha"));
        await apply(c, o, methodId);
        const row = (await c.query<{ delivery_date: Date | null; delivery_slot_id: string | null; shipping_address: Record<string, string> }>("select delivery_date, delivery_slot_id, shipping_address from public.orders where id = $1", [o])).rows[0]!;
        expect(row.delivery_date).toBeNull();
        expect(row.delivery_slot_id).toBeNull();
        expect(Object.keys(row.shipping_address)).not.toContain("scheduledDate");

        // Plano sem a chave, mesmo com a configuração ligada na tabela.
        await c.query("update public.own_delivery_schedule set enabled = true where tenant_id = $1", [fx.tenantA]);
        await c.query("delete from public.plan_features where feature_id = (select id from public.features where key = 'own_delivery_scheduling')");
        const o2 = await order(c, ADDRESS);
        await apply(c, o2, methodId);
        expect((await c.query("select delivery_date from public.orders where id = $1", [o2])).rows[0]!.delivery_date).toBeNull();
      });
    });

    it("retirada e frete fixo não agendam: as chaves não ficam no pedido", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        const day = addDays(await today(c), 2);
        const pickup = await c.query<{ id: string }>("insert into public.shipping_methods (tenant_id, name, price, status, type) values ($1, 'Retirar', 0, 'active', 'pickup') returning id", [fx.tenantA]);
        const flat = await c.query<{ id: string }>("insert into public.shipping_methods (tenant_id, name, price, status, type) values ($1, 'Fixo', 22.5, 'active', 'flat_rate') returning id", [fx.tenantA]);
        const p = await order(c, sched(day, "manha"));
        await apply(c, p, pickup.rows[0]!.id, 0);
        const f = await order(c, sched(day, "manha"));
        await apply(c, f, flat.rows[0]!.id, 22.5);
        const rows = (await c.query<{ id: string; delivery_date: Date | null; shipping_address: Record<string, string> | null }>("select id, delivery_date, shipping_address from public.orders where id = any($1)", [[p, f]])).rows;
        for (const r of rows) expect(r.delivery_date).toBeNull();
        expect(rows.find((r) => r.id === f)!.shipping_address).not.toHaveProperty("scheduledDate");
      });
    });
  });

  describe("o que a vitrine e o pedido mostram", () => {
    it("own_delivery_schedule_public: anônimo vê as faixas SEM o limite e só quais já lotaram; desligada = só enabled:false", async () => {
      await session(async (c, as) => {
        const methodId = await setup(c, as);
        const day = addDays(await today(c), 2);
        await apply(c, await order(c, sched(day, "manha")), methodId);
        await as({ role: "anon" });
        const open = async () => (await c.query<{ r: { enabled: boolean; slots: Array<Record<string, unknown>>; full: string[] } }>("select public.own_delivery_schedule_public($1, $2, $3) as r", [fx.tenantA, day, addDays(day, 3)])).rows[0]!.r;
        let r = await open();
        expect(r.enabled).toBe(true);
        expect(r.slots.map((s) => Object.keys(s).sort())).toEqual([["end", "id", "start"], ["end", "id", "start"]]);
        expect(r.full).toEqual([]);
        await as({ role: "service_role" });
        await apply(c, await order(c, sched(day, "manha")), methodId);
        await as({ role: "anon" });
        r = await open();
        expect(r.full).toEqual([`${day}|manha`]);

        await as({ role: "service_role" });
        await c.query("update public.own_delivery_schedule set enabled = false where tenant_id = $1", [fx.tenantA]);
        await as({ role: "anon" });
        expect(await open()).toEqual({ enabled: false });
        expect((await c.query("select public.own_delivery_schedule_public($1, $2, $3) as r", [fx.tenantA, day, addDays(day, 200)])).rows[0]!.r).toEqual({ enabled: false });
      });
    });

    it("get_order_confirmation devolve deliverySchedule (e null sem agendamento); ainda devolve shippingZone", async () => {
      await session(async (c, as) => {
        const methodId = await setup(c, as);
        const day = addDays(await today(c), 2);
        const scheduled = await order(c, sched(day, "manha"));
        await apply(c, scheduled, methodId);
        const conf = async (id: string) => (await c.query<{ r: { deliverySchedule: unknown; shippingZone: string | null; shippingAddress: Record<string, unknown> } }>("select public.get_order_confirmation($1, $2) as r", [fx.tenantA, id])).rows[0]!.r;
        const r = await conf(scheduled);
        expect(r.deliverySchedule).toEqual({ date: day, slotId: "manha", start: "09:00", end: "12:00" });
        expect(r.shippingZone).toBe("Centro");
        expect(Object.keys(r.shippingAddress)).not.toContain("scheduledSlot");
        await c.query("update public.own_delivery_schedule set enabled = false where tenant_id = $1", [fx.tenantA]);
        const plain = await order(c, ADDRESS);
        await apply(c, plain, methodId);
        expect((await conf(plain)).deliverySchedule).toBeNull();
      });
    });
  });

  describe("a vitrine (TypeScript) e o banco concordam", () => {
    it("mesma resposta para uma matriz de dias e faixas", async () => {
      await session(async (c, as) => {
        const cfg = config({ leadHours: 6, maxDaysAhead: 5, weekdays: [1, 2, 3, 4, 5], slots: [{ id: "cedo", start: "00:00", end: "00:01", capacity: null }, { id: "manha", start: "09:00", end: "12:00", capacity: 1 }, { id: "tarde", start: "13:00", end: "18:00", capacity: null }, { id: "noite", start: "23:58", end: "23:59", capacity: null }] });
        const methodId = await setup(c, as, cfg);
        const d = await today(c);
        // Uma vaga de manhã, daqui a 2 dias, já ocupada.
        const busy = addDays(d, 2);
        const weekdayBusy = (await c.query<{ w: number }>("select extract(dow from $1::date)::int as w", [busy])).rows[0]!.w;
        const serveBusy = [1, 2, 3, 4, 5].includes(weekdayBusy);
        const ts = (): DeliveryScheduleConfig => ({ enabled: true, leadHours: 6, maxDaysAhead: 5, weekdays: [1, 2, 3, 4, 5], slots: cfg.slots as DeliveryScheduleConfig["slots"] });
        if (serveBusy) await apply(c, await order(c, sched(busy, "manha")), methodId);
        const taken = serveBusy ? { [slotKey(busy, "manha")]: 1 } : {};
        const now = (await c.query<{ n: Date }>("select now() as n")).rows[0]!.n;

        for (let offset = -1; offset <= 7; offset += 1) {
          for (const slotId of ["cedo", "manha", "tarde", "noite", "x"]) {
            const date = addDays(d, offset);
            const expected = validateScheduleChoice(ts(), now, taken, date, slotId);
            const o = await order(c, sched(date, slotId));
            await c.query("savepoint probe");
            let message = "";
            try {
              await apply(c, o, methodId);
            } catch (e) {
              message = (e as Error).message;
              await c.query("rollback to savepoint probe");
            }
            const label = `${date}/${slotId}`;
            if (expected.ok) expect(message, label).toBe("");
            else {
              const words: Record<string, RegExp> = { out_of_window: /out of window/, day_not_served: /day not served/, unknown_slot: /slot unknown/, past: /slot past/, too_soon: /slot too soon/, full: /slot full/ };
              expect(message, label).toMatch(words[expected.code]!);
            }
          }
        }
      });
    });
  });
});
