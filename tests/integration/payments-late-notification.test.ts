/**
 * JON-222 etapa 5 — conciliação do Mercado Pago com notificação atrasada.
 *
 * Sequência no banco real: o webhook de aprovação se perde, a conciliação
 * (cron) encontra o pagamento parado e aplica a aprovação. Depois chegam,
 * atrasadas, a mesma aprovação, uma notificação antiga ainda "pendente" e
 * a recusa de outra tentativa do mesmo pedido. Aceite: o pedido é pago uma
 * vez, a data de pagamento não muda, aprovado não regride, sai da fila de
 * conciliação e a auditoria registra uma aprovação só.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, type Fixtures } from "./helpers/fixtures";

const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Mercado Pago: conciliação e notificação atrasada (JON-222)", () => {
  let fx: Fixtures;

  const service = <T,>(sql: string, params: unknown[] = []) =>
    asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const apply = (orderId: string, externalId: string, status: string, amount: number) =>
    service("select apply_payment_update($1, $2, 'mercadopago', $3, $4, 'pix', $5)", [fx.tenantA, orderId, externalId, status, amount]);
  const stale = async () =>
    (await service<{ order_id: string }>("select order_id from list_stale_pending_gateway_payments(now() - interval '30 minutes', 500)")).rows.map((r) => r.order_id);
  async function state(orderId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ status: string; payment_status: string; pay_status: string; external_id: string; paid_at: Date | null; payments: number }>(
        `select o.status, o.payment_status, p.status as pay_status, p.external_id, p.paid_at,
                (select count(*)::int from public.payments where order_id = o.id) as payments
           from public.orders o join public.payments p on p.order_id = o.id where o.id = $1`,
        [orderId],
      ),
    );
    return rows[0]!;
  }

  async function newPendingOrder(preference: string) {
    const orderId = await withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente Sintético', 'cliente@example.test', '11912345678', $3, 120, 120) returning id`,
        [fx.tenantA, `PED${randomUUID()}`, ADDRESS],
      );
      return rows[0]!.id;
    });
    await service("select create_payment_for_order($1, $2, 'mercadopago')", [fx.tenantA, orderId]);
    await service("select attach_payment_preference($1, $2, $3)", [fx.tenantA, orderId, preference]);
    return orderId;
  }

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    await pool.end();
  });

  it("aprovação perdida → conciliação aplica; notificações atrasadas não duplicam nem regridem", async () => {
    const orderId = await withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente Sintético', 'cliente@example.test', '11912345678', $3, 120, 120) returning id`,
        [fx.tenantA, `PED${randomUUID()}`, ADDRESS],
      );
      return rows[0]!.id;
    });
    await service("select create_payment_for_order($1, $2, 'mercadopago')", [fx.tenantA, orderId]);
    await service("select attach_payment_preference($1, $2, 'pref-sintetica-1')", [fx.tenantA, orderId]);
    // O webhook de aprovação nunca chegou: 45 minutos depois o pagamento continua pendente.
    await withSuperuser((c) => c.query("update public.payments set created_at = now() - interval '45 minutes' where order_id = $1", [orderId]));
    expect(await stale()).toContain(orderId);

    // Conciliação: buscou pelo external_reference e achou o pagamento aprovado.
    await apply(orderId, "mp-pay-late-1", "APPROVED", 120);
    const reconciled = await state(orderId);
    expect(reconciled).toMatchObject({ status: "PAID", payment_status: "APPROVED", pay_status: "APPROVED", external_id: "mp-pay-late-1", payments: 1 });
    expect(reconciled.paid_at).not.toBeNull();
    expect(await stale()).not.toContain(orderId);

    // Atrasadas: a mesma aprovação, uma notificação antiga "pendente" e a recusa de outra tentativa.
    await apply(orderId, "mp-pay-late-1", "APPROVED", 120);
    await apply(orderId, "mp-pay-late-1", "PENDING", 120);
    await apply(orderId, "mp-pay-late-0", "REJECTED", 120);

    const after = await state(orderId);
    expect(after).toMatchObject({ status: "PAID", payment_status: "APPROVED", pay_status: "APPROVED", external_id: "mp-pay-late-1", payments: 1 });
    expect(after.paid_at!.getTime()).toBe(reconciled.paid_at!.getTime());
    expect(await stale()).not.toContain(orderId);

    // Auditoria por pagamento, só quando o status muda: uma aprovação, nenhuma regressão.
    const { rows: audit } = await withSuperuser((c) =>
      c.query<{ action: string }>(
        `select action from public.audit_logs
          where tenant_id = $1 and resource_type = 'payment' and resource_id = (select id::text from public.payments where order_id = $2)
          order by created_at`,
        [fx.tenantA, orderId],
      ),
    );
    expect(audit.map((a) => a.action)).toEqual(["PAYMENT_CREATED", "PAYMENT_APPROVED"]);
  });
  it("reembolso é final: um APPROVED antigo que chega depois do REFUNDED não volta o pedido para pago", async () => {
    const orderId = await newPendingOrder("pref-sintetica-reembolso");
    await apply(orderId, "mp-pay-ref-1", "APPROVED", 120);
    await apply(orderId, "mp-pay-ref-1", "REFUNDED", 120);
    const refunded = await state(orderId);
    expect(refunded).toMatchObject({ payment_status: "REFUNDED", pay_status: "REFUNDED", payments: 1 });

    // Corrida entre leituras do gateway: a notificação antiga de aprovação chega por último.
    await apply(orderId, "mp-pay-ref-1", "APPROVED", 120);
    const after = await state(orderId);
    expect(after).toMatchObject({ status: refunded.status, payment_status: "REFUNDED", pay_status: "REFUNDED", payments: 1 });
    expect(after.paid_at?.getTime()).toBe(refunded.paid_at?.getTime());
  });

  it("recusado ou cancelado ainda pode ser aprovado depois (nova tentativa do cliente)", async () => {
    for (const first of ["REJECTED", "CANCELLED"]) {
      const orderId = await newPendingOrder(`pref-sintetica-${first.toLowerCase()}`);
      await apply(orderId, `mp-pay-${first}-1`, first, 120);
      expect(await state(orderId)).toMatchObject({ payment_status: first, pay_status: first });
      await apply(orderId, `mp-pay-${first}-2`, "APPROVED", 120);
      expect(await state(orderId)).toMatchObject({ status: "PAID", payment_status: "APPROVED", pay_status: "APPROVED", external_id: `mp-pay-${first}-2` });
    }
  });
  /** Segura uma transação com a notificação `first` aplicada (sem commit) enquanto `second` chega por outra conexão. */
  async function race(orderId: string, first: [string, string], second: [string, string]) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    const a = asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("select apply_payment_update($1, $2, 'mercadopago', $3, $4, 'pix', 120)", [fx.tenantA, orderId, first[0], first[1]]);
        holding();
        await gate;
      },
      { commit: true },
    );
    await held;
    const b = apply(orderId, second[0], second[1], 120);
    // B precisa estar de fato esperando a trava de A, não só agendada.
    for (let i = 0; i < 100; i++) {
      const { rows } = await withSuperuser((c) =>
        c.query<{ n: number }>(
          "select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and state = 'active' and query like '%apply_payment_update%'",
        ),
      );
      if (rows[0]!.n >= 1) break;
      if (i === 99) throw new Error("a segunda notificação não chegou a esperar a trava");
      await new Promise((r) => setTimeout(r, 50));
    }
    release();
    await a;
    await b;
  }

  async function approvedOrder(preference: string) {
    const orderId = await newPendingOrder(preference);
    await apply(orderId, "mp-pay-race", "APPROVED", 120);
    return orderId;
  }

  it("corrida real: reembolso segurando a trava e aprovação antiga chegando junto → fica REFUNDED", async () => {
    const orderId = await approvedOrder("pref-corrida-1");
    await race(orderId, ["mp-pay-race", "REFUNDED"], ["mp-pay-race", "APPROVED"]);
    expect(await state(orderId)).toMatchObject({ payment_status: "REFUNDED", pay_status: "REFUNDED", payments: 1 });
  });

  it("corrida real no outro sentido: aprovação antiga segurando a trava e reembolso chegando junto → fica REFUNDED", async () => {
    const orderId = await approvedOrder("pref-corrida-2");
    await race(orderId, ["mp-pay-race", "APPROVED"], ["mp-pay-race", "REFUNDED"]);
    expect(await state(orderId)).toMatchObject({ payment_status: "REFUNDED", pay_status: "REFUNDED", payments: 1 });
  });

  it("a preference sobrevive ao webhook e ao reenvio do checkout (Pagar agora reabre a MESMA)", async () => {
    const orderId = await newPendingOrder("pref-fluxo-1");
    const pref = async () =>
      (await withSuperuser((c) => c.query<{ preference_id: string | null; external_id: string | null; status: string }>(
        "select preference_id, external_id, status from public.payments where order_id = $1",
        [orderId],
      ))).rows[0]!;
    expect(await pref()).toEqual({ preference_id: "pref-fluxo-1", external_id: "pref-fluxo-1", status: "PENDING" });

    // Pix gerado e depois recusado: o webhook grava o id do PAGAMENTO em external_id.
    await apply(orderId, "mp-pay-fluxo-1", "PENDING", 120);
    await apply(orderId, "mp-pay-fluxo-1", "REJECTED", 120);
    expect(await pref()).toEqual({ preference_id: "pref-fluxo-1", external_id: "mp-pay-fluxo-1", status: "REJECTED" });

    // Reenvio do checkout para o mesmo pedido: a cobrança volta a pendente sem perder a preference.
    await service("select create_payment_for_order($1, $2, 'mercadopago')", [fx.tenantA, orderId]);
    expect(await pref()).toEqual({ preference_id: "pref-fluxo-1", external_id: null, status: "PENDING" });
  });
  /** Título a receber do pedido no financeiro e suas liquidações (migration 20261222290000). */
  async function finance(orderId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ status: string; paid_cents: string; amount_cents: string; settlements: number; settled_cents: string | null }>(
        `select t.status, t.paid_cents::text, t.amount_cents::text,
                (select count(*)::int from public.finance_settlements s where s.title_id = t.id) as settlements,
                (select sum(amount_cents)::text from public.finance_settlements s where s.title_id = t.id) as settled_cents
           from public.finance_titles t where t.source_type = 'site_order' and t.source_id = $1 and t.installment = 1`,
        [orderId],
      ),
    );
    return rows[0]!;
  }
  const PAID_IN_FULL = { status: "paid", paid_cents: "12000", amount_cents: "12000", settlements: 1, settled_cents: "12000" };

  it.each(["REJECTED", "CANCELLED"])("pago depois de %s: o financeiro reabre o título e liquida uma vez o valor total", async (first) => {
    const orderId = await newPendingOrder(`pref-fin-${first}`);
    await apply(orderId, "mp-pay-fin-1", first, 120);
    expect(await finance(orderId)).toMatchObject({ status: "cancelled", settlements: 0 });

    await apply(orderId, "mp-pay-fin-2", "APPROVED", 120);
    expect(await state(orderId)).toMatchObject({ status: "PAID", payment_status: "APPROVED" });
    expect(await finance(orderId)).toEqual(PAID_IN_FULL);

    // Notificação repetida e conciliação atrasada não duplicam a liquidação.
    await apply(orderId, "mp-pay-fin-2", "APPROVED", 120);
    expect(await finance(orderId)).toEqual(PAID_IN_FULL);

    // Margem: uma venda ativa, com o recebimento do título; o resumo de vendas conta o pedido PAID.
    const margins = await withSuperuser((c) =>
      c.query<{ status: string }>("select status from public.sale_margins where source_type = 'site_order' and source_id = $1", [orderId]),
    );
    expect(margins.rows).toEqual([{ status: "active" }]);
  });

  it.each(["REJECTED", "CANCELLED"])(
    "nova tentativa passando por PENDING depois de %s (Pix/boleto, cartão em análise): reabre no PENDING e liquida uma vez na aprovação",
    async (first) => {
      const orderId = await newPendingOrder(`pref-fin-pend-${first}`);
      await apply(orderId, "mp-pay-pend-1", first, 120);
      expect(await finance(orderId)).toMatchObject({ status: "cancelled", settlements: 0 });

      // Nova cobrança aguardando: o contas a receber volta a mostrar o valor em aberto.
      await apply(orderId, "mp-pay-pend-2", "PENDING", 120);
      expect(await state(orderId)).toMatchObject({ status: "PENDING", payment_status: "PENDING" });
      expect(await finance(orderId)).toMatchObject({ status: "open", paid_cents: "0", settlements: 0 });

      await apply(orderId, "mp-pay-pend-2", "APPROVED", 120);
      expect(await state(orderId)).toMatchObject({ status: "PAID", payment_status: "APPROVED" });
      expect(await finance(orderId)).toEqual(PAID_IN_FULL);
      await apply(orderId, "mp-pay-pend-2", "APPROVED", 120);
      expect(await finance(orderId)).toEqual(PAID_IN_FULL);
      const margins = await withSuperuser((c) =>
        c.query<{ status: string }>("select status from public.sale_margins where source_type = 'site_order' and source_id = $1", [orderId]),
      );
      expect(margins.rows).toEqual([{ status: "active" }]);
    },
  );

  it("PENDING seguido de nova recusa cancela de novo, sem liquidação; a tentativa seguinte ainda liquida uma vez", async () => {
    const orderId = await newPendingOrder("pref-fin-pend-recusa");
    await apply(orderId, "mp-pay-pr-1", "REJECTED", 120);
    await apply(orderId, "mp-pay-pr-2", "PENDING", 120);
    expect(await finance(orderId)).toMatchObject({ status: "open", settlements: 0 });
    await apply(orderId, "mp-pay-pr-2", "REJECTED", 120);
    expect(await finance(orderId)).toMatchObject({ status: "cancelled", paid_cents: "0", settlements: 0 });
    await apply(orderId, "mp-pay-pr-3", "PENDING", 120);
    await apply(orderId, "mp-pay-pr-3", "APPROVED", 120);
    expect(await finance(orderId)).toEqual(PAID_IN_FULL);
    const titles = await withSuperuser((c) =>
      c.query<{ n: number }>("select count(*)::int as n from public.finance_titles where source_type = 'site_order' and source_id = $1", [orderId]),
    );
    expect(titles.rows[0]!.n).toBe(1);
  });

  it("pedido cancelado pelo lojista: PENDING e aprovação atrasados não reabrem o título", async () => {
    const orderId = await newPendingOrder("pref-fin-cancelado-pend");
    await apply(orderId, "mp-pay-cp-1", "REJECTED", 120);
    await withSuperuser((c) => c.query("update public.orders set status = 'CANCELLED' where id = $1", [orderId]));
    await apply(orderId, "mp-pay-cp-2", "PENDING", 120);
    expect(await finance(orderId)).toMatchObject({ status: "cancelled", settlements: 0 });
    await apply(orderId, "mp-pay-cp-2", "APPROVED", 120);
    expect(await state(orderId)).toMatchObject({ status: "CANCELLED" });
    expect(await finance(orderId)).toMatchObject({ status: "cancelled", settlements: 0, paid_cents: "0" });
  });

  it("pedido cancelado pelo lojista não reabre o título quando chega uma aprovação atrasada", async () => {
    const orderId = await newPendingOrder("pref-fin-cancelado");
    await apply(orderId, "mp-pay-fin-3", "CANCELLED", 120);
    await withSuperuser((c) => c.query("update public.orders set status = 'CANCELLED' where id = $1", [orderId]));
    await apply(orderId, "mp-pay-fin-4", "APPROVED", 120);
    expect(await finance(orderId)).toMatchObject({ status: "cancelled", settlements: 0, paid_cents: "0" });
  });

  it("reembolsado continua estornado (o reembolso é final e não reabre o título)", async () => {
    const orderId = await newPendingOrder("pref-fin-reembolso");
    await apply(orderId, "mp-pay-fin-5", "APPROVED", 120);
    expect(await finance(orderId)).toEqual(PAID_IN_FULL);
    await apply(orderId, "mp-pay-fin-5", "REFUNDED", 120);
    await apply(orderId, "mp-pay-fin-5", "APPROVED", 120);
    expect(await finance(orderId)).toMatchObject({ status: "cancelled", paid_cents: "0", settlements: 2, settled_cents: "0" });
  });
});
