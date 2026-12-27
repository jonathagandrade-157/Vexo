/**
 * JON-222 etapa 5 — reenvio do checkout com pagamento online depois de uma
 * resposta perdida, com gateway simulado.
 *
 * Roda o createOrderAction e o initiatePaymentForOrder de verdade. O banco
 * vira um estado em memória com as mesmas garantias do Postgres (um pedido
 * por carrinho, uma linha de payments por pedido). O gateway simulado
 * deduplica pela chave de idempotência, como o `X-Idempotency-Key` do
 * Mercado Pago. Aceite: 1 pedido, 1 baixa, a mesma chave em toda tentativa
 * e 1 cobrança.
 *
 * A documentação oficial pede `X-Idempotency-Key` em criação, cancelamento e
 * reembolso, mas não diz se `/checkout/preferences` devolve a mesma
 * preference para a chave repetida. Na API de Orders, a chave repetida
 * responde 409 `idempotency_key_already_used`. O último cenário cobre essa
 * variante. O comportamento real fica para a homologação com conta sandbox.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/features/storefront/resolve-tenant", () => ({ resolveStorefrontTenant: vi.fn() }));
vi.mock("@/features/checkout/rate-limit", () => ({ checkCheckoutRateLimit: vi.fn(async () => ({ limited: false })) }));
vi.mock("@/features/coupons/check", () => ({ checkCouponRateLimit: vi.fn(async () => ({ limited: false })) }));
vi.mock("@/features/cart/ownership", () => ({ getOwnedCartForCheckout: vi.fn() }));
vi.mock("@/features/checkout/create-owned-order", () => ({ createOwnedOrder: vi.fn() }));
vi.mock("@/features/checkout/order-access", () => ({
  orderConfirmationPath: (slug: string, _tenant: string, orderId: string) => `/loja/${slug}/pedido/${orderId}`,
}));
vi.mock("@/features/shipping/checkout", () => ({ isShippingRequired: vi.fn(async () => false), verifyShippingPriceFresh: vi.fn() }));
vi.mock("@/features/shipping/melhor-envio-checkout", () => ({ verifyMelhorEnvioShippingFresh: vi.fn() }));
vi.mock("@/lib/email/send-order-confirmation", () => ({ sendOrderConfirmationEmail: vi.fn() }));
vi.mock("@/lib/env", () => ({ getPublicEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://loja.test" }) }));
vi.mock("@/lib/payments/vault", () => ({ getPaymentCredentials: vi.fn(async () => ({ accessToken: "token-sintetico" })) }));
vi.mock("@/lib/payments/registry", () => ({ getGateway: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: vi.fn(), createSupabasePublicClient: vi.fn() }));

import { checkCouponRateLimit } from "@/features/coupons/check";
import { createOwnedOrder } from "@/features/checkout/create-owned-order";
import { createOrderAction } from "@/features/checkout/actions";
import { getOwnedCartForCheckout } from "@/features/cart/ownership";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { PaymentConflictError, type CreatePaymentInput, type CreatePaymentResult } from "@/lib/payments/gateway";
import { getGateway } from "@/lib/payments/registry";
import { createSupabasePublicClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CART = "22222222-2222-4222-8222-222222222222";
const ORDER = "33333333-3333-4333-8333-333333333333";
const SLUG = "loja";

/** Estado do "banco": carrinho, estoque, pedidos e pagamentos. */
let db: {
  checkoutOrderId: string | null;
  stock: number;
  orders: Map<string, { total: number; order_number: string }>;
  payments: Map<string, { amount: number; external_id: string | null }>;
};

/** Gateway simulado: a mesma chave devolve a mesma preference; pode perder a resposta depois de criar. */
function simulatedGateway() {
  const preferences = new Map<string, CreatePaymentResult>();
  const calls: CreatePaymentInput[] = [];
  let loseNext = false;
  let conflictOnReuse = false;
  return {
    preferences,
    calls,
    loseNextResponse: () => {
      loseNext = true;
    },
    answerConflictOnReuse: () => {
      conflictOnReuse = true;
    },
    gateway: {
      createPayment: vi.fn(async (input: CreatePaymentInput) => {
        calls.push(input);
        let pref = preferences.get(input.idempotencyKey);
        if (pref && conflictOnReuse) throw new PaymentConflictError(); // 409 idempotency_key_already_used
        if (!pref) {
          const id = `pref-${preferences.size + 1}`;
          pref = { externalId: id, checkoutUrl: `https://gateway.test/checkout/${id}` };
          preferences.set(input.idempotencyKey, pref);
        }
        if (loseNext) {
          loseNext = false;
          throw new Error("fetch failed: socket hang up"); // criou no gateway, a resposta não chegou
        }
        return pref;
      }),
    },
  };
}

function serviceClient() {
  return {
    rpc: vi.fn(async (name: string, args: { p_order_id: string; p_external_id: string }) => {
      if (name === "create_payment_for_order") {
        const order = db.orders.get(args.p_order_id)!;
        const existing = db.payments.get(args.p_order_id);
        db.payments.set(args.p_order_id, { amount: order.total, external_id: existing?.external_id ?? null }); // unique(order_id)
        return { error: null };
      }
      if (name === "attach_payment_preference") {
        db.payments.get(args.p_order_id)!.external_id = args.p_external_id;
        return { error: null };
      }
      throw new Error(`rpc inesperada: ${name}`);
    }),
    from: vi.fn(() => {
      let id = "";
      const builder = {
        select: () => builder,
        eq: (column: string, value: string) => {
          if (column === "id") id = value;
          return builder;
        },
        maybeSingle: async () => ({ data: db.orders.get(id) ?? null, error: null }),
      };
      return builder;
    }),
  };
}

function form(extra: Record<string, string> = {}) {
  const f = new FormData();
  for (const [k, v] of Object.entries({
    customerName: "Cliente Sintético",
    customerEmail: "cliente@example.test",
    customerPhone: "+5511999999999",
    zip: "01310100",
    street: "Rua Sintética",
    number: "10",
    neighborhood: "Centro",
    city: "São Paulo",
    state: "SP",
    ...extra,
  }))
    f.set(k, v);
  return f;
}

/** Roda a action e devolve para onde ela redirecionou (ou o estado, se não redirecionou). */
async function submit(extra: Record<string, string> = {}): Promise<string | object> {
  try {
    return await createOrderAction(SLUG, { status: "idle" } as never, form(extra));
  } catch (err) {
    const digest = (err as { digest?: string }).digest ?? "";
    if (!digest.startsWith("NEXT_REDIRECT")) throw err;
    return digest.split(";")[2]!;
  }
}

let sim: ReturnType<typeof simulatedGateway>;

beforeEach(() => {
  vi.clearAllMocks();
  db = { checkoutOrderId: null, stock: 3, orders: new Map(), payments: new Map() };
  sim = simulatedGateway();
  vi.mocked(getGateway).mockReturnValue(sim.gateway as never);
  vi.mocked(resolveStorefrontTenant).mockResolvedValue({ status: "ready", tenant: { id: TENANT, name: "Loja", checkout_mode: "online" } } as never);
  vi.mocked(createSupabaseServiceRoleClient).mockImplementation(() => serviceClient() as never);
  vi.mocked(createSupabasePublicClient).mockReturnValue({
    from: () => {
      const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: { status: "connected" }, error: null }) };
      return b;
    },
  } as never);
  vi.mocked(getOwnedCartForCheckout).mockImplementation(async () => ({ id: CART, ownerTokenHash: "hash", checkoutOrderId: db.checkoutOrderId }));
  // checkout_cart_secure: cria o pedido, baixa o estoque e marca o carrinho na mesma transação; repetir devolve o mesmo pedido.
  vi.mocked(createOwnedOrder).mockImplementation(async () => {
    if (db.checkoutOrderId) return { ok: true, orderId: db.checkoutOrderId, created: false } as never;
    db.orders.set(ORDER, { total: 120, order_number: "1001" });
    db.stock -= 1;
    db.checkoutOrderId = ORDER;
    return { ok: true, orderId: ORDER, created: true } as never;
  });
});

function expectOneOrderOneCharge() {
  expect(createOwnedOrder).toHaveBeenCalledTimes(1); // o reenvio nem tenta criar outro pedido
  expect([db.orders.size, db.stock]).toEqual([1, 2]); // 1 pedido, 1 baixa
  expect(new Set(sim.calls.map((c) => c.idempotencyKey))).toEqual(new Set([`vexo-order-${ORDER}`]));
  expect(sim.calls.every((c) => c.amount === 120 && c.orderId === ORDER)).toBe(true); // valor sempre o do pedido
  expect(sim.preferences.size).toBe(1); // 1 cobrança no gateway
  expect([...db.payments.values()]).toEqual([{ amount: 120, external_id: "pref-1" }]);
}

describe("checkout online: reenvio depois de resposta perdida (JON-222)", () => {
  it("o redirecionamento para o pagamento se perdeu: o reenvio leva à mesma cobrança", async () => {
    expect(await submit()).toBe("https://gateway.test/checkout/pref-1"); // resposta nunca chegou ao navegador
    expect(await submit()).toBe("https://gateway.test/checkout/pref-1");
    expect(sim.calls).toHaveLength(2);
    expectOneOrderOneCharge();
  });

  it("o gateway criou a cobrança mas a resposta caiu: o cliente vê o pedido pendente e o reenvio reaproveita a cobrança", async () => {
    sim.loseNextResponse();
    expect(await submit()).toBe(`/loja/${SLUG}/pedido/${ORDER}`); // confirmação mostra o pedido como pendente
    expect(db.payments.get(ORDER)).toEqual({ amount: 120, external_id: null });
    expect(await submit()).toBe("https://gateway.test/checkout/pref-1");
    expectOneOrderOneCharge();
  });

  it("dois reenvios ao mesmo tempo (toque duplo ao voltar a conexão) não criam outra cobrança", async () => {
    await submit();
    const results = await Promise.all([submit(), submit()]);
    expect(results).toEqual(["https://gateway.test/checkout/pref-1", "https://gateway.test/checkout/pref-1"]);
    expect(sim.calls).toHaveLength(3);
    expectOneOrderOneCharge();
  });

  it("variante: o gateway responde 409 à chave repetida — nada duplica, o cliente cai no pedido pendente", async () => {
    sim.answerConflictOnReuse();
    sim.loseNextResponse();
    expect(await submit()).toBe(`/loja/${SLUG}/pedido/${ORDER}`);
    expect(await submit()).toBe(`/loja/${SLUG}/pedido/${ORDER}`); // sem novo link de pagamento nesta variante
    expect(createOwnedOrder).toHaveBeenCalledTimes(1);
    expect([db.orders.size, db.stock, sim.preferences.size]).toEqual([1, 2, 1]);
    expect([...db.payments.values()]).toEqual([{ amount: 120, external_id: null }]);
  });
});

describe("checkout online: cupom (JON-222 Vendas 1)", () => {
  it("com cupom, a cota de tentativas de cupom vale antes de criar o pedido", async () => {
    vi.mocked(checkCouponRateLimit).mockResolvedValueOnce({ limited: true, message: "Muitas tentativas de cupom. Aguarde alguns minutos e tente de novo." });
    expect(await submit({ couponCode: " verao10 " })).toEqual({ status: "error", message: "Muitas tentativas de cupom. Aguarde alguns minutos e tente de novo." });
    expect(checkCouponRateLimit).toHaveBeenCalledWith(TENANT, CART);
    expect(createOwnedOrder).not.toHaveBeenCalled();
  });

  it("dentro da cota, só o código normalizado vai para o checkout; o valor é do banco", async () => {
    await submit({ couponCode: " verao10 " });
    expect(vi.mocked(createOwnedOrder).mock.calls[0]![0]).toMatchObject({ couponCode: "VERAO10" });
  });

  it("sem cupom, a cota de cupom nem é consultada", async () => {
    await submit();
    expect(checkCouponRateLimit).not.toHaveBeenCalled();
    expect(vi.mocked(createOwnedOrder).mock.calls[0]![0]).toMatchObject({ couponCode: null });
  });
});
