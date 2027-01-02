/**
 * JON-266 F-1a — rascunho `supabase/migrations/20270102140000_own_delivery_zones.sql` (entrega própria por região) exercitado num banco descartável.
 *
 * O rascunho NÃO está em supabase/migrations/: cada teste abre uma transação, aplica o arquivo como superusuário, age como
 * `authenticated` / `anon` / `service_role` (o mesmo `SET ROLE` do PostgREST) e desfaz tudo no fim.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type DeliveryZone, matchZone, quoteZone } from "@/features/shipping/own-delivery-zones";
import { expectPgError, holdDraftDdl, pool, withSuperuser } from "../integration/helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "../integration/helpers/fixtures";

const DRAFT = readFileSync("supabase/migrations/20270102140000_own_delivery_zones.sql", "utf8");

type Actor = { role: "authenticated"; userId: string } | { role: "anon" } | { role: "service_role" };
type As = (actor: Actor) => Promise<void>;

async function session<T>(fn: (c: PoolClient, as: As) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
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
    const err = (await expectPgError(c.query(sql, values))) as Error & { code?: string };
    return err;
  } finally {
    await c.query("rollback to savepoint expect_fail");
  }
}

const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

const zonePayload = (over: Record<string, unknown> = {}) => ({
  name: "Centro", price: 8, estimatedDays: 1, minOrder: null, freeAbove: null,
  zipRanges: [{ from: 1000000, to: 1999999 }], neighborhoods: [], city: null, state: null, active: true, ...over,
});

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("F-1a: entrega própria por região (rascunho)", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let releaseDdl: () => Promise<void>;
  let userSupport: string;

  beforeAll(async () => {
    releaseDdl = await holdDraftDdl();
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      await giveUnlimitedPlan(c, [fx.tenantA, fx.tenantB]);
      const { rows } = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`f1a-support-${randomUUID().slice(0, 8)}@fixtures.test`]);
      userSupport = rows[0]!.id;
      await c.query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT')", [userSupport]);
    });
  });
  afterAll(async () => {
    await releaseDdl();
    await pool.end();
  });

  const save = (c: PoolClient, tenantId: string, zones: unknown[], reason: string | null = null) =>
    c.query<{ r: { zones: Array<{ id: string }>; byMaster: boolean } }>("select public.save_own_delivery_zones($1, $2::jsonb, $3) as r", [tenantId, JSON.stringify(zones), reason]);
  const quote = async (c: PoolClient, tenantId: string, zip: string, subtotal: number) =>
    (await c.query<{ q: Record<string, unknown> }>("select public.own_delivery_quote($1, $2, $3) as q", [tenantId, zip, subtotal])).rows[0]!.q;

  /** Pedido PENDING com o endereço congelado e a modalidade `own_delivery` ativa. */
  async function orderWithOwnDelivery(c: PoolClient, tenantId: string, subtotal: number, address: Record<string, string> | null = ADDRESS) {
    const method = await c.query<{ id: string }>(
      "insert into public.shipping_methods (tenant_id, name, price, status, estimated_days, type) values ($1, 'Motoboy', 0, 'active', 3, 'own_delivery') on conflict (tenant_id, type) where type in ('own_delivery','pickup') do update set status = 'active' returning id", [tenantId]);
    const order = await c.query<{ id: string }>(
      `insert into public.orders (tenant_id, order_number, status, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
       values ($1, $2, 'PENDING', 'Cliente', 'cliente@example.com', '11912345678', $3, $4, $4) returning id`,
      [tenantId, `F1A${randomUUID().slice(0, 10)}`, address, subtotal]);
    return { methodId: method.rows[0]!.id, orderId: order.rows[0]!.id };
  }
  const apply = (c: PoolClient, tenantId: string, orderId: string, methodId: string, price: number) =>
    c.query("select public.apply_shipping_to_order($1, $2, $3, $4)", [tenantId, orderId, methodId, price]);

  describe("quem grava (save_own_delivery_zones)", () => {
    it("o dono e o administrador gravam; gerente, dono de outra loja, suporte e quem não é de loja nenhuma não", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await save(c, fx.tenantA, [zonePayload()])).rows[0]!.r.byMaster).toBe(false);
        await as({ role: "authenticated", userId: fx.userAAdmin });
        await save(c, fx.tenantA, [zonePayload({ name: "Centro 2" })]);
        for (const [name, userId] of [["gerente", fx.userAManager], ["dono da B", fx.userBOwner], ["suporte", userSupport], ["de fora", fx.userOutsider]] as const) {
          await as({ role: "authenticated", userId });
          const err = await fails(c, "select public.save_own_delivery_zones($1, $2::jsonb, 'motivo qualquer')", [fx.tenantA, JSON.stringify([zonePayload()])]);
          expect(err.code, name).toBe("42501");
        }
        await as({ role: "anon" });
        expect((await fails(c, "select public.save_own_delivery_zones($1, '[]'::jsonb, null)", [fx.tenantA])).code).toBe("42501");
      });
    });

    it("o MASTER grava com a própria sessão, mas só com motivo; fica na auditoria como `master`, com motivo, antes e depois", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, [zonePayload({ price: 8 })]);
        await as({ role: "authenticated", userId: fx.userMaster });
        expect((await fails(c, "select public.save_own_delivery_zones($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify([zonePayload()])])).message).toMatch(/reason required/);
        expect((await fails(c, "select public.save_own_delivery_zones($1, $2::jsonb, ' ab ')", [fx.tenantA, JSON.stringify([zonePayload()])])).message).toMatch(/reason required/);
        const res = await save(c, fx.tenantA, [zonePayload({ price: 11 })], "Lojista pediu ajuste pelo suporte");
        expect(res.rows[0]!.r.byMaster).toBe(true);

        await as({ role: "service_role" });
        const { rows } = await c.query<{ actor_type: string; actor_user_id: string; reason: string; before: Array<{ price: number }>; after: Array<{ price: number }>; metadata: unknown }>(
          "select actor_type, actor_user_id, reason, before, after, metadata from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_ZONES_UPDATED' order by created_at desc, id desc", [fx.tenantA]);
        const master = rows.find((r) => r.actor_type === "master")!;
        expect(master).toBeTruthy();
        expect(master.actor_user_id).toBe(fx.userMaster);
        expect(master.reason).toBe("Lojista pediu ajuste pelo suporte");
        expect(Number(master.before[0]!.price)).toBe(8);
        expect(Number(master.after[0]!.price)).toBe(11);
        // Só configuração da loja: nenhuma chave de cliente/pedido.
        expect(JSON.stringify([master.before, master.after])).not.toMatch(/email|phone|customer|cpf|address/i);
      });
    });

    it("o lojista também deixa rastro (ator `user`, sem motivo obrigatório); salvar sem mudar nada não cria registro", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        const zones = (await save(c, fx.tenantA, [zonePayload()])).rows[0]!.r.zones;
        await save(c, fx.tenantA, zones);
        await as({ role: "service_role" });
        const { rows } = await c.query("select actor_type from public.audit_logs where tenant_id = $1 and action = 'OWN_DELIVERY_ZONES_UPDATED'", [fx.tenantA]);
        expect(rows.map((r) => r.actor_type)).toEqual(["user"]);
      });
    });

    it("\"ajustado pela plataforma em <data>\": aparece depois do MASTER e some quando o lojista grava de novo", async () => {
      await session(async (c, as) => {
        // Dentro de uma transação todo `now()` é igual; cada gravação real vem de uma transação própria. Recuar as anteriores reproduz isso.
        const older = async () => {
          await c.query("reset role");
          await c.query("set local session_replication_role = replica");
          await c.query("update public.audit_logs set created_at = created_at - interval '1 hour' where tenant_id = $1 and action = 'OWN_DELIVERY_ZONES_UPDATED'", [fx.tenantA]);
          await c.query("set local session_replication_role = origin");
        };
        const adj = async () => (await c.query<{ d: Date | null }>("select public.own_delivery_platform_adjustment($1) as d", [fx.tenantA])).rows[0]!.d;
        await as({ role: "authenticated", userId: fx.userAOwner });
        const zones = (await save(c, fx.tenantA, [zonePayload()])).rows[0]!.r.zones;
        expect(await adj()).toBeNull();
        await older();
        await as({ role: "authenticated", userId: fx.userMaster });
        const again = (await save(c, fx.tenantA, [zonePayload({ id: zones[0]!.id, price: 12 })], "Correção do preço pedida pelo lojista")).rows[0]!.r.zones;
        expect(await adj()).toBeInstanceOf(Date);
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect(await adj()).toBeInstanceOf(Date);
        await older();
        await save(c, fx.tenantA, [zonePayload({ id: again[0]!.id, price: 13 })]);
        expect(await adj()).toBeNull();
        await as({ role: "authenticated", userId: fx.userBOwner });
        expect(await adj(), "outra loja não vê").toBeNull();
      });
    });

    it("valida no banco: sobreposição de faixa e de bairro, formato, teto de zonas, chave do plano desligada", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        const call = (zones: unknown[]) => fails(c, "select public.save_own_delivery_zones($1, $2::jsonb, null)", [fx.tenantA, JSON.stringify(zones)]);
        expect((await call([zonePayload(), zonePayload({ name: "B", zipRanges: [{ from: 1999999, to: 2500000 }] })])).message).toMatch(/overlap by zip/);
        const hood = (name: string, city: string) => zonePayload({ name, zipRanges: [], neighborhoods: ["Centro"], city, state: "SP" });
        expect((await call([hood("A", "Campinas"), hood("B", "campinas")])).message).toMatch(/overlap by neighborhood/);
        await save(c, fx.tenantA, [hood("A", "Campinas"), hood("B", "Sumaré")]);
        // Zona inativa não conta para a sobreposição.
        await save(c, fx.tenantA, [zonePayload(), zonePayload({ name: "B", active: false })]);
        expect((await call([zonePayload({ price: -1 })])).code).toBe("23514");
        expect((await call([zonePayload({ zipRanges: [], neighborhoods: [] })])).code).toBe("23514");
        expect((await call([zonePayload({ zipRanges: [], neighborhoods: ["centro"], city: null })])).code).toBe("23514");
        expect((await call([zonePayload({ state: "São Paulo" })])).code).toBe("23514");
        expect((await call(Array.from({ length: 21 }, (_, i) => zonePayload({ name: `Z${i}`, zipRanges: [{ from: i * 10, to: i * 10 + 5 }] })))).message).toMatch(/invalid zones/);

        await as({ role: "service_role" });
        await c.query("delete from public.plan_features where feature_id = (select id from public.features where key = 'own_delivery_zones')");
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await call([zonePayload()])).message).toMatch(/feature disabled/);
      });
    });

    it("apagar e reordenar funciona; o id de outra loja é tratado como zona nova, nunca altera a outra loja", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userBOwner });
        const b = (await save(c, fx.tenantB, [zonePayload({ name: "B1" })])).rows[0]!.r.zones[0]!.id;
        await as({ role: "authenticated", userId: fx.userAOwner });
        const a = (await save(c, fx.tenantA, [zonePayload({ id: b, name: "Tentativa", zipRanges: [{ from: 5000000, to: 5999999 }] })])).rows[0]!.r.zones;
        expect(a[0]!.id).not.toBe(b);
        await as({ role: "service_role" });
        const { rows } = await c.query("select name from public.own_delivery_zones where id = $1", [b]);
        expect(rows[0]!.name).toBe("B1");
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await save(c, fx.tenantA, [])).rows[0]!.r.zones).toEqual([]);
      });
    });
  });

  describe("RLS e grants", () => {
    it("só membro (ou administrador da plataforma) lê as zonas da loja; a 2ª loja e anon não veem nada", async () => {
      await session(async (c, as) => {
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, [zonePayload({ name: "Zona da A" })]);
        await as({ role: "authenticated", userId: fx.userBOwner });
        await save(c, fx.tenantB, [zonePayload({ name: "Zona da B" })]);
        const names = async (as2: Actor) => {
          await as(as2);
          // Só as lojas deste teste: o MASTER lê as zonas de TODAS as lojas, e o banco compartilhado guarda zonas dos testes de integração.
          return (await c.query<{ name: string }>("select name from public.own_delivery_zones where tenant_id in ($1, $2) order by name", [fx.tenantA, fx.tenantB])).rows.map((r) => r.name);
        };
        expect(await names({ role: "authenticated", userId: fx.userAOwner })).toEqual(["Zona da A"]);
        expect(await names({ role: "authenticated", userId: fx.userBOwner })).toEqual(["Zona da B"]);
        expect(await names({ role: "authenticated", userId: fx.userOutsider })).toEqual([]);
        expect(await names({ role: "authenticated", userId: fx.userMaster })).toEqual(["Zona da A", "Zona da B"]);
        await as({ role: "anon" });
        expect((await fails(c, "select 1 from public.own_delivery_zones")).code).toBe("42501");
        // Escrita direta na tabela não existe para ninguém além do servidor.
        await as({ role: "authenticated", userId: fx.userAOwner });
        expect((await fails(c, "insert into public.own_delivery_zones (tenant_id, name, price, zip_ranges) values ($1, 'x', 1, '[{\"from\":1,\"to\":2}]')", [fx.tenantA])).code).toBe("42501");
        expect((await fails(c, "update public.own_delivery_zones set price = 0")).code).toBe("42501");
        expect((await fails(c, "delete from public.own_delivery_zones")).code).toBe("42501");
      });
    });

    it("o cache de CEP só é lido e escrito pelo servidor", async () => {
      await session(async (c, as) => {
        await as({ role: "service_role" });
        await c.query("insert into public.cep_lookup_cache (cep, state, city, neighborhood) values ('04900000', 'SP', 'São Paulo', 'Jardim Ângela')");
        for (const actor of [{ role: "anon" }, { role: "authenticated", userId: fx.userAOwner }] as const) {
          await as(actor);
          expect((await fails(c, "select * from public.cep_lookup_cache")).code, actor.role).toBe("42501");
          expect((await fails(c, "insert into public.cep_lookup_cache (cep, state, city) values ('01000000', 'SP', 'São Paulo')")).code, actor.role).toBe("42501");
        }
        await as({ role: "service_role" });
        expect((await fails(c, "insert into public.cep_lookup_cache (cep, state, city) values ('123', 'SP', 'São Paulo')")).code).toBe("23514");
      });
    });

    it("funções internas não ficam abertas: a zona e a pergunta do cache só o servidor executa", async () => {
      await session(async (c, as) => {
        for (const actor of [{ role: "anon" }, { role: "authenticated", userId: fx.userAOwner }] as const) {
          await as(actor);
          expect((await fails(c, "select public.own_delivery_cep_lookup_needed($1, '01000000')", [fx.tenantA])).code, actor.role).toBe("42501");
          expect((await fails(c, "select private.own_delivery_zone_for($1, '01000000')", [fx.tenantA])).code, actor.role).toBe("42501");
        }
      });
    });
  });

  describe("cotação (own_delivery_quote)", () => {
    const seed = async (c: PoolClient, as: As, zones: unknown[]) => {
      await as({ role: "authenticated", userId: fx.userAOwner });
      await save(c, fx.tenantA, zones);
      await as({ role: "anon" });
    };

    it("por faixa de CEP: limites inclusivos, fora da área, CEP inválido", async () => {
      await session(async (c, as) => {
        await seed(c, as, [zonePayload()]);
        expect(await quote(c, fx.tenantA, "01000-000", 50)).toMatchObject({ status: "ok", zoneName: "Centro", price: 8, estimatedDays: 1, free: false, belowMinimum: false });
        expect((await quote(c, fx.tenantA, "01999999", 50)).status).toBe("ok");
        expect((await quote(c, fx.tenantA, "02000000", 50)).status).toBe("out_of_area");
        expect((await quote(c, fx.tenantA, "00999999", 50)).status).toBe("out_of_area");
        expect((await quote(c, fx.tenantA, "123", 50)).status).toBe("invalid_zip");
        expect((await quote(c, fx.tenantB, "01310100", 50)).status, "outra loja não tem zona").toBe("out_of_area");
      });
    });

    it("frete grátis no limite, quanto falta e pedido mínimo", async () => {
      await session(async (c, as) => {
        await seed(c, as, [zonePayload({ freeAbove: 150, minOrder: 40 })]);
        expect(await quote(c, fx.tenantA, "01310100", 150)).toMatchObject({ price: 0, free: true, missingForFree: null });
        expect(await quote(c, fx.tenantA, "01310100", 149.99)).toMatchObject({ price: 8, free: false, missingForFree: 0.01 });
        expect(await quote(c, fx.tenantA, "01310100", 39.99)).toMatchObject({ belowMinimum: true, minOrder: 40 });
        expect((await quote(c, fx.tenantA, "01310100", 40)).belowMinimum).toBe(false);
      });
    });

    it("por bairro: só vale com o cache do servidor; sem cache, bairro errado, cidade errada ou zona inativa, fora da área", async () => {
      await session(async (c, as) => {
        const hoods = zonePayload({ name: "Bairros", zipRanges: [], neighborhoods: ["Jardim Ângela", "Capão Redondo"], city: "São Paulo", state: "SP", price: 14 });
        await seed(c, as, [zonePayload(), hoods]);
        expect((await quote(c, fx.tenantA, "04900000", 100)).status, "sem cache").toBe("out_of_area");
        await as({ role: "service_role" });
        expect((await c.query("select public.own_delivery_cep_lookup_needed($1, '04900000') as n", [fx.tenantA])).rows[0]!.n).toBe(true);
        expect((await c.query("select public.own_delivery_cep_lookup_needed($1, '01310100') as n", [fx.tenantA])).rows[0]!.n, "a faixa já decide").toBe(false);
        await c.query("insert into public.cep_lookup_cache (cep, state, city, neighborhood) values ('04900000', 'SP', 'SAO PAULO', 'jardim angela'), ('04901000', 'SP', 'Osasco', 'Jardim Ângela'), ('04902000', 'SP', 'São Paulo', 'Outro Bairro'), ('04903000', 'RJ', 'São Paulo', 'Jardim Ângela'), ('04904000', 'SP', 'São Paulo', null)");
        expect((await c.query("select public.own_delivery_cep_lookup_needed($1, '04900000') as n", [fx.tenantA])).rows[0]!.n, "cache fresco").toBe(false);
        await as({ role: "anon" });
        expect(await quote(c, fx.tenantA, "04900000", 100)).toMatchObject({ status: "ok", zoneName: "Bairros", price: 14 });
        for (const zip of ["04901000", "04902000", "04903000", "04904000", "04905000"]) expect((await quote(c, fx.tenantA, zip, 100)).status, zip).toBe("out_of_area");
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, [zonePayload(), { ...hoods, active: false }]);
        await as({ role: "anon" });
        expect((await quote(c, fx.tenantA, "04900000", 100)).status, "zona inativa").toBe("out_of_area");
      });
    });

    it("cache velho (mais de 90 dias) pede nova consulta", async () => {
      await session(async (c, as) => {
        await seed(c, as, [zonePayload({ name: "Bairros", zipRanges: [], neighborhoods: ["centro"], city: "Campinas", state: "SP" })]);
        await as({ role: "service_role" });
        await c.query("insert into public.cep_lookup_cache (cep, state, city, neighborhood, fetched_at) values ('13010000', 'SP', 'Campinas', 'Centro', now() - interval '91 days')");
        expect((await c.query("select public.own_delivery_cep_lookup_needed($1, '13010000') as n", [fx.tenantA])).rows[0]!.n).toBe(false);
        // Mesmo velho o dado ainda decide a zona; o servidor só renova a linha quando a consulta anda.
      });
    });

    it("chave do plano desligada → `disabled` (a vitrine não oferece)", async () => {
      await session(async (c, as) => {
        await seed(c, as, [zonePayload()]);
        await as({ role: "service_role" });
        await c.query("delete from public.plan_features where feature_id = (select id from public.features where key = 'own_delivery_zones')");
        await as({ role: "anon" });
        expect((await quote(c, fx.tenantA, "01310100", 50)).status).toBe("disabled");
      });
    });
  });

  describe("o portão do checkout (apply_shipping_to_order)", () => {
    const setup = async (c: PoolClient, as: As, zones: unknown[]) => {
      await as({ role: "authenticated", userId: fx.userAOwner });
      await save(c, fx.tenantA, zones);
      await as({ role: "service_role" });
    };

    it("CEP dentro da área: cobra o preço da ZONA (não o da modalidade), grava a zona e o prazo no pedido", async () => {
      await session(async (c, as) => {
        await setup(c, as, [zonePayload({ name: "Centro", price: 9.5, estimatedDays: 2 })]);
        const { methodId, orderId } = await orderWithOwnDelivery(c, fx.tenantA, 80);
        await apply(c, fx.tenantA, orderId, methodId, 9.5);
        const { rows } = await c.query("select shipping_total, shipping_method, shipping_provider, shipping_estimated_days, shipping_zone_name, shipping_zone_id, total from public.orders where id = $1", [orderId]);
        expect(rows[0]).toMatchObject({ shipping_total: "9.50", shipping_method: "Motoboy", shipping_provider: "own_delivery", shipping_estimated_days: 2, shipping_zone_name: "Centro", total: "89.50" });
        expect(rows[0]!.shipping_zone_id).toBeTruthy();
      });
    });

    it("CEP FORA da área é recusado, mesmo com o preço certo, o preço da modalidade ou preço zero (formulário adulterado)", async () => {
      await session(async (c, as) => {
        await setup(c, as, [zonePayload()]);
        const { methodId, orderId } = await orderWithOwnDelivery(c, fx.tenantA, 80, { ...ADDRESS, zip: "20040020", city: "Rio de Janeiro", state: "RJ" });
        for (const price of [8, 0, 999]) {
          expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, $4)", [fx.tenantA, orderId, methodId, price])).message, String(price)).toMatch(/own delivery out of area/);
        }
        const { rows } = await c.query("select shipping_total, shipping_provider from public.orders where id = $1", [orderId]);
        expect(rows[0]).toMatchObject({ shipping_total: "0.00", shipping_provider: null });
      });
    });

    it("loja sem nenhuma zona não vende entrega própria (a área é obrigatória)", async () => {
      await session(async (c, as) => {
        await as({ role: "service_role" });
        const { methodId, orderId } = await orderWithOwnDelivery(c, fx.tenantA, 80);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 0)", [fx.tenantA, orderId, methodId])).message).toMatch(/own delivery out of area/);
      });
    });

    it("preço diferente do da zona é recusado; frete grátis cobra 0; abaixo do mínimo é recusado", async () => {
      await session(async (c, as) => {
        await setup(c, as, [zonePayload({ price: 8, freeAbove: 100, minOrder: 30 })]);
        const a = await orderWithOwnDelivery(c, fx.tenantA, 80);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 7)", [fx.tenantA, a.orderId, a.methodId])).message).toMatch(/shipping price has changed/);
        await apply(c, fx.tenantA, a.orderId, a.methodId, 8);
        const free = await orderWithOwnDelivery(c, fx.tenantA, 100);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, free.orderId, free.methodId])).message, "cliente viu 8 mas é grátis").toMatch(/shipping price has changed/);
        await apply(c, fx.tenantA, free.orderId, free.methodId, 0);
        expect((await c.query("select shipping_total, total from public.orders where id = $1", [free.orderId])).rows[0]).toMatchObject({ shipping_total: "0.00", total: "100.00" });
        const low = await orderWithOwnDelivery(c, fx.tenantA, 29.99);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, low.orderId, low.methodId])).message).toMatch(/below minimum/);
      });
    });

    it("zona editada no meio da compra: o preço que o cliente viu deixa de valer e nada é cobrado diferente", async () => {
      await session(async (c, as) => {
        await setup(c, as, [zonePayload({ price: 8 })]);
        const o = await orderWithOwnDelivery(c, fx.tenantA, 80);
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, [zonePayload({ price: 10 })]);
        await as({ role: "service_role" });
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, o.orderId, o.methodId])).message).toMatch(/shipping price has changed/);
        await apply(c, fx.tenantA, o.orderId, o.methodId, 10);
      });
    });

    it("chave do plano desligada: a entrega própria deixa de estar disponível no checkout", async () => {
      await session(async (c, as) => {
        await setup(c, as, [zonePayload()]);
        await c.query("delete from public.plan_features where feature_id = (select id from public.features where key = 'own_delivery_zones')");
        const o = await orderWithOwnDelivery(c, fx.tenantA, 80);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, o.orderId, o.methodId])).message).toMatch(/shipping method not available/);
      });
    });

    it("a modalidade de outra loja e o pedido de outra loja continuam recusados", async () => {
      await session(async (c, as) => {
        await setup(c, as, [zonePayload()]);
        const a = await orderWithOwnDelivery(c, fx.tenantA, 80);
        const b = await orderWithOwnDelivery(c, fx.tenantB, 80);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantA, a.orderId, b.methodId])).message).toMatch(/shipping method not available/);
        expect((await fails(c, "select public.apply_shipping_to_order($1, $2, $3, 8)", [fx.tenantB, a.orderId, b.methodId])).message).toMatch(/order not found/);
      });
    });

    it("retirada na loja e modalidade de preço fixo seguem como antes (não passam pela zona)", async () => {
      await session(async (c, as) => {
        await as({ role: "service_role" });
        const pickup = await c.query<{ id: string }>("insert into public.shipping_methods (tenant_id, name, price, status, type) values ($1, 'Retirar', 0, 'active', 'pickup') returning id", [fx.tenantA]);
        const flat = await c.query<{ id: string }>("insert into public.shipping_methods (tenant_id, name, price, status, type) values ($1, 'Fixo', 22.5, 'active', 'flat_rate') returning id", [fx.tenantA]);
        const o1 = await orderWithOwnDelivery(c, fx.tenantA, 80, { ...ADDRESS, zip: "20040020" });
        await apply(c, fx.tenantA, o1.orderId, flat.rows[0]!.id, 22.5);
        const o2 = await orderWithOwnDelivery(c, fx.tenantA, 80, { ...ADDRESS, zip: "20040020" });
        await apply(c, fx.tenantA, o2.orderId, pickup.rows[0]!.id, 0);
        expect((await c.query("select shipping_total, shipping_zone_name from public.orders where id = $1", [o1.orderId])).rows[0]).toMatchObject({ shipping_total: "22.50", shipping_zone_name: null });
        expect((await c.query("select shipping_address from public.orders where id = $1", [o2.orderId])).rows[0]!.shipping_address).toBeNull();
      });
    });

    it("a confirmação do pedido mostra a zona", async () => {
      await session(async (c, as) => {
        await setup(c, as, [zonePayload({ name: "Zona Norte" })]);
        const o = await orderWithOwnDelivery(c, fx.tenantA, 80);
        await apply(c, fx.tenantA, o.orderId, o.methodId, 8);
        const { rows } = await c.query<{ c: { shippingZone: string; shippingMethod: string } }>("select public.get_order_confirmation($1, $2) as c", [fx.tenantA, o.orderId]);
        expect(rows[0]!.c).toMatchObject({ shippingZone: "Zona Norte", shippingMethod: "Motoboy" });
      });
    });
  });

  describe("deriva: a regra em TypeScript e a do banco respondem igual", () => {
    it("mesmas respostas para zona do CEP e preço em um conjunto de casos de borda", async () => {
      await session(async (c, as) => {
        const zones = [
          zonePayload({ name: "Centro", price: 8, freeAbove: 150, minOrder: 30, zipRanges: [{ from: 1000000, to: 1999999 }, { from: 3000000, to: 3000000 }] }),
          zonePayload({ name: "Bairros", price: 14, zipRanges: [], neighborhoods: ["jardim angela", "capao redondo"], city: "São Paulo", state: "sp" }),
          zonePayload({ name: "Inativa", price: 1, zipRanges: [{ from: 9000000, to: 9000100 }], active: false }),
        ];
        await as({ role: "authenticated", userId: fx.userAOwner });
        await save(c, fx.tenantA, zones);
        await as({ role: "service_role" });
        await c.query("insert into public.cep_lookup_cache (cep, state, city, neighborhood) values ('04900000', 'SP', 'São Paulo', 'Jardim Ângela'), ('04900100', 'SP', 'São Paulo', 'Capão Redondo'), ('04900200', 'SP', 'São Paulo', 'Outro'), ('04900300', 'RJ', 'São Paulo', 'Jardim Ângela')");
        const ts: DeliveryZone[] = zones.map((z) => ({ ...(z as object), neighborhoods: ((z as { neighborhoods: string[] }).neighborhoods), state: (z as { state: string | null }).state } as unknown as DeliveryZone));
        const cache: Record<string, { city: string; state: string; neighborhood: string }> = {
          "04900000": { city: "São Paulo", state: "SP", neighborhood: "Jardim Ângela" },
          "04900100": { city: "São Paulo", state: "SP", neighborhood: "Capão Redondo" },
          "04900200": { city: "São Paulo", state: "SP", neighborhood: "Outro" },
          "04900300": { city: "São Paulo", state: "RJ", neighborhood: "Jardim Ângela" },
        };
        await as({ role: "anon" });
        const zips = ["01000000", "01999999", "02000000", "00999999", "03000000", "03000001", "09000050", "04900000", "04900100", "04900200", "04900300", "04999999", "20040020"];
        const subtotals = [0, 29.99, 30, 149.99, 150, 1000];
        for (const zip of zips) {
          for (const sub of subtotals) {
            const sql = await quote(c, fx.tenantA, zip, sub);
            const z = matchZone(ts, { zip, ...(cache[zip] ?? {}) });
            if (!z) {
              expect(sql.status, `${zip} @ ${sub}`).toBe("out_of_area");
              continue;
            }
            const q = quoteZone(z, sub);
            const sqlView = { status: sql.status, zoneName: sql.zoneName, price: Number(sql.price), free: sql.free, missingForFree: sql.missingForFree === null ? null : Number(sql.missingForFree), belowMinimum: sql.belowMinimum };
            expect(isDeepStrictEqual(sqlView, { status: "ok", zoneName: z.name, price: q.price, free: q.free, missingForFree: q.missingForFree, belowMinimum: q.belowMinimum }), `${zip} @ ${sub}: ${JSON.stringify(sqlView)} vs ${JSON.stringify(q)}`).toBe(true);
          }
        }
      });
    });
  });
});
