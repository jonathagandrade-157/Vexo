import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * JON-17 (ajuste pós-revisão) — `app/loja/[slug]/pedido/[orderId]/page.tsx`
 * é a ÚNICA rota do storefront que deliberadamente IGNORA
 * `resolution.status === "billing_blocked"`: é a página de confirmação de
 * um pedido JÁ FEITO (inclusive o painel de PIX pendente), mesmo
 * princípio que mantém updateOrderStatusAction/confirmExternalPaymentAction
 * fora do bloqueio de escrita — proteger o cliente final tem prioridade, e
 * aqui é ainda mais crítico: um PIX pendente nesta página pode ser
 * literalmente o pagamento que regulariza a inadimplência do lojista.
 *
 * Mesmo princípio de teste de `product-create-action.test.ts` (mock direto
 * do client/funções de dados, chamando a Server Action/Server Component
 * como uma função comum) — Server Component é só uma função async que
 * devolve uma árvore de elementos React (objeto puro `{type, props}`),
 * então dá pra chamar e inspecionar sem renderizar/jsdom (vitest.config.ts
 * roda em `environment: "node"`).
 */
vi.mock("@/features/storefront/resolve-tenant", () => ({
  resolveStorefrontTenant: vi.fn(),
}));
vi.mock("@/features/checkout/order-confirmation", () => ({
  getOrderConfirmation: vi.fn(),
}));
vi.mock("@/features/checkout/pix-payment", () => ({
  getPixPaymentDetails: vi.fn(),
}));
vi.mock("@/features/checkout/store-address", () => ({
  getStoreAddress: vi.fn(),
}));
vi.mock("@/features/payments/checkout", () => ({ isPaymentGatewayConnected: vi.fn(async () => true) }));
vi.mock("@/features/checkout/whatsapp-link", () => ({
  getWhatsappOrderLink: vi.fn(),
}));
// JON-222 ordem visual 1: o menu da loja pergunta se há categoria (dado público do catálogo, não do pedido).
vi.mock("@/features/storefront/catalog", () => ({ getStorefrontCategories: vi.fn(async () => []), hasStorefrontPromotions: vi.fn(async () => false) }));

import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { orderConfirmationPath } from "@/features/checkout/order-access";
import { StorefrontUnavailable } from "@/components/storefront/storefront-unavailable";
import { getOrderConfirmation, type OrderConfirmation } from "@/features/checkout/order-confirmation";
import type { PublicTenant, StorefrontResolution } from "@/features/storefront/resolve-tenant";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import OrderConfirmationPage from "@/app/loja/[slug]/pedido/[orderId]/page";
import { PayNowButton } from "@/components/storefront/pay-now-button";
import { isPaymentGatewayConnected } from "@/features/payments/checkout";
import { getWhatsappOrderLink } from "@/features/checkout/whatsapp-link";
import { getPixPaymentDetails, type PixPaymentDetails } from "@/features/checkout/pix-payment";
import { PixPaymentPanel } from "@/components/storefront/pix-payment-panel";

const TENANT: PublicTenant = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Loja Teste",
  slug: "loja-teste",
  segment: null,
  description: null,
  instagram_handle: null,
  whatsapp_phone: null,
  contact_email: null,
  logo_url: null,
  primary_color: null,
  secondary_color: null,
  storefront_template: "commerce",
  checkout_mode: "vexo",
};

const ORDER: OrderConfirmation = {
  orderNumber: "1001",
  status: "confirmed",
  // Cenário mais crítico: PIX pendente — literalmente o pagamento que
  // pode regularizar a inadimplência do lojista.
  paymentStatus: "PENDING",
  orderSource: "vexo_checkout",
  requestedPaymentMethod: null,
  cashChangeFor: null,
  customerName: "Maria",
  shippingAddress: {
    zip: "01310100",
    street: "Av. Paulista",
    number: "1000",
    neighborhood: "Bela Vista",
    city: "São Paulo",
    state: "SP",
  },
  shippingMethod: "Entrega padrão",
  shippingProvider: "flat_rate",
  shippingEstimatedDays: 5,
  subtotal: 100,
  shippingTotal: 10,
  discountTotal: 0,
  total: 110,
  createdAt: new Date().toISOString(),
  items: [
    {
      productName: "Produto X",
      productSlug: "produto-x",
      quantity: 1,
      unitPrice: 100,
      subtotal: 100,
      variantId: null,
      variantSku: null,
      variantLabel: null,
      variantOptions: null,
    },
  ],
};

const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_TENANT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ORDER_ID = "44444444-4444-4444-8444-444444444444";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://placeholder.supabase.co";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "placeholder-anon-key";
process.env.NEXT_PUBLIC_SITE_URL ??= "http://localhost:3000";
process.env.NEXT_PUBLIC_STOREFRONT_DOMAIN_SUFFIX ??= "vexo.local";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "placeholder-service-role-key";
process.env.TRIAL_HASH_SECRET ??= "placeholder-trial-hash-secret-not-real";

function tokenFor(tenantId: string, orderId: string): string {
  return new URL(orderConfirmationPath(TENANT.slug, tenantId, orderId), "http://x").searchParams.get("acesso")!;
}

function paramsFor(orderId: string, acesso?: string | string[]) {
  return {
    params: Promise.resolve({ slug: TENANT.slug, orderId }),
    searchParams: Promise.resolve(acesso === undefined ? {} : { acesso }),
  };
}

function emptyStateOf(element: Awaited<ReturnType<typeof OrderConfirmationPage>>) {
  const child = (element.props as { children: { type: unknown; props: { title: string } } }).children;
  return child.type === StorefrontEmptyState ? child.props.title : null;
}

beforeEach(() => {
  vi.mocked(getOrderConfirmation).mockReset();
  vi.mocked(resolveStorefrontTenant).mockResolvedValue({ status: "ready", tenant: TENANT });
  vi.mocked(getOrderConfirmation).mockResolvedValue(ORDER);
});

describe("OrderConfirmationPage — bloqueio de billing (JON-17, ajuste pós-revisão)", () => {
  it("pedido existente de um tenant billing_blocked continua acessível — nunca StorefrontUnavailable", async () => {
    const blockedResolution: StorefrontResolution = { status: "billing_blocked", tenant: TENANT };
    vi.mocked(resolveStorefrontTenant).mockResolvedValue(blockedResolution);

    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID)));

    expect(element.type).not.toBe(StorefrontUnavailable);
    expect(element.type).toBe(StorefrontShell);
    // Prova que a página seguiu o fluxo real (não um retorno antecipado
    // genérico): getOrderConfirmation foi chamado com o tenant resolvido,
    // mesmo estando billing_blocked.
    expect(getOrderConfirmation).toHaveBeenCalledWith(TENANT.id, ORDER_ID);
    expect(emptyStateOf(element)).toBeNull();
  });
});

describe("OrderConfirmationPage — prova de posse assinada", () => {
  it("link legítimo emitido pelo servidor abre a confirmação", async () => {
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID)));
    expect(emptyStateOf(element)).toBeNull();
    expect(getOrderConfirmation).toHaveBeenCalledWith(TENANT.id, ORDER_ID);
  });

  const denied: Array<[string, () => string | string[] | undefined]> = [
    ["URL sem prova (apenas o UUID do pedido)", () => undefined],
    ["prova vazia", () => ""],
    ["assinatura adulterada", () => tokenFor(TENANT.id, ORDER_ID).replace(/.$/, (c) => (c === "A" ? "B" : "A"))],
    ["expiração adulterada para o futuro", () => {
      const [, sig] = tokenFor(TENANT.id, ORDER_ID).split(".");
      return `${(Math.floor(Date.now() / 1000) + 10 ** 9).toString(36)}.${sig}`;
    }],
    ["prova de outra loja usada com este slug", () => tokenFor(OTHER_TENANT_ID, ORDER_ID)],
    ["prova de outro pedido da mesma loja", () => tokenFor(TENANT.id, OTHER_ORDER_ID)],
    ["parâmetro repetido", () => [tokenFor(TENANT.id, ORDER_ID), tokenFor(TENANT.id, ORDER_ID)]],
  ];
  for (const [label, token] of denied) {
    it(`${label}: responde como pedido inexistente, sem consultar o banco`, async () => {
      const element = await OrderConfirmationPage(paramsFor(ORDER_ID, token()));
      expect(emptyStateOf(element)).toBe("Pedido não encontrado");
      expect(getOrderConfirmation).not.toHaveBeenCalled();
    });
  }

  it("retorno do gateway que anexa parâmetros com um segundo '?' continua abrindo a confirmação", async () => {
    const token = tokenFor(TENANT.id, ORDER_ID);
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, `${token}?collection_id=123&status=approved`));
    expect(emptyStateOf(element)).toBeNull();
    expect(getOrderConfirmation).toHaveBeenCalledWith(TENANT.id, ORDER_ID);
  });

  it("sufixo após separador não legitima uma assinatura adulterada", async () => {
    const forged = tokenFor(TENANT.id, OTHER_ORDER_ID);
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, `${forged}?collection_id=123`));
    expect(emptyStateOf(element)).toBe("Pedido não encontrado");
    expect(getOrderConfirmation).not.toHaveBeenCalled();
  });

  it("identificador que não é UUID nunca chega à RPC", async () => {
    const element = await OrderConfirmationPage(paramsFor("1001", tokenFor(TENANT.id, ORDER_ID)));
    expect(emptyStateOf(element)).toBe("Pedido não encontrado");
    expect(getOrderConfirmation).not.toHaveBeenCalled();
  });

  it("prova legítima expirada mostra aviso de expiração, sem dados do pedido", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      const token = tokenFor(TENANT.id, ORDER_ID);
      vi.setSystemTime(new Date("2026-02-01T00:00:01Z"));
      const element = await OrderConfirmationPage(paramsFor(ORDER_ID, token));
      expect(emptyStateOf(element)).toBe("Link do pedido expirado");
      expect(getOrderConfirmation).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Procura um elemento por tipo na árvore devolvida pelo Server Component (sem renderizar). */
function findByType(node: unknown, type: unknown): { props: Record<string, unknown> } | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByType(child, type);
      if (found) return found;
    }
    return null;
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> };
  if (element.type === type) return element as { props: Record<string, unknown> };
  return element.props ? findByType(element.props.children, type) : null;
}

/** Texto visível da árvore devolvida pelo Server Component (só strings e números dos children). */
function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  const element = node as { props?: { children?: unknown } };
  return element.props ? textOf(element.props.children) : "";
}

describe("OrderConfirmationPage — Pagar agora (JON-222)", () => {
  beforeEach(() => {
    vi.mocked(isPaymentGatewayConnected).mockResolvedValue(true);
  });

  it("pedido online pendente mostra o botão com a mesma prova e o contato da loja", async () => {
    const token = tokenFor(TENANT.id, ORDER_ID);
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, token + "?collection_status=pending"));
    const button = findByType(element, PayNowButton);
    expect(button?.props).toMatchObject({ accessToken: token, orderId: ORDER_ID, storeSlug: TENANT.slug });
    expect(button?.props).toHaveProperty("whatsappPhone");
    expect(button?.props).toHaveProperty("contactEmail");
  });

  it("pagamento recusado ainda pode ser pago de novo", async () => {
    vi.mocked(getOrderConfirmation).mockResolvedValue({ ...ORDER, paymentStatus: "REJECTED" });
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID)));
    expect(findByType(element, PayNowButton)).not.toBeNull();
  });

  it.each([
    ["aprovado", { paymentStatus: "APPROVED", status: "PAID" }],
    ["reembolsado", { paymentStatus: "REFUNDED", status: "PAID" }],
    ["pedido cancelado", { status: "CANCELLED" }],
    ["pagamento e pedido cancelados", { paymentStatus: "CANCELLED", status: "CANCELLED" }],
    ["pedido do WhatsApp", { orderSource: "whatsapp", paymentStatus: "EXTERNAL", requestedPaymentMethod: "cash" }],
  ] as const)("%s: não mostra o botão", async (_label, overrides) => {
    vi.mocked(getOrderConfirmation).mockResolvedValue({ ...ORDER, ...overrides } as OrderConfirmation);
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID)));
    expect(findByType(element, PayNowButton)).toBeNull();
  });

  it("Pix ou boleto vencido (pagamento cancelado) com o pedido aberto: mostra o botão e diz que dá para pagar de novo", async () => {
    vi.mocked(getOrderConfirmation).mockResolvedValue({ ...ORDER, status: "PENDING", paymentStatus: "CANCELLED" } as OrderConfirmation);
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID)));
    expect(findByType(element, PayNowButton)).not.toBeNull();
    const text = textOf(element);
    expect(text).toContain("Seu pedido continua aberto: você pode pagar de novo abaixo.");
    expect(text).not.toContain("Pedido cancelado");
  });

  it("recusado sem o botão (loja sem gateway) mantém o texto antigo; com o botão, não manda ao carrinho", async () => {
    vi.mocked(getOrderConfirmation).mockResolvedValue({ ...ORDER, paymentStatus: "REJECTED" } as OrderConfirmation);
    const withButton = textOf(await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID))));
    expect(withButton).toContain("você pode pagar de novo abaixo");
    expect(withButton).not.toContain("pelo carrinho");
    vi.mocked(isPaymentGatewayConnected).mockResolvedValue(false);
    const without = textOf(await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID))));
    expect(without).toContain("O pagamento não foi aprovado.");
    expect(without).not.toContain("pagar de novo abaixo");
  });

  it("loja sem Mercado Pago conectado: não mostra o botão", async () => {
    vi.mocked(isPaymentGatewayConnected).mockResolvedValue(false);
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID)));
    expect(findByType(element, PayNowButton)).toBeNull();
  });
});

describe("OrderConfirmationPage — Pix e topo depois de confirmado ou cancelado (JON-222)", () => {
  const PIX: PixPaymentDetails = {
    pixKey: "loja@example.test",
    pixKeyType: "email",
    recipientName: "Loja Sintetica",
    amount: 120,
    copyPasteCode: "000201-sintetico",
    qrCodeSvg: "<svg></svg>",
  };
  const whatsappPix = { orderSource: "whatsapp", requestedPaymentMethod: "pix" } as const;
  const open = async (overrides: Partial<OrderConfirmation>) => {
    vi.mocked(getOrderConfirmation).mockResolvedValue({ ...ORDER, ...overrides } as OrderConfirmation);
    vi.mocked(getWhatsappOrderLink).mockReset().mockResolvedValue("https://wa.me/5511999999999?text=pedido");
    vi.mocked(getPixPaymentDetails).mockReset().mockResolvedValue(PIX);
    const element = await OrderConfirmationPage(paramsFor(ORDER_ID, tokenFor(TENANT.id, ORDER_ID)));
    return { element, text: textOf(element) };
  };

  it("WhatsApp com Pix à espera da loja: mostra o Pix, a mensagem e o botão", async () => {
    const { element, text } = await open({ ...whatsappPix, status: "PENDING", paymentStatus: "EXTERNAL" });
    expect(findByType(element, PixPaymentPanel)).not.toBeNull();
    expect(text).toContain("Pedido criado com sucesso!");
    expect(text).toContain("Envie seu pedido pelo WhatsApp para confirmar com a loja.");
    expect(getWhatsappOrderLink).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["confirmado pela loja", { status: "PAID", paymentStatus: "APPROVED" }],
    ["confirmado e em preparação", { status: "PREPARING", paymentStatus: "APPROVED" }],
    ["cancelado", { status: "CANCELLED", paymentStatus: "EXTERNAL" }],
    ["cancelado com pagamento aprovado", { status: "CANCELLED", paymentStatus: "APPROVED" }],
  ] as const)("WhatsApp com Pix %s: sem Pix, sem pedir a mensagem e sem montar o link", async (_label, overrides) => {
    const { element, text } = await open({ ...whatsappPix, ...overrides });
    expect(findByType(element, PixPaymentPanel)).toBeNull();
    expect(getPixPaymentDetails).not.toHaveBeenCalled();
    expect(getWhatsappOrderLink).not.toHaveBeenCalled();
    expect(text).not.toContain("Envie seu pedido pelo WhatsApp");
    expect(text).not.toContain("aguardando confirmação da loja");
    expect(text).not.toContain("Pedido criado com sucesso!");
  });

  it("confirmado: diz que a loja confirmou o pagamento", async () => {
    const { text } = await open({ ...whatsappPix, status: "PAID", paymentStatus: "APPROVED" });
    expect(text).toContain("Pedido recebido!");
    expect(text).toContain("Pagamento confirmado pela loja.");
  });

  it("cancelado: diz que foi cancelado", async () => {
    const { text } = await open({ ...whatsappPix, status: "CANCELLED", paymentStatus: "EXTERNAL" });
    expect(text).toContain("Pedido cancelado");
    expect(text).toContain("Este pedido foi cancelado.");
  });

  // A página só vê "cancelado + aprovado": os dois caminhos (pago e depois cancelado; cancelado e depois pago)
  // chegam aqui iguais, então a frase não afirma a ordem.
  it.each([
    ["WhatsApp", whatsappPix],
    ["online", {}],
  ] as const)("%s cancelado com pagamento aprovado: frase neutra, sem ordem e sem 'sendo preparado'", async (_label, base) => {
    const { text } = await open({ ...base, status: "CANCELLED", paymentStatus: "APPROVED" });
    expect(text).toContain("Pedido cancelado");
    expect(text).toContain("Este pedido foi cancelado e o pagamento consta como aprovado. Fale com a loja para combinar a devolução.");
    expect(text).not.toContain("depois do cancelamento");
    expect(text).not.toContain("já está sendo preparado");
  });

  it("pedido pelo gateway: nunca pede o Pix externo", async () => {
    const { element } = await open({ status: "PENDING", paymentStatus: "PENDING" });
    expect(findByType(element, PixPaymentPanel)).toBeNull();
    expect(getPixPaymentDetails).not.toHaveBeenCalled();
  });
});
