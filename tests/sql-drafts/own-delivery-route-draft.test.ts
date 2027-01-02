/**
 * JON-266 F-1c — rascunho `docs/drafts/own-delivery-route.sql` (entregas do dia: "Saiu para entrega" e "Entregue") exercitado num
 * banco descartável. Cada teste abre uma transação, aplica o arquivo como superusuário, age como `authenticated` / `anon` /
 * `service_role` (o mesmo `SET ROLE` do PostgREST) e desfaz tudo no fim.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { expectPgError, holdDraftDdl, pool, withSuperuser } from "../integration/helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "../integration/helpers/fixtures";

const DRAFT = readFileSync("docs/drafts/own-delivery-route.sql", "utf8");

type Actor = { role: "authenticated"; userId: string } | { role: "anon" } | { role: "service_role" };
type As = (actor: Actor) => Promise<void>;

async function session<T>(fn: (c: PoolClient, as: As) => Promise<T>, draft = DRAFT): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
    await client.query(draft);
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

type OrderSeed = {
  status?: string;
  provider?: string | null;
  channel?: "gateway" | "external";
  method?: "pix" | "cash" | "card" | null;
  note?: string | null;
};

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("F-1c: entregas do dia (rascunho)", { timeout: 90_000 }, () => {
  let fx: Fixtures;
  let releaseDdl: () => Promise<void>;
  let userSupport: string;

  beforeAll(async () => {
    releaseDdl = await holdDraftDdl();
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      await giveUnlimitedPlan(c, [fx.tenantA, fx.tenantB]);
      const { rows } = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`f1c-support-${randomUUID().slice(0, 8)}@fixtures.test`]);
      userSupport = rows[0]!.id;
      await c.query("insert into public.platform_admins (user_id, role) values ($1, 'SUPPORT_AGENT')", [userSupport]);
    });
  });
  afterAll(async () => {
    await releaseDdl();
    await pool.end();
  });

  /** Pedido direto no banco (como superusuário), com o estado pedido. Telefone e nome só para provar que a auditoria não os leva. */
  async function order(c: PoolClient, tenantId: string, seed: OrderSeed = {}) {
    const channel = seed.channel ?? "gateway";
    const method = channel === "external" ? (seed.method ?? "cash") : null;
    const status = seed.status ?? "PAID";
    const payment = channel === "external" ? "EXTERNAL" : status === "PENDING" ? "PENDING" : "APPROVED";
    const r = await c.query<{ id: string }>(
      `insert into public.orders (tenant_id, order_number, status, payment_status, payment_channel, requested_payment_method, customer_name, customer_email, customer_phone,
                                  shipping_address, shipping_method, shipping_provider, subtotal, total, internal_note)
       values ($1, $2, $3, $4, $5, $6, 'Cliente Sigiloso', 'sigiloso@example.com', '11987654321',
               '{"zip":"01310100","street":"Av. Paulista","number":"1000","neighborhood":"Bela Vista","city":"São Paulo","state":"SP"}'::jsonb,
               'Motoboy', $7, 100, 100, $8) returning id`,
      [tenantId, `F1C${randomUUID().slice(0, 10)}`, status, payment, channel, method, seed.provider === undefined ? "own_delivery" : seed.provider, seed.note ?? null],
    );
    return r.rows[0]!.id;
  }

  const mark = (c: PoolClient, tenantId: string, orderId: string, step: string) =>
    c.query<{ r: { duplicate: boolean; status: string; deliveryOutAt: string | null; deliveryDoneAt: string | null } }>("select public.own_delivery_route_mark($1, $2, $3) as r", [tenantId, orderId, step]);
  const row = async (c: PoolClient, id: string) =>
    (await c.query<{ status: string; delivery_out_at: string | null; delivery_done_at: string | null; internal_note: string | null; payment_status: string }>(
      "select status, delivery_out_at, delivery_done_at, internal_note, payment_status from public.orders where id = $1",
      [id],
    )).rows[0]!;
  const audits = async (c: PoolClient, id: string) =>
    (await c.query<{ action: string; actor_type: string; before: unknown; after: unknown; reason: string | null; metadata: unknown }>(
      "select action, actor_type, before, after, reason, metadata from public.audit_logs where resource_type = 'order' and resource_id = $1 and action like 'OWN_DELIVERY_%' order by created_at, action",
      [id],
    )).rows;
  const asOwner = (as: As) => as({ role: "authenticated", userId: fx.userAOwner });

  it("a chave entra na matriz de todos os planos e o rascunho pode ser reaplicado sem erro", async () => {
    await session(async (c) => {
      await c.query(DRAFT);
      const plans = (await c.query<{ n: string }>("select count(*)::text as n from public.plans")).rows[0]!.n;
      const withKey = (await c.query<{ n: string }>("select count(*)::text as n from public.plan_features pf join public.features f on f.id = pf.feature_id where f.key = 'own_delivery_route'")).rows[0]!.n;
      expect(withKey).toBe(plans);
      expect(Number(plans)).toBeGreaterThan(0);
    });
  });

  it("saiu → entregue leva um pedido pago pela máquina de estados, grava os dois instantes e audita sem dado do cliente", async () => {
    await session(async (c, as) => {
      const id = await order(c, fx.tenantA, { status: "PAID", note: "portão azul" });
      await asOwner(as);
      const out = (await mark(c, fx.tenantA, id, "out")).rows[0]!.r;
      expect(out).toMatchObject({ duplicate: false, status: "SHIPPED" });
      expect(out.deliveryOutAt).not.toBeNull();
      expect(out.deliveryDoneAt).toBeNull();
      const done = (await mark(c, fx.tenantA, id, "delivered")).rows[0]!.r;
      expect(done).toMatchObject({ duplicate: false, status: "DELIVERED" });
      expect(done.deliveryDoneAt).not.toBeNull();

      await as({ role: "service_role" });
      const o = await row(c, id);
      expect(o.status).toBe("DELIVERED");
      expect(o.internal_note).toBe("portão azul");
      expect(o.delivery_out_at).not.toBeNull();
      expect(o.delivery_done_at).not.toBeNull();
      const log = await audits(c, id);
      expect(log.map((l) => l.action).sort()).toEqual(["OWN_DELIVERY_DELIVERED", "OWN_DELIVERY_OUT"]);
      expect(log.every((l) => l.actor_type === "user")).toBe(true);
      const text = JSON.stringify(log);
      for (const secret of ["Sigiloso", "sigiloso@example.com", "11987654321", "Paulista", "01310100"]) expect(text).not.toContain(secret);
    });
  });

  it("repetir é inofensivo: a segunda marcação devolve duplicate e não grava nem audita de novo", async () => {
    await session(async (c, as) => {
      const id = await order(c, fx.tenantA);
      await asOwner(as);
      await mark(c, fx.tenantA, id, "out");
      await as({ role: "service_role" });
      const firstOut = (await row(c, id)).delivery_out_at;
      await asOwner(as);
      expect((await mark(c, fx.tenantA, id, "out")).rows[0]!.r.duplicate).toBe(true);
      await mark(c, fx.tenantA, id, "delivered");
      await as({ role: "service_role" });
      const firstDone = (await row(c, id)).delivery_done_at;
      await asOwner(as);
      expect((await mark(c, fx.tenantA, id, "delivered")).rows[0]!.r.duplicate).toBe(true);
      await as({ role: "service_role" });
      const o = await row(c, id);
      expect(o.delivery_out_at).toEqual(firstOut);
      expect(o.delivery_done_at).toEqual(firstDone);
      expect((await audits(c, id)).length).toBe(2);
    });
  });

  it("não pula etapa nem volta atrás: entregue sem ter saído, e sair depois de entregue, são recusados", async () => {
    await session(async (c, as) => {
      const id = await order(c, fx.tenantA);
      await asOwner(as);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'delivered')", [fx.tenantA, id])).message).toMatch(/not out for delivery/);
      await mark(c, fx.tenantA, id, "out");
      await mark(c, fx.tenantA, id, "delivered");
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, id])).message).toMatch(/already delivered/);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'volta')", [fx.tenantA, id])).message).toMatch(/invalid step/);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, null)", [fx.tenantA, id])).message).toMatch(/invalid step/);
    });
  });

  it("pedido já em preparação ou já enviado por outro caminho também sai, sem repetir transição", async () => {
    await session(async (c, as) => {
      const preparing = await order(c, fx.tenantA, { status: "PREPARING" });
      const shipped = await order(c, fx.tenantA, { status: "SHIPPED" });
      await asOwner(as);
      expect((await mark(c, fx.tenantA, preparing, "out")).rows[0]!.r.status).toBe("SHIPPED");
      expect((await mark(c, fx.tenantA, shipped, "out")).rows[0]!.r.status).toBe("SHIPPED");
      expect((await mark(c, fx.tenantA, shipped, "delivered")).rows[0]!.r.status).toBe("DELIVERED");
    });
  });

  it("Pix/cartão online ainda não pago não sai; cancelado não sai nem entrega", async () => {
    await session(async (c, as) => {
      const unpaid = await order(c, fx.tenantA, { status: "PENDING", channel: "gateway" });
      const cancelled = await order(c, fx.tenantA, { status: "CANCELLED" });
      const pixExternal = await order(c, fx.tenantA, { status: "PENDING", channel: "external", method: "pix" });
      await asOwner(as);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, unpaid])).message).toMatch(/order not ready to leave/);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, pixExternal])).message).toMatch(/order not ready to leave/);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, cancelled])).message).toMatch(/order cancelled/);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'delivered')", [fx.tenantA, cancelled])).message).toMatch(/order cancelled/);
    });
  });

  it("pagamento na entrega (dinheiro ou cartão): sai sem estar pago, mas só é entregue depois de o pagamento ser confirmado", async () => {
    await session(async (c, as) => {
      for (const method of ["cash", "card"] as const) {
        const id = await order(c, fx.tenantA, { status: "PENDING", channel: "external", method });
        await asOwner(as);
        const out = (await mark(c, fx.tenantA, id, "out")).rows[0]!.r;
        expect(out.status).toBe("PENDING");
        expect(out.deliveryOutAt).not.toBeNull();
        expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'delivered')", [fx.tenantA, id])).message).toMatch(/payment not confirmed/);
        await c.query("select public.confirm_external_payment($1, $2, 'Recebido na entrega')", [fx.tenantA, id]);
        const done = (await mark(c, fx.tenantA, id, "delivered")).rows[0]!.r;
        expect(done.status).toBe("DELIVERED");
        await as({ role: "service_role" });
        expect((await row(c, id)).payment_status).toBe("APPROVED");
      }
    });
  });

  it("só pedido de ENTREGA PRÓPRIA: retirada, frete fixo e pedido sem modalidade são recusados", async () => {
    await session(async (c, as) => {
      await asOwner(as);
      for (const provider of ["pickup", "flat_rate", "melhor_envio", null]) {
        await as({ role: "service_role" });
        const id = await order(c, fx.tenantA, { provider });
        await asOwner(as);
        expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, id])).message).toMatch(/not an own delivery order/);
      }
    });
  });

  it("quem pode: dono e gerente da loja; de fora, outra loja, suporte da plataforma e anônimo não", async () => {
    await session(async (c, as) => {
      const id = await order(c, fx.tenantA);
      await as({ role: "authenticated", userId: fx.userAManager });
      await mark(c, fx.tenantA, id, "out");
      for (const actor of [{ role: "authenticated", userId: fx.userOutsider }, { role: "authenticated", userId: fx.userBOwner }, { role: "authenticated", userId: userSupport }, { role: "anon" }] as Actor[]) {
        await as(actor);
        const error = await fails(c, "select public.own_delivery_route_mark($1, $2, 'delivered')", [fx.tenantA, id]);
        expect(error.code).toBe("42501");
      }
      await as({ role: "service_role" });
      expect((await row(c, id)).delivery_done_at).toBeNull();
    });
  });

  it("2ª loja: o dono da B não marca pedido da A (nem com o id da loja B), e o pedido da A segue intacto", async () => {
    await session(async (c, as) => {
      const idA = await order(c, fx.tenantA);
      await as({ role: "authenticated", userId: fx.userBOwner });
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, idA])).code).toBe("42501");
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantB, idA])).message).toMatch(/order not found/);
      await as({ role: "service_role" });
      expect((await row(c, idA)).delivery_out_at).toBeNull();
    });
  });

  it("2ª loja, pedido já marcado: o dono da B, com o id da própria loja, não lê o estado do pedido da A nem deixa rastro na B", async () => {
    await session(async (c, as) => {
      const idA = await order(c, fx.tenantA, { status: "SHIPPED" });
      await asOwner(as);
      await mark(c, fx.tenantA, idA, "out");
      await as({ role: "authenticated", userId: fx.userBOwner });
      for (const step of ["out", "delivered"]) {
        expect((await fails(c, "select public.own_delivery_route_mark($1, $2, $3)", [fx.tenantB, idA, step])).message).toMatch(/order not found/);
      }
      await as({ role: "service_role" });
      const foreign = await c.query("select 1 from public.audit_logs where tenant_id = $1 and resource_id = $2", [fx.tenantB, idA]);
      expect(foreign.rowCount).toBe(0);
    });
  });

  it("master desliga → some: sem a chave no plano, a função e a leitura de 'habilitada' recusam; com a chave volta", async () => {
    await session(async (c, as) => {
      const id = await order(c, fx.tenantA);
      await asOwner(as);
      expect((await c.query<{ e: boolean }>("select public.own_delivery_route_enabled($1) as e", [fx.tenantA])).rows[0]!.e).toBe(true);
      await as({ role: "service_role" });
      await c.query(
        "delete from public.plan_features pf using public.features f, public.subscriptions s where f.id = pf.feature_id and f.key = 'own_delivery_route' and s.plan_id = pf.plan_id and s.tenant_id = $1",
        [fx.tenantA],
      );
      await asOwner(as);
      expect((await c.query<{ e: boolean }>("select public.own_delivery_route_enabled($1) as e", [fx.tenantA])).rows[0]!.e).toBe(false);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, id])).message).toMatch(/feature disabled/);
      await as({ role: "service_role" });
      await c.query(
        "insert into public.plan_features (plan_id, feature_id) select s.plan_id, f.id from public.subscriptions s, public.features f where s.tenant_id = $1 and f.key = 'own_delivery_route'",
        [fx.tenantA],
      );
      await asOwner(as);
      expect((await mark(c, fx.tenantA, id, "out")).rows[0]!.r.status).toBe("SHIPPED");
    });
  });

  it("chave inativa na matriz e assinatura cancelada também desligam", async () => {
    await session(async (c, as) => {
      const id = await order(c, fx.tenantA);
      await as({ role: "service_role" });
      await c.query("update public.features set is_active = false where key = 'own_delivery_route'");
      await asOwner(as);
      expect((await c.query<{ e: boolean }>("select public.own_delivery_route_enabled($1) as e", [fx.tenantA])).rows[0]!.e).toBe(false);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, id])).message).toMatch(/feature disabled/);
      await as({ role: "service_role" });
      await c.query("update public.features set is_active = true where key = 'own_delivery_route'");
      await c.query("update public.subscriptions set status = 'cancelled' where tenant_id = $1", [fx.tenantA]);
      await asOwner(as);
      expect((await c.query<{ e: boolean }>("select public.own_delivery_route_enabled($1) as e", [fx.tenantA])).rows[0]!.e).toBe(false);
      expect((await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, id])).message).toMatch(/feature disabled/);
    });
  });

  it("a função pública não é executável por anon; anônimo nem vê o pedido", async () => {
    await session(async (c, as) => {
      const grants = await c.query<{ anon: boolean; authenticated: boolean; fn_enabled_anon: boolean }>(
        `select has_function_privilege('anon', 'public.own_delivery_route_mark(uuid, uuid, text)', 'execute') as anon,
                has_function_privilege('authenticated', 'public.own_delivery_route_mark(uuid, uuid, text)', 'execute') as authenticated,
                has_function_privilege('anon', 'public.own_delivery_route_enabled(uuid)', 'execute') as fn_enabled_anon`,
      );
      expect(grants.rows[0]).toEqual({ anon: false, authenticated: true, fn_enabled_anon: true });
      const id = await order(c, fx.tenantA);
      await as({ role: "anon" });
      const error = await fails(c, "select public.own_delivery_route_mark($1, $2, 'out')", [fx.tenantA, id]);
      expect(error.code).toBe("42501");
    });
  });
});
