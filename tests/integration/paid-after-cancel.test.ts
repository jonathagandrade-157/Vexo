/**
 * JON-222 rev4 — pagamento recebido em pedido cancelado.
 *
 * Banco real, caminho do webhook (`apply_payment_update`). A condição do
 * aviso é a mesma da lista e do card do painel (`withPaidAfterCancel` em
 * `features/orders/data.ts`): pedido `CANCELLED` com `payment_status`
 * `APPROVED`, lida pela sessão do lojista sob a RLS de `orders`.
 * A decisão atual é preservada: o pedido não reabre, o estoque não baixa e
 * o título não é liquidado.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PAID_AFTER_CANCEL_ORDER_STATUS, PAID_AFTER_CANCEL_PAYMENT_STATUS } from "@/features/orders/paid-after-cancel";

import { asActor, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, type Fixtures } from "./helpers/fixtures";

const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Pagamento recebido em pedido cancelado (JON-222 rev4)", () => {
  let fx: Fixtures;

  const service = (sql: string, params: unknown[] = []) =>
    asActor({ role: "service_role" }, (c) => c.query(sql, params), { commit: true });
  const apply = (orderId: string, externalId: string, status: string) =>
    service("select apply_payment_update($1, $2, 'mercadopago', $3, $4, 'pix', 120)", [fx.tenantA, orderId, externalId, status]);
  const cancel = (orderId: string) =>
    withSuperuser((c) => c.query("update public.orders set status = 'CANCELLED' where id = $1", [orderId]));

  async function newOrder(tenantId = fx.tenantA) {
    const orderId = await withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente Sintético', 'cliente@example.test', '11912345678', $3, 120, 120) returning id`,
        [tenantId, `PED${randomUUID()}`, ADDRESS],
      );
      return rows[0]!.id;
    });
    await asActor({ role: "service_role" }, (c) => c.query("select create_payment_for_order($1, $2, 'mercadopago')", [tenantId, orderId]), { commit: true });
    await asActor({ role: "service_role" }, (c) => c.query("select attach_payment_preference($1, $2, $3)", [tenantId, orderId, `pref-${randomUUID()}`]), { commit: true });
    return orderId;
  }

  /** O que o lojista vê com o filtro da lista (mesma condição do card), na própria sessão. */
  async function flaggedFor(userId: string, tenantId: string) {
    const { rows } = await asActor({ role: "authenticated", userId }, (c) =>
      c.query<{ id: string }>(
        "select id from public.orders where tenant_id = $1 and status = $2 and payment_status = $3",
        [tenantId, PAID_AFTER_CANCEL_ORDER_STATUS, PAID_AFTER_CANCEL_PAYMENT_STATUS],
      ),
    );
    return rows.map((r) => r.id);
  }

  async function finance(orderId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ status: string; paid_cents: string; settlements: number }>(
        `select t.status, t.paid_cents::text,
                (select count(*)::int from public.finance_settlements s where s.title_id = t.id) as settlements
           from public.finance_titles t where t.source_type = 'site_order' and t.source_id = $1 and t.installment = 1`,
        [orderId],
      ),
    );
    return rows[0];
  }

  async function order(orderId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ status: string; payment_status: string; payments: number }>(
        `select o.status, o.payment_status, (select count(*)::int from public.payments where order_id = o.id) as payments
           from public.orders o where o.id = $1`,
        [orderId],
      ),
    );
    return rows[0]!;
  }

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    await pool.end();
  });

  it("cancelado e depois aprovado: aparece para o lojista; pedido, estoque e financeiro não mudam", async () => {
    const id = await newOrder();
    await apply(id, `mp-${randomUUID()}`, "CANCELLED");
    await cancel(id);
    expect(await flaggedFor(fx.userAOwner, fx.tenantA)).not.toContain(id);

    await apply(id, `mp-${randomUUID()}`, "APPROVED");
    expect(await flaggedFor(fx.userAOwner, fx.tenantA)).toContain(id);
    expect(await order(id)).toMatchObject({ status: "CANCELLED", payment_status: "APPROVED" });
    expect(await finance(id)).toMatchObject({ status: "cancelled", paid_cents: "0", settlements: 0 });
  });

  it("notificação de aprovação repetida: continua um aviso só, sem pagamento duplicado", async () => {
    const id = await newOrder();
    await apply(id, `mp-${randomUUID()}`, "CANCELLED");
    await cancel(id);
    const external = `mp-${randomUUID()}`;
    await apply(id, external, "APPROVED");
    await apply(id, external, "APPROVED");
    await apply(id, external, "APPROVED");

    const flagged = await flaggedFor(fx.userAOwner, fx.tenantA);
    expect(flagged.filter((x) => x === id)).toHaveLength(1);
    expect(await order(id)).toMatchObject({ status: "CANCELLED", payment_status: "APPROVED", payments: 1 });
    expect(await finance(id)).toMatchObject({ status: "cancelled", settlements: 0 });
  });

  it("reembolso posterior tira o aviso; aprovação antiga atrasada não o traz de volta", async () => {
    const id = await newOrder();
    await apply(id, `mp-${randomUUID()}`, "CANCELLED");
    await cancel(id);
    const external = `mp-${randomUUID()}`;
    await apply(id, external, "APPROVED");
    expect(await flaggedFor(fx.userAOwner, fx.tenantA)).toContain(id);

    await apply(id, external, "REFUNDED");
    expect(await flaggedFor(fx.userAOwner, fx.tenantA)).not.toContain(id);
    expect(await order(id)).toMatchObject({ status: "CANCELLED", payment_status: "REFUNDED" });

    await apply(id, external, "APPROVED");
    expect(await flaggedFor(fx.userAOwner, fx.tenantA)).not.toContain(id);
  });

  it("isolamento: a dona de outra loja e quem é de fora não veem o aviso da loja A", async () => {
    const id = await newOrder();
    await apply(id, `mp-${randomUUID()}`, "CANCELLED");
    await cancel(id);
    await apply(id, `mp-${randomUUID()}`, "APPROVED");

    expect(await flaggedFor(fx.userAOwner, fx.tenantA)).toContain(id);
    expect(await flaggedFor(fx.userBOwner, fx.tenantA)).toEqual([]);
    expect(await flaggedFor(fx.userBOwner, fx.tenantB)).not.toContain(id);
    expect(await flaggedFor(fx.userOutsider, fx.tenantA)).toEqual([]);
  });

  it("pedido normal pago não tem aviso; pedido cancelado sem pagamento também não", async () => {
    const paid = await newOrder();
    await apply(paid, `mp-${randomUUID()}`, "APPROVED");
    expect(await order(paid)).toMatchObject({ status: "PAID", payment_status: "APPROVED" });

    const unpaid = await newOrder();
    await apply(unpaid, `mp-${randomUUID()}`, "REJECTED");
    await cancel(unpaid);

    const flagged = await flaggedFor(fx.userAOwner, fx.tenantA);
    expect(flagged).not.toContain(paid);
    expect(flagged).not.toContain(unpaid);
  });

  it("pago e depois cancelado pelo lojista também avisa (o dinheiro está com a loja)", async () => {
    const id = await newOrder();
    await apply(id, `mp-${randomUUID()}`, "APPROVED");
    await cancel(id);
    expect(await flaggedFor(fx.userAOwner, fx.tenantA)).toContain(id);
  });
});
