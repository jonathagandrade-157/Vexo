/**
 * JON-266 F-1d (opção A) — rascunho `supabase/migrations/20270102142000_own_delivery_distance.sql` (preço por distância ENTRE CIDADES) exercitado num banco
 * descartável, SOBRE os rascunhos da F-1a e da F-1b (o portão final do frete é o da F-1b).
 *
 * Cada teste abre uma transação, aplica os três arquivos como superusuário, age como `authenticated` / `anon` / `service_role`
 * (o mesmo `SET ROLE` do PostgREST) e desfaz tudo no fim.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { quoteInterCity } from "@/features/shipping/distance-source";
import type { DistanceConfig } from "@/features/shipping/distance-pricing";
import { expectPgError, holdDraftDdl, pool, withSuperuser } from "../integration/helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "../integration/helpers/fixtures";

const ZONES = readFileSync("supabase/migrations/20270102140000_own_delivery_zones.sql", "utf8");
const SCHEDULING = readFileSync("supabase/migrations/20270102141000_own_delivery_scheduling.sql", "utf8");
const DRAFT = readFileSync("supabase/migrations/20270102142000_own_delivery_distance.sql", "utf8");

type Actor = { role: "authenticated"; userId: string } | { role: "anon" } | { role: "service_role" };
type As = (actor: Actor) => Promise<void>;

async function session<T>(fn: (c: PoolClient, as: As) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    await client.query(ZONES);
    await client.query(SCHEDULING);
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

async function fails(c: PoolClient, sql: string, values: unknown[] = []) {
  await c.query("savepoint expect_fail");
  try {
    return (await expectPgError(c.query(sql, values))) as Error & { code?: string };
  } finally {
    await c.query("rollback to savepoint expect_fail");
  }
}

// Pontos medidos na fonte (coordenada por cidade).
const CAMPINAS = { city: "Campinas", state: "SP", point: { lat: -22.90556, lng: -47.06083 } };
const VALINHOS = { city: "Valinhos", state: "SP", point: { lat: -22.97083, lng: -46.99583 } };
const SUMARE = { city: "Sumaré", state: "SP", point: { lat: -22.82194, lng: -47.26694 } };
const CURITIBA = { city: "Curitiba", state: "PR", point: { lat: -25.42778, lng: -49.27306 } };

const STORE_ZIP = "13010000";
const ZIP = { valinhos: "13270000", sumare: "13170000", curitiba: "80010000", campinasBairro: "13020000", semCoordenada: "13480000" };

const config = (over: Record<string, unknown> = {}) => ({
  enabled: true, baseKm: 5, basePrice: 10, perKmPrice: 2, maxRadiusKm: 40, routeFactor: 1.3, rounding: 100, minPrice: null, maxPrice: null, estimatedDays: 2, ...over,
});
const asTs = (cfg: ReturnType<typeof config>): DistanceConfig => ({ ...cfg, rounding: cfg.rounding as 0 | 50 | 100, minPrice: cfg.minPrice as number | null, maxPrice: cfg.maxPrice as number | null });

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("F-1d: preço por distância entre cidades (rascunho)", { timeout: 90_000 }, () => {
  let fx: Fixtures;
  let releaseDdl: () => Promise<void>;
  let userSupport: string;

  beforeAll(async () => {
    releaseDdl = await holdDraftDdl();
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      await giveUnlimitedPlan(c, [fx.tenantA, fx.tenantB]);
      const { rows } = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`f1d-support-${randomUUID().slice(0, 8)}@fixtures.test`]);
      userSupport = rows[0]!.id;
      await c.query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT')", [userSupport]);
    });
  });
  afterAll(async () => {
    await releaseDdl();
    await pool.end();
  });

  const save = (c: PoolClient, tenantId: string, cfg: unknown, reason: string | null = null) =>
    c.query<{ r: { config: Record<string, unknown>; byMaster: boolean } }>("select public.save_own_delivery_distance($1, $2::jsonb, $3) as r", [tenantId, JSON.stringify(cfg), reason]);
  const quote = async (c: PoolClient, zip: string, subtotal = 100) =>
    (await c.query<{ q: Record<string, unknown> }>("select public.own_delivery_quote($1, $2, $3) as q", [fx.tenantA, zip, subtotal])).rows[0]!.q;
  const cache = (c: PoolClient, cep: string, p: { city: string; state: string; point: { lat: number; lng: number } | null }, neighborhood: string | null = null) =>
    c.query("insert into public.cep_lookup_cache (cep, state, city, neighborhood, latitude, longitude) values ($1, $2, $3, $4, $5, $6)", [cep, p.state, p.city, neighborhood, p.point?.lat ?? null, p.point?.lng ?? null]);

  /** Na vida real cada gravação é uma transação; aqui tudo é uma só, então recua as auditorias já feitas para a ordem ser a do relógio. */
  async function shiftAudit(c: PoolClient, as: As, actor: Actor) {
    await c.query("reset role");
    await c.query("alter table public.audit_logs disable trigger user");
    await c.query("update public.audit_logs set created_at = created_at - interval '1 minute' where tenant_id = $1", [fx.tenantA]);
    await c.query("alter table public.audit_logs enable trigger user");
    await as(actor);
  }

  /** Endereço da loja A (Campinas): sem ele o preço por distância não liga. */
  const storeAddress = (c: PoolClient) => c.query("update public.tenants set address_zip = $2, address_city = 'Campinas', address_state = 'SP' where id = $1", [fx.tenantA, STORE_ZIP]);

  /** Loja A em Campinas, com a origem e os destinos no cache e o preço por distância ligado (config padrão do teste). */
  async function setup(c: PoolClient, as: As, cfg: unknown = config()) {
    await as({ role: "service_role" });
    await c.query("update public.tenants set address_zip = $2, address_city = 'Campinas', address_state = 'SP' where id = $1", [fx.tenantA, STORE_ZIP]);
    await cache(c, STORE_ZIP, CAMPINAS, "Centro");
    await cache(c, ZIP.valinhos, VALINHOS);
    await cache(c, ZIP.sumare, SUMARE);
    await cache(c, ZIP.curitiba, CURITIBA);
    await cache(c, ZIP.campinasBairro, CAMPINAS, "Cambuí");
    await cache(c, ZIP.semCoordenada, { city: "Holambra", state: "SP", point: null });
    await as({ role: "authenticated", userId: fx.userAOwner });
    await save(c, fx.tenantA, cfg);
    await as({ role: "service_role" });
  }

  describe("a conta", () => {
    it("outra cidade: o banco cobra o mesmo preço da conta em TypeScript (paridade), arredondado para cima ao real", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        for (const [zip, dest] of [[ZIP.valinhos, VALINHOS], [ZIP.sumare, SUMARE]] as const) {
          const q = await quote(c, zip);
          const ts = quoteInterCity(asTs(config()), CAMPINAS, dest);
          expect(ts.status).toBe("ok");
          expect(q.status, zip).toBe("ok");
          expect(q.source).toBe("distance");
          expect(q.zoneId).toBeNull();
          expect(q.zoneName).toBe(`${dest.city}/${dest.state}`);
          expect(Math.round(Number(q.price) * 100)).toBe(ts.status === "ok" ? ts.priceCents : -1);
          expect(q.estimatedDays).toBe(2);
          expect(q.belowMinimum).toBe(false);
        }
      });
    });

    it("paridade com mínimo, máximo e os três arredondamentos", async () => {
      await session(async (c, as) => {
        for (const over of [{ rounding: 0 }, { rounding: 50 }, { rounding: 100, minPrice: 30 }, { rounding: 0, maxPrice: 12 }, { perKmPrice: 0.37, rounding: 50 }, { perKmPrice: 0.37, rounding: 0 }, { perKmPrice: 1.13, rounding: 0 }, { perKmPrice: 2.71, rounding: 0 }, { perKmPrice: 3.33, rounding: 0 }, { perKmPrice: 0.99, rounding: 0, routeFactor: 1.37 }]) {
          await setup(c, as, config(over));
          const q = await quote(c, ZIP.valinhos);
          const ts = quoteInterCity(asTs(config(over)), CAMPINAS, VALINHOS);
          expect(ts.status).toBe("ok");
          expect(Math.round(Number(q.price) * 100), JSON.stringify(over)).toBe(ts.status === "ok" ? ts.priceCents : -1);
          await c.query("delete from public.own_delivery_distance");
          await c.query("delete from public.cep_lookup_cache");
        }
      });
    });

    it("dentro da cidade da loja o preço por km NÃO vale: sem zona, fora da área; com zona por CEP, vale a zona", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        expect((await quote(c, ZIP.campinasBairro)).status).toBe("out_of_area");
        await as({ role: "authenticated", userId: fx.userAOwner });
        await c.query("select public.save_own_delivery_zones($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify([
          { name: "Cambuí", price: 7, estimatedDays: 1, minOrder: null, freeAbove: null, zipRanges: [{ from: 13020000, to: 13029999 }], neighborhoods: [], city: null, state: null, active: true },
        ])]);
        await as({ role: "service_role" });
        const q = await quote(c, ZIP.campinasBairro);
        expect(q).toMatchObject({ status: "ok", source: "zone", zoneName: "Cambuí", price: 7 });
      });
    });

    it("a zona explícita vence o preço por distância no mesmo CEP", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        await as({ role: "authenticated", userId: fx.userAOwner });
        await c.query("select public.save_own_delivery_zones($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify([
          { name: "Valinhos combinado", price: 15, estimatedDays: 1, minOrder: null, freeAbove: null, zipRanges: [{ from: 13270000, to: 13279999 }], neighborhoods: [], city: null, state: null, active: true },
        ])]);
        await as({ role: "service_role" });
        expect(await quote(c, ZIP.valinhos)).toMatchObject({ status: "ok", source: "zone", zoneName: "Valinhos combinado", price: 15 });
      });
    });

    it("sem coordenada (fonte não conhece / cidade sem ponto / CEP fora do cache) ou além do raio: fora da área, nada inventado", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        expect((await quote(c, ZIP.semCoordenada)).status).toBe("out_of_area");
        expect((await quote(c, "99999999")).status).toBe("out_of_area");
        expect((await quote(c, ZIP.curitiba)).status).toBe("out_of_area");
        expect(quoteInterCity(asTs(config()), CAMPINAS, CURITIBA).status).toBe("out_of_radius");
      });
    });

    it("loja sem a coordenada da origem (CEP da loja fora do cache) ou sem endereço: fora da área", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        await c.query("delete from public.cep_lookup_cache where cep = $1", [STORE_ZIP]);
        expect((await quote(c, ZIP.valinhos)).status).toBe("out_of_area");
        await cache(c, STORE_ZIP, CAMPINAS, "Centro");
        expect((await quote(c, ZIP.valinhos)).status).toBe("ok");
        await c.query("update public.tenants set address_city = null where id = $1", [fx.tenantA]);
        expect((await quote(c, ZIP.valinhos)).status).toBe("out_of_area");
      });
    });

    it("desligado, sem a chave no plano ou assinatura fora do ar: não há preço por distância", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, config({ enabled: false }));
        await as({ role: "service_role" });
        expect((await quote(c, ZIP.valinhos)).status).toBe("out_of_area");
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, config());
        await as({ role: "service_role" });
        expect((await quote(c, ZIP.valinhos)).status).toBe("ok");
        await c.query("delete from public.plan_features where feature_id = (select id from public.features where key = 'own_delivery_distance')");
        expect((await quote(c, ZIP.valinhos)).status).toBe("out_of_area");
      });
    });

    it("o CEP do cliente nunca é confiado: o `own_delivery_quote` com CEP inválido continua recusando", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        expect((await quote(c, "123")).status).toBe("invalid_zip");
        expect((await quote(c, "")).status).toBe("invalid_zip");
      });
    });
  });

  describe("portão final do checkout (apply_shipping_to_order)", () => {
    async function method(c: PoolClient) {
      const r = await c.query<{ id: string }>(
        "insert into public.shipping_methods (tenant_id, name, price, status, estimated_days, type) values ($1, 'Motoboy', 0, 'active', 3, 'own_delivery') returning id",
        [fx.tenantA],
      );
      return r.rows[0]!.id;
    }
    async function order(c: PoolClient, zip: string) {
      const r = await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, status, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'PENDING', 'Cliente', 'cliente@example.com', '11912345678', $3, 100, 100) returning id`,
        [fx.tenantA, `F1D${randomUUID().slice(0, 10)}`, { zip, street: "Rua A", number: "1", neighborhood: "Centro", city: "X", state: "SP" }],
      );
      return r.rows[0]!.id;
    }
    const apply = (c: PoolClient, orderId: string, methodId: string, price: number) => c.query("select public.apply_shipping_to_order($1, $2, $3, $4)", [fx.tenantA, orderId, methodId, price]);

    it("cobra o preço do banco, grava o destino no pedido e recusa preço adulterado, fora do raio e sem coordenada", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        const m = await method(c);
        const expected = Number((await quote(c, ZIP.valinhos)).price);
        const bad = await order(c, ZIP.valinhos);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 1)", [fx.tenantA, bad, m])).message).toMatch(/shipping price has changed/);
        await apply(c, bad, m, expected);
        const { rows } = await c.query<{ shipping_total: string; shipping_zone_id: string | null; shipping_zone_name: string; total: string; shipping_estimated_days: number }>(
          "select shipping_total, shipping_zone_id, shipping_zone_name, total, shipping_estimated_days from public.orders where id = $1", [bad]);
        expect(Number(rows[0]!.shipping_total)).toBe(expected);
        expect(rows[0]!.shipping_zone_id).toBeNull();
        expect(rows[0]!.shipping_zone_name).toBe("Valinhos/SP");
        expect(Number(rows[0]!.total)).toBe(100 + expected);
        expect(rows[0]!.shipping_estimated_days).toBe(2);

        for (const zip of [ZIP.curitiba, ZIP.semCoordenada, ZIP.campinasBairro]) {
          const o = await order(c, zip);
          expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 10)", [fx.tenantA, o, m])).message, zip).toMatch(/own delivery out of area/);
        }
      });
    });
  });

  describe("quem grava a configuração da loja", () => {
    it("o dono e o administrador gravam; gerente, dono de outra loja, suporte, quem é de fora e anônimo não", async () => {
      await session(async (c, as) => {
        await storeAddress(c);
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await save(c, fx.tenantA, config())).rows[0]!.r.byMaster).toBe(false);
        await as({ role: "authenticated", userId: fx.userAAdmin });
        await save(c, fx.tenantA, config({ basePrice: 12 }));
        for (const [name, userId] of [["gerente", fx.userAManager], ["dono da B", fx.userBOwner], ["suporte", userSupport], ["de fora", fx.userOutsider]] as const) {
          await as({ role: "authenticated", userId });
          expect((await fails(c, "select public.save_own_delivery_distance($1, $2::jsonb, 'motivo qualquer')", [fx.tenantA, JSON.stringify(config())])).code, name).toBe("42501");
        }
        await as({ role: "anon" });
        expect((await fails(c, "select public.save_own_delivery_distance($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config())])).code).toBe("42501");
      });
    });

    it("o MASTER grava com a própria sessão, só com motivo; auditoria `master` com motivo, antes e depois e sem dado de cliente", async () => {
      await session(async (c, as) => {
        await storeAddress(c);
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, config({ basePrice: 10 }));
        await shiftAudit(c, as, { role: "authenticated", userId: fx.userMaster });
        expect((await fails(c, "select public.save_own_delivery_distance($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config())])).message).toMatch(/reason required/);
        expect((await fails(c, "select public.save_own_delivery_distance($1, $2::jsonb, 'abc')", [fx.tenantA, JSON.stringify(config())])).message).toMatch(/reason required/);
        const res = await save(c, fx.tenantA, config({ basePrice: 14 }), "Lojista pediu ajuste pelo suporte");
        expect(res.rows[0]!.r.byMaster).toBe(true);
        await as({ role: "service_role" });
        const { rows } = await c.query<{ actor_type: string; reason: string; before: { basePrice: number }; after: { basePrice: number }; metadata: unknown }>(
          "select actor_type, reason, before, after, metadata from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_DISTANCE_UPDATED' and actor_type = 'master' order by created_at desc", [fx.tenantA]);
        expect(rows[0]).toMatchObject({ actor_type: "master", reason: "Lojista pediu ajuste pelo suporte" });
        expect(Number(rows[0]!.before.basePrice)).toBe(10);
        expect(Number(rows[0]!.after.basePrice)).toBe(14);
        expect(JSON.stringify(rows[0])).not.toMatch(/cliente|@|\d{8}/i);
        // "Ajustado pela plataforma em …": só enquanto o lojista não mexeu depois.
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await c.query("select public.own_delivery_distance_adjustment($1) as d", [fx.tenantA])).rows[0]!.d).not.toBeNull();
        await shiftAudit(c, as, { role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, config({ basePrice: 9 }));
        expect((await c.query("select public.own_delivery_distance_adjustment($1) as d", [fx.tenantA])).rows[0]!.d).toBeNull();
      });
    });

    it("regravar o mesmo valor não gera auditoria; o lojista de outra loja não enxerga a configuração", async () => {
      await session(async (c, as) => {
        await storeAddress(c);
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, config());
        await save(c, fx.tenantA, config());
        await as({ role: "service_role" });
        expect(Number((await c.query("select count(*) as n from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_DISTANCE_UPDATED'", [fx.tenantA])).rows[0]!.n)).toBe(1);
        await as({ role: "authenticated", userId: fx.userBOwner });
        expect((await c.query("select count(*) as n from public.own_delivery_distance where tenant_id = $1", [fx.tenantA])).rows[0]!.n).toBe("0");
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await c.query("select count(*) as n from public.own_delivery_distance where tenant_id = $1", [fx.tenantA])).rows[0]!.n).toBe("1");
      });
    });

    it.each([
      ["raio acima do teto da plataforma", { maxRadiusKm: 51 }, /radius above limit/],
      ["raio zero", { maxRadiusKm: 0 }, /radius/],
      ["fator de rota abaixo de 1", { routeFactor: 0.9 }, /route factor/],
      ["fator de rota acima do teto", { routeFactor: 2.6 }, /route factor/],
      ["arredondamento inválido", { rounding: 25 }, /rounding/],
      ["mínimo maior que o máximo", { minPrice: 20, maxPrice: 10 }, /min above max/],
      ["km base maior que o raio", { baseKm: 45 }, /base km above radius/],
      ["preço com fração de centavo", { basePrice: 10.005 }, /base price/],
      ["preço negativo", { perKmPrice: -1 }, /per km/],
      ["prazo absurdo", { estimatedDays: 99 }, /days/],
    ])("recusa %s", async (_name, over, message) => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "select public.save_own_delivery_distance($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config(over))])).message).toMatch(message);
      });
    });

    it("ligar exige o endereço da loja (cidade, UF e CEP); a loja sem a chave no plano não grava", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "select public.save_own_delivery_distance($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config())])).message).toMatch(/store address required/);
        await save(c, fx.tenantA, config({ enabled: false }));
        await as({ role: "service_role" });
        await c.query("delete from public.plan_features where feature_id = (select id from public.features where key = 'own_delivery_distance')");
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "select public.save_own_delivery_distance($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(config({ enabled: false }))])).message).toMatch(/feature disabled/);
      });
    });
  });

  describe("tetos da plataforma", () => {
    const limits = (over: Record<string, unknown> = {}) => ({ maxRadiusKm: 80, minRouteFactor: 1, maxRouteFactor: 2, defaultRouteFactor: 1.3, ...over });
    const saveLimits = (c: PoolClient, v: unknown, reason: string | null) => c.query("select public.save_own_delivery_distance_limits($1::jsonb, $2) as r", [JSON.stringify(v), reason]);

    it("só o MASTER grava, com motivo; auditoria sem loja; o novo teto vale para o lojista", async () => {
      await session(async (c, as) => {
        for (const [name, actor] of [["dono", { role: "authenticated", userId: fx.userAOwner }], ["suporte", { role: "authenticated", userId: userSupport }], ["anon", { role: "anon" }]] as const) {
          await as(actor as Actor);
          expect((await fails(c, "select public.save_own_delivery_distance_limits($1::jsonb, 'motivo valido')", [JSON.stringify(limits())])).code, name).toBe("42501");
        }
        await as({ role: "authenticated", userId: fx.userMaster });
        expect((await fails(c, "select public.save_own_delivery_distance_limits($1::jsonb, null)", [JSON.stringify(limits())])).message).toMatch(/reason required/);
        await saveLimits(c, limits(), "Ajuste do teto do raio");
        await as({ role: "service_role" });
        const { rows } = await c.query<{ tenant_id: string | null; actor_type: string; reason: string }>("select tenant_id, actor_type, reason from public.audit_logs where action = 'OWN_DELIVERY_DISTANCE_LIMITS_UPDATED' order by created_at desc limit 1");
        expect(rows[0]).toMatchObject({ tenant_id: null, actor_type: "master", reason: "Ajuste do teto do raio" });
        await c.query("update public.tenants set address_zip = $2, address_city = 'Campinas', address_state = 'SP' where id = $1", [fx.tenantA, STORE_ZIP]);
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, config({ maxRadiusKm: 80 }));
      });
    });

    it.each([
      ["raio zero", { maxRadiusKm: 0 }],
      ["raio acima de 300", { maxRadiusKm: 301 }],
      ["fator mínimo abaixo de 1", { minRouteFactor: 0.5 }],
      ["padrão fora da faixa", { defaultRouteFactor: 3 }],
      ["mínimo acima do máximo", { minRouteFactor: 2.1 }],
    ])("recusa %s", async (_name, over) => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userMaster });
        expect((await fails(c, "select public.save_own_delivery_distance_limits($1::jsonb, 'motivo valido')", [JSON.stringify(limits(over))])).message).toMatch(/invalid limits/);
      });
    });
  });

  describe("cache de CEP e quando consultar a fonte", () => {
    it("a coordenada só entra dentro do Brasil e em par; só o servidor escreve", async () => {
      await session(async (c, as) => {
        await as({ role: "service_role" });
        await expect(c.query("savepoint a").then(() => c.query("insert into public.cep_lookup_cache (cep, state, city, latitude, longitude) values ('01000000', 'SP', 'X', 38.7, -9.1)"))).rejects.toMatchObject({ code: "23514" });
        await c.query("rollback to savepoint a");
        await c.query("savepoint b");
        await expect(c.query("insert into public.cep_lookup_cache (cep, state, city, latitude) values ('01000001', 'SP', 'X', -23)")).rejects.toMatchObject({ code: "23514" });
        await c.query("rollback to savepoint b");
        await c.query("insert into public.cep_lookup_cache (cep, state, city, latitude, longitude) values ('01000002', 'SP', 'X', -23.5, -46.6)");
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "select * from public.cep_lookup_cache")).code).toBe("42501");
      });
    });

    it("consulta a fonte para o destino sem cache, sem coordenada há mais de um dia, e não repete quando já tem ponto", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        const needed = async (zip: string) => (await c.query<{ n: boolean }>("select public.own_delivery_cep_lookup_needed($1, $2) as n", [fx.tenantA, zip])).rows[0]!.n;
        expect(await needed("13999999")).toBe(true); // sem cache
        expect(await needed(ZIP.valinhos)).toBe(false); // com ponto
        expect(await needed(ZIP.semCoordenada)).toBe(false); // sem ponto, mas consultado agora: tenta de novo só amanhã
        await c.query("update public.cep_lookup_cache set fetched_at = now() - interval '2 days' where cep = $1", [ZIP.semCoordenada]);
        expect(await needed(ZIP.semCoordenada)).toBe(true);
        await c.query("update public.cep_lookup_cache set fetched_at = now() - interval '100 days' where cep = $1", [ZIP.valinhos]);
        expect(await needed(ZIP.valinhos)).toBe(true); // cache velho
        expect(await needed("123")).toBe(false);
      });
    });

    it("com a distância desligada e sem bairro nas zonas, não consulta a fonte", async () => {
      await session(async (c, as) => {
        await setup(c, as, config({ enabled: false }));
        expect((await c.query("select public.own_delivery_cep_lookup_needed($1, '13999999') as n", [fx.tenantA])).rows[0]!.n).toBe(false);
        expect((await c.query("select public.own_delivery_origin_zip_needed($1) as z", [fx.tenantA])).rows[0]!.z).toBeNull();
      });
    });

    it("a origem (CEP da loja) é pedida só quando falta a coordenada", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        const origin = async () => (await c.query<{ z: string | null }>("select public.own_delivery_origin_zip_needed($1) as z", [fx.tenantA])).rows[0]!.z;
        expect(await origin()).toBeNull();
        await c.query("delete from public.cep_lookup_cache where cep = $1", [STORE_ZIP]);
        expect(await origin()).toBe(STORE_ZIP);
      });
    });
  });

  describe("permissões das funções", () => {
    it("a conta privada e o cache não são chamáveis pelo navegador; anon só vê a cotação pública", async () => {
      await session(async (c, as) => {
        await setup(c, as);
        await as({ role: "anon" });
        expect((await fails(c, "select private.own_delivery_distance_quote($1, '13270000')", [fx.tenantA])).code).toBe("42501");
        expect((await fails(c, "select public.own_delivery_cep_lookup_needed($1, '13270000')", [fx.tenantA])).code).toBe("42501");
        expect((await fails(c, "select public.own_delivery_origin_zip_needed($1)", [fx.tenantA])).code).toBe("42501");
        expect((await fails(c, "select * from public.own_delivery_distance")).code).toBe("42501");
        expect((await c.query("select public.own_delivery_quote($1, $2, 100) as q", [fx.tenantA, ZIP.valinhos])).rows[0]!.q.status).toBe("ok");
      });
    });
  });
});
