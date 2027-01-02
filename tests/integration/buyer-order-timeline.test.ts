/**
 * JON-222 visual 5, parte A: datas da linha do tempo do comprador.
 *
 * A página do pedido lê com service_role depois da prova de posse, e
 * service_role não lê audit_logs nem payments. `buyer_order_timeline_events`
 * devolve só as datas da linha, só para service_role, e só quando o pedido é
 * da loja informada.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

import { asActor, withSuperuser } from "./helpers/db";
import { buildFixtures, type Fixtures } from "./helpers/fixtures";

const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Linha do tempo do comprador (JON-222 visual 5)", () => {
  let fx: Fixtures;

  const service = (sql: string, params: unknown[] = []) => asActor({ role: "service_role" }, (c) => c.query(sql, params), { commit: true });
  const events = async (tenantId: string, orderId: string) =>
    (await service("select public.buyer_order_timeline_events($1, $2) as e", [tenantId, orderId])).rows[0]!.e as Record<string, unknown> | null;

  async function newOrder(tenantId: string) {
    return withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente Sintético', 'cliente@example.test', '11912345678', $3, 120, 120) returning id`,
        [tenantId, `PED${randomUUID()}`, ADDRESS],
      );
      return rows[0]!.id;
    });
  }

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  it("só service_role executa; anon e lojista recebem recusa", async () => {
    const orderId = await newOrder(fx.tenantA);
    for (const actor of [{ role: "anon" as const }, { role: "authenticated" as const, userId: fx.userAOwner }]) {
      await expect(asActor(actor, (c) => c.query("select public.buyer_order_timeline_events($1, $2)", [fx.tenantA, orderId]))).rejects.toThrow(/permission denied/);
    }
    expect(await events(fx.tenantA, orderId)).not.toBeNull();
  });

  it("mudanças de status em ordem, pagamento aprovado e reembolso; só as chaves de data, sem nota interna", async () => {
    const orderId = await newOrder(fx.tenantA);
    await service("select create_payment_for_order($1, $2, 'mercadopago')", [fx.tenantA, orderId]);
    await service("select attach_payment_preference($1, $2, $3)", [fx.tenantA, orderId, `pref-${randomUUID()}`]);
    await service("select apply_payment_update($1, $2, 'mercadopago', $3, 'APPROVED', 'pix', 120)", [fx.tenantA, orderId, `mp-${randomUUID()}`]);
    await withSuperuser((c) => c.query("update public.orders set status = 'PREPARING', internal_note = 'nota interna sintética' where id = $1", [orderId]));

    const before = await events(fx.tenantA, orderId);
    expect(Object.keys(before!).sort()).toEqual(["paid_at", "payment_confirmed_at", "refunded_at", "status_changes"]);
    expect(before!.paid_at).toEqual(expect.any(String));
    expect(before!.refunded_at).toBeNull();
    const changes = before!.status_changes as { status: string; at: string }[];
    expect(changes.map((change) => change.status)).toEqual(["PAID", "PREPARING"]);
    expect(changes.every((change) => Object.keys(change).sort().join() === "at,status")).toBe(true);
    expect(JSON.stringify(before)).not.toContain("nota interna");

    await service("select apply_payment_update($1, $2, 'mercadopago', $3, 'REFUNDED', 'pix', 120)", [fx.tenantA, orderId, `mp-${randomUUID()}`]);
    const refundedAt = (await events(fx.tenantA, orderId))!.refunded_at;
    expect(refundedAt).toEqual(expect.any(String));
    // A data vem do registro do reembolso, não de payments.updated_at: uma atualização posterior não a muda.
    await withSuperuser((c) => c.query("update public.payments set updated_at = now() + interval '1 hour' where order_id = $1", [orderId]));
    expect((await events(fx.tenantA, orderId))!.refunded_at).toBe(refundedAt);
  });

  it("pedido de outra loja: nada", async () => {
    const orderId = await newOrder(fx.tenantA);
    await withSuperuser((c) => c.query("update public.orders set status = 'PAID' where id = $1", [orderId]));
    expect(await events(fx.tenantB, orderId)).toBeNull();
  });
});
