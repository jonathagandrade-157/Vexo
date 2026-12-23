/**
 * JON-222 — "Pagar agora" na página do pedido online pendente.
 *
 * Roda resumePaymentAction e resumePaymentForOrder de verdade, com banco em
 * memória e gateway simulado. O banco imita as funções SQL:
 * attach_payment_preference grava a preference em external_id E em
 * preference_id; apply_payment_update (webhook) sobrescreve só external_id
 * com o id do PAGAMENTO (migrations 20260817220043 e 20261222410000).
 *
 * Aceite: retoma a cobrança do MESMO pedido, sem criar pedido, baixa ou
 * cobrança nova; a chave continua `vexo-order-<id>`; depois de uma recusa
 * notificada pelo webhook, reabre a MESMA preference; com Pix ou boleto em
 * processamento, ou pagamento já aprovado no gateway, não oferece outra
 * tentativa; falha ao consultar o gateway não redireciona; aprovado,
 * reembolsado, cancelado e pedido do WhatsApp não são pagáveis; prova
 * assinada e limite de taxa são conferidos na Action; 409 sem link
 * recuperável orienta o cliente sem trocar a chave.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;push;${url};307;` });
  },
}));
vi.mock("@/features/storefront/resolve-tenant", () => ({ resolveStorefrontTenant: vi.fn() }));
vi.mock("@/features/checkout/rate-limit", () => ({ checkCheckoutRateLimit: vi.fn() }));
vi.mock("@/features/checkout/order-access", () => ({
  verifyOrderAccess: vi.fn(),
  orderConfirmationPath: (slug: string, _tenant: string, orderId: string) => `/loja/${slug}/pedido/${orderId}`,
}));
vi.mock("@/lib/env", () => ({ getPublicEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://loja.test" }) }));
vi.mock("@/lib/payments/vault", () => ({ getPaymentCredentials: vi.fn(async () => ({ accessToken: "token-sintetico" })) }));
vi.mock("@/lib/payments/registry", () => ({ getGateway: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: vi.fn(), createSupabasePublicClient: vi.fn() }));

import { checkCheckoutRateLimit } from "@/features/checkout/rate-limit";
import { verifyOrderAccess } from "@/features/checkout/order-access";
import { resumePaymentAction } from "@/features/checkout/resume-payment-action";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { PaymentConflictError, type CreatePaymentInput, type NormalizedPaymentStatus } from "@/lib/payments/gateway";
import { getGateway } from "@/lib/payments/registry";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const ORDER = "33333333-3333-4333-8333-333333333333";
const SLUG = "loja";
const TOKEN = "prova-assinada";
const KEY = `vexo-order-${ORDER}`;

type Order = { status: string; payment_status: string; order_source: string; customer_email: string; total: number; order_number: string };
type Payment = { provider: string; external_id: string | null; preference_id: string | null; status: string; amount: number };
let db: { orders: Map<string, Order>; payments: Map<string, Payment>; ordersCreated: number; stockMoves: number };
let gw: ReturnType<typeof simulatedGateway>;

function simulatedGateway() {
  const g = {
    preferences: new Map<string, { url: string; reference: string }>(),
    /** Tentativas de pagamento no gateway para o pedido (o que /v1/payments/search devolve). */
    attempts: [] as NormalizedPaymentStatus[],
    created: [] as CreatePaymentInput[],
    conflict: false,
    searchFails: false,
    gateway: {
      createPayment: vi.fn(async (input: CreatePaymentInput) => {
        g.created.push(input);
        if (g.conflict) throw new PaymentConflictError();
        const id = `pref-${g.preferences.size + 1}`;
        g.preferences.set(id, { url: `https://gateway.test/checkout/${id}`, reference: input.orderId });
        return { externalId: id, checkoutUrl: `https://gateway.test/checkout/${id}` };
      }),
      getCheckoutUrl: vi.fn(async (_token: string, externalId: string, expectedReference: string) => {
        const pref = g.preferences.get(externalId);
        return pref && pref.reference === expectedReference ? pref.url : null;
      }),
      listPaymentStatuses: vi.fn(async () => {
        if (g.searchFails) throw new Error("mercadopago: search payment failed (503)");
        return [...g.attempts];
      }),
    },
  };
  return g;
}

/** O que apply_payment_update faz com a linha: external_id vira o id do pagamento; preference_id fica. */
function webhook(paymentId: string, status: NormalizedPaymentStatus) {
  const p = db.payments.get(ORDER)!;
  p.external_id = paymentId;
  p.status = status;
  db.orders.get(ORDER)!.payment_status = status;
  gw.attempts.unshift(status);
}

function serviceClient() {
  return {
    rpc: vi.fn(async (name: string, args: { p_order_id: string; p_external_id?: string }) => {
      if (name === "create_payment_for_order") {
        const existing = db.payments.get(args.p_order_id);
        // unique(order_id): nunca uma segunda linha; o upsert mantém preference_id.
        db.payments.set(args.p_order_id, {
          provider: "mercadopago",
          external_id: null,
          preference_id: existing?.preference_id ?? null,
          status: "PENDING",
          amount: db.orders.get(args.p_order_id)!.total,
        });
        return { error: null };
      }
      if (name === "attach_payment_preference") {
        const p = db.payments.get(args.p_order_id)!;
        p.external_id = args.p_external_id!;
        p.preference_id = args.p_external_id!;
        return { error: null };
      }
      throw new Error(`rpc inesperada: ${name}`);
    }),
    from: vi.fn((table: string) => {
      const filters: Record<string, string> = {};
      const builder = {
        select: () => builder,
        eq: (column: string, value: string) => {
          filters[column] = value;
          return builder;
        },
        maybeSingle: async () => {
          if (filters.tenant_id !== TENANT) return { data: null, error: null };
          if (table === "orders") return { data: db.orders.get(filters.id!) ?? null, error: null };
          if (table === "payments") return { data: db.payments.get(filters.order_id!) ?? null, error: null };
          throw new Error(`tabela inesperada: ${table}`);
        },
      };
      return builder;
    }),
  };
}

function order(overrides: Partial<Order> = {}): Order {
  return { status: "PENDING", payment_status: "PENDING", order_source: "vexo_checkout", customer_email: "cliente@example.test", total: 120, order_number: "1001", ...overrides };
}

async function payNow(token = TOKEN) {
  try {
    return { state: await resumePaymentAction(SLUG, ORDER, token), redirectedTo: null as string | null };
  } catch (error) {
    const digest = (error as { digest?: string }).digest ?? "";
    if (!digest.startsWith("NEXT_REDIRECT")) throw error;
    return { state: null, redirectedTo: digest.split(";")[2]! };
  }
}

function expectNothingNew() {
  expect(db.ordersCreated).toBe(0);
  expect(db.stockMoves).toBe(0);
  expect(db.payments.size).toBeLessThanOrEqual(1);
  for (const input of gw.created) expect(input.idempotencyKey).toBe(KEY);
}

/** Checkout criou a cobrança e gravou a preference (caminho normal). */
async function checkoutCreatedPreference() {
  db.payments.set(ORDER, { provider: "mercadopago", external_id: null, preference_id: null, status: "PENDING", amount: 120 });
  const first = await payNow(); // mesmo caminho do checkout: cria com a chave do pedido e grava
  expect(first.redirectedTo).toBe("https://gateway.test/checkout/pref-1");
  vi.mocked(gw.gateway.createPayment).mockClear();
  gw.created.length = 0;
}

beforeEach(() => {
  vi.clearAllMocks();
  db = { orders: new Map([[ORDER, order()]]), payments: new Map(), ordersCreated: 0, stockMoves: 0 };
  gw = simulatedGateway();
  vi.mocked(resolveStorefrontTenant).mockResolvedValue({ status: "ready", tenant: { id: TENANT, slug: SLUG } } as never);
  vi.mocked(verifyOrderAccess).mockImplementation((_t, _o, token) => (token === TOKEN ? "valid" : "invalid"));
  vi.mocked(checkCheckoutRateLimit).mockResolvedValue({ limited: false });
  vi.mocked(getGateway).mockReturnValue(gw.gateway as never);
  vi.mocked(createSupabaseServiceRoleClient).mockImplementation(() => serviceClient() as never);
});

describe("Pagar agora (JON-222)", () => {
  it("resposta da criação perdida (cobrança sem link gravado): repete com a mesma chave e grava a preference", async () => {
    db.payments.set(ORDER, { provider: "mercadopago", external_id: null, preference_id: null, status: "PENDING", amount: 120 });
    const r = await payNow();
    expect(r.redirectedTo).toBe("https://gateway.test/checkout/pref-1");
    expect(gw.created.map((c) => [c.idempotencyKey, c.amount])).toEqual([[KEY, 120]]);
    expect(db.payments.get(ORDER)).toMatchObject({ external_id: "pref-1", preference_id: "pref-1" });
    expectNothingNew();
  });

  it("cobrança já criada, sem tentativa no gateway: volta para o MESMO link, sem criar outra (inclusive em toque duplo)", async () => {
    await checkoutCreatedPreference();
    const first = await payNow();
    const again = await payNow();
    expect([first.redirectedTo, again.redirectedTo]).toEqual(["https://gateway.test/checkout/pref-1", "https://gateway.test/checkout/pref-1"]);
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
    expectNothingNew();
  });

  it("fluxo real: recusa notificada pelo webhook (external_id vira o id do pagamento) → reabre a MESMA preference", async () => {
    await checkoutCreatedPreference();
    webhook("mp-pay-1", "REJECTED");
    expect(db.payments.get(ORDER)).toMatchObject({ external_id: "mp-pay-1", preference_id: "pref-1", status: "REJECTED" });

    const r = await payNow();
    expect(r.redirectedTo).toBe("https://gateway.test/checkout/pref-1");
    expect(gw.gateway.getCheckoutUrl).toHaveBeenCalledWith("token-sintetico", "pref-1", ORDER);
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
    expectNothingNew();
  });

  it("Pix ou boleto já emitido (pendente no gateway): informa que está em processamento e não reabre o checkout", async () => {
    await checkoutCreatedPreference();
    webhook("mp-pay-2", "PENDING");
    const r = await payNow();
    expect(r.redirectedTo).toBeNull();
    expect(r.state?.status).toBe("notice");
    expect(r.state?.message).toMatch(/em processamento/);
    expect(gw.gateway.getCheckoutUrl).not.toHaveBeenCalled();
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
  });

  it("uma tentativa recusada e outra ainda em processamento: não oferece terceira tentativa", async () => {
    await checkoutCreatedPreference();
    gw.attempts.push("PENDING"); // Pix antigo ainda em aberto
    webhook("mp-pay-3", "REJECTED"); // tentativa mais nova recusada
    const r = await payNow();
    expect(r.state?.status).toBe("notice");
    expect(r.redirectedTo).toBeNull();
  });

  it("aprovado no gateway antes de o webhook chegar: avisa que já foi recebido", async () => {
    await checkoutCreatedPreference();
    gw.attempts.push("APPROVED");
    const r = await payNow();
    expect(r.state).toEqual({ status: "notice", message: "O Mercado Pago já registrou um pagamento para este pedido. A confirmação aparece aqui em instantes." });
    expect(r.redirectedTo).toBeNull();
  });

  it("Pix ou boleto vencido (pagamento cancelado) com o pedido aberto: reabre a MESMA preference, sem cobrança nova", async () => {
    await checkoutCreatedPreference();
    webhook("mp-pay-pix-vencido", "CANCELLED");
    expect(db.orders.get(ORDER)).toMatchObject({ status: "PENDING", payment_status: "CANCELLED" });
    const r = await payNow();
    expect(r.redirectedTo).toBe("https://gateway.test/checkout/pref-1");
    expect(gw.gateway.listPaymentStatuses).toHaveBeenCalled();
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
    expectNothingNew();
  });

  it("Pix vencido, mas outra tentativa ainda em processamento: só avisa", async () => {
    await checkoutCreatedPreference();
    gw.attempts.push("PENDING"); // boleto emitido e ainda não pago
    webhook("mp-pay-pix-vencido-2", "CANCELLED");
    const r = await payNow();
    expect(r.redirectedTo).toBeNull();
    expect(r.state?.status).toBe("notice");
    expect(gw.gateway.getCheckoutUrl).not.toHaveBeenCalled();
  });

  it("gateway fora do ar na consulta: não redireciona (sem risco de cobrança dupla)", async () => {
    await checkoutCreatedPreference();
    gw.searchFails = true;
    const r = await payNow();
    expect(r.redirectedTo).toBeNull();
    expect(r.state).toMatchObject({ status: "error" });
    expect(gw.gateway.getCheckoutUrl).not.toHaveBeenCalled();
  });

  it("linha antiga (sem preference_id, external_id já é o id do pagamento): orienta e mostra o contato, sem criar outra", async () => {
    db.orders.set(ORDER, order({ payment_status: "REJECTED" }));
    db.payments.set(ORDER, { provider: "mercadopago", external_id: "mp-pay-antigo", preference_id: null, status: "REJECTED", amount: 120 });
    gw.attempts.push("REJECTED");
    const r = await payNow();
    expect(r.state).toMatchObject({ status: "conflict" });
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
  });

  it("409 sem link recuperável: orienta e mostra contato, sem trocar a chave", async () => {
    db.payments.set(ORDER, { provider: "mercadopago", external_id: null, preference_id: null, status: "PENDING", amount: 120 });
    gw.conflict = true;
    const first = await payNow();
    const again = await payNow();
    for (const r of [first, again]) {
      expect(r.redirectedTo).toBeNull();
      expect(r.state).toMatchObject({ status: "conflict" });
      expect(r.state!.message).toMatch(/Nada foi cobrado em dobro/);
    }
    expect(gw.created.map((c) => c.idempotencyKey)).toEqual([KEY, KEY]);
    expect(db.payments.get(ORDER)!.preference_id).toBeNull();
    expectNothingNew();
  });

  it("preference gravada que o gateway não reconhece para este pedido: não cria outra por conta própria", async () => {
    gw.preferences.set("pref-9", { url: "https://gateway.test/checkout/pref-9", reference: "outro-pedido" });
    db.payments.set(ORDER, { provider: "mercadopago", external_id: "pref-9", preference_id: "pref-9", status: "PENDING", amount: 120 });
    const r = await payNow();
    expect(r.state).toMatchObject({ status: "conflict" });
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
    expectNothingNew();
  });

  it.each([
    ["aprovado", order({ status: "PAID", payment_status: "APPROVED" })],
    ["reembolsado", order({ status: "PAID", payment_status: "REFUNDED" })],
    ["cancelado (pedido)", order({ status: "CANCELLED", payment_status: "PENDING" })],
    ["pagamento e pedido cancelados", order({ status: "CANCELLED", payment_status: "CANCELLED" })],
    ["pedido do WhatsApp", order({ order_source: "whatsapp", payment_status: "EXTERNAL" })],
  ])("%s: não é pagável e não toca o gateway", async (_label, o) => {
    db.orders.set(ORDER, o);
    db.payments.set(ORDER, { provider: "mercadopago", external_id: "pref-1", preference_id: "pref-1", status: o.payment_status, amount: 120 });
    const r = await payNow();
    expect(r.redirectedTo).toBeNull();
    expect(r.state).toEqual({ status: "error", message: "Este pedido não está aguardando pagamento." });
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
    expect(gw.gateway.getCheckoutUrl).not.toHaveBeenCalled();
    expect(gw.gateway.listPaymentStatuses).not.toHaveBeenCalled();
  });

  it("prova assinada inválida: recusa antes de consultar pedido ou gateway", async () => {
    const r = await payNow("token-forjado");
    expect(r.state).toMatchObject({ status: "error" });
    expect(createSupabaseServiceRoleClient).not.toHaveBeenCalled();
    expect(checkCheckoutRateLimit).not.toHaveBeenCalled();
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
  });

  it("limite de taxa do checkout vale para o Pagar agora", async () => {
    vi.mocked(checkCheckoutRateLimit).mockResolvedValue({ limited: true, message: "Muitas tentativas de finalizar pedido em pouco tempo. Aguarde um instante e tente novamente." });
    const r = await payNow();
    expect(r.state).toEqual({ status: "error", message: "Muitas tentativas de finalizar pedido em pouco tempo. Aguarde um instante e tente novamente." });
    expect(createSupabaseServiceRoleClient).not.toHaveBeenCalled();
    expect(gw.gateway.createPayment).not.toHaveBeenCalled();
  });
});
