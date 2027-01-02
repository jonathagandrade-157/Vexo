import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/billing/access-guard", () => ({ checkBillingWriteAccess: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveActiveTenantForUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import {
  confirmListingLinkAction,
  reprocessOrderStockAction,
  resolveStockReviewAction,
  searchLinkCatalogAction,
  setStockSyncAction,
} from "@/features/sales-channels/stock-actions";
import { describeChannelStockError, describeChannelStockReason, CHANNEL_STOCK_REASON_LABELS } from "@/features/sales-channels/stock-schema";
import { createMercadoLivreAdapter } from "@/lib/sales-channels/mercadolivre/adapter";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const ORDER = "22222222-2222-4222-8222-222222222222";
const LINE = "33333333-3333-4333-8333-333333333333";
const PRODUCT = "66666666-6666-4666-8666-666666666666";
const VARIANT = "77777777-7777-4777-8777-777777777777";
const CONNECTION = "88888888-8888-4888-8888-888888888888";

type RpcHandler = (fn: string, args: Record<string, unknown>) => { data: unknown; error?: { message: string } | null };

function signedIn(permissions: string[], handler: RpcHandler = () => ({ data: null })) {
  vi.mocked(resolveActiveTenantForUser).mockResolvedValue({ tenant: { id: TENANT_A, onboarding_completed_at: "2026-01-01" } } as never);
  const rpc = vi.fn((fn: string, args: Record<string, unknown>) => {
    if (fn === "has_permission") return Promise.resolve({ data: args.p_tenant_id === TENANT_A && permissions.includes(args.p_permission_key as string) });
    return Promise.resolve({ error: null, ...handler(fn, args) });
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ rpc } as never);
  return rpc;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const ORDER_RAW = {
  id: 2000003508419013,
  date_created: "2026-12-20T10:15:00.000-03:00",
  date_closed: "2026-12-20T10:16:00.000-03:00",
  last_updated: "2026-12-20T11:00:00.000-03:00",
  status: "paid",
  shipping: { id: 41297142475 },
  order_items: [{ item: { id: "MLB1", title: "Camiseta", variation_id: 9 }, quantity: 2, unit_price: 50 }],
};

describe("Adaptador do Mercado Livre — envio só para cancelamento integral", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("pedido pago não consulta envio; cancelado consulta GET /shipments/{id}", async () => {
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url.includes("/orders/")) return Promise.resolve(jsonResponse(200, ORDER_RAW));
      if (url.includes("/shipments/")) return Promise.resolve(jsonResponse(200, { status: "handling", status_history: { date_shipped: null } }));
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createMercadoLivreAdapter({ sellerId: "456", getAccessToken: async () => "token" });

    const paid = await adapter.fetchOrder("2000003508419013");
    expect(paid?.shipment).toBeUndefined();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/shipments/"))).toBe(false);

    fetchMock.mockImplementation((url: string, _init?: RequestInit) => {
      if (url.includes("/orders/")) return Promise.resolve(jsonResponse(200, { ...ORDER_RAW, status: "cancelled" }));
      return Promise.resolve(jsonResponse(200, { status: "handling", status_history: { date_shipped: null } }));
    });
    const cancelled = await adapter.fetchOrder("2000003508419013");
    expect(cancelled?.shipment).toEqual({ status: "handling", shippedAt: null });
    expect(fetchMock.mock.calls.every(([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === "GET")).toBe(true);
  });

  it("envio ilegível (403) deixa o envio desconhecido, sem falhar a importação", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => Promise.resolve(url.includes("/shipments/") ? jsonResponse(403, {}) : jsonResponse(200, { ...ORDER_RAW, status: "cancelled" }))),
    );
    const adapter = createMercadoLivreAdapter({ sellerId: "456", getAccessToken: async () => "token" });
    const order = await adapter.fetchOrder("1");
    expect(order?.externalStatus).toBe("cancelled");
    expect(order?.shipment).toBeUndefined();
  });
});

describe("Textos do estoque dos canais", () => {
  it("todo motivo gravado pelo banco tem explicação; erro interno vira instrução de reprocessar", () => {
    for (const code of ["no_link", "insufficient_stock", "historical", "paused_period", "cancelled_after_shipment", "cancelled_while_paused", "quantity_changed", "missing_closed_at"]) {
      expect(CHANNEL_STOCK_REASON_LABELS[code]).toBeTruthy();
    }
    expect(describeChannelStockReason("db_40P01")).toMatch(/Reprocessar/);
    expect(describeChannelStockReason(null)).toBeNull();
  });

  it("erros do banco viram mensagens sem detalhes internos", () => {
    expect(describeChannelStockError("insufficient permission to manage sales channel stock")).toBe("Você não tem permissão para esta ação.");
    expect(describeChannelStockError("this product requires selecting a variant")).toMatch(/escolha a variação/);
    expect(describeChannelStockError("a paid order cannot be restocked")).toMatch(/pago/);
    expect(describeChannelStockError("syntax error at or near")).toBe("Não foi possível concluir. Tente novamente.");
  });
});

describe("Server Actions do estoque dos canais", () => {
  beforeEach(() => {
    vi.mocked(checkBillingWriteAccess).mockResolvedValue({ allowed: true } as never);
  });
  afterEach(() => vi.clearAllMocks());

  it("sem sales_channels.manage nada chega às funções de estoque", async () => {
    const rpc = signedIn(["sales_channels.view"]);
    expect(await confirmListingLinkAction({ orderId: ORDER, lineId: LINE, productId: PRODUCT, variantId: VARIANT })).toEqual({ ok: false, error: "Você não tem permissão para esta ação." });
    expect(await reprocessOrderStockAction({ orderId: ORDER })).toMatchObject({ ok: false });
    expect(await resolveStockReviewAction({ orderId: ORDER, decision: "restock" })).toMatchObject({ ok: false });
    expect(await setStockSyncAction({ connectionId: CONNECTION, enabled: true })).toMatchObject({ ok: false });
    expect(await searchLinkCatalogAction({ query: "Camiseta" })).toMatchObject({ ok: false });
    expect(rpc.mock.calls.every(([fn]) => fn === "has_permission")).toBe(true);
  });

  it("confirma vínculo com a loja da sessão; ids inválidos nem chegam ao banco", async () => {
    const rpc = signedIn(["sales_channels.manage"], () => ({ data: "applied" }));
    expect(await confirmListingLinkAction({ orderId: ORDER, lineId: "x", productId: PRODUCT, variantId: null })).toEqual({ ok: false, error: "Dados inválidos." });
    const result = await confirmListingLinkAction({ orderId: ORDER, lineId: LINE, productId: PRODUCT, variantId: VARIANT });
    expect(result).toMatchObject({ ok: true, data: { stockStatus: "applied" } });
    expect(rpc).toHaveBeenCalledWith("sales_channel_confirm_listing_link", { p_tenant_id: TENANT_A, p_line_id: LINE, p_product_id: PRODUCT, p_variant_id: VARIANT });
  });

  it("resolver revisão aceita só restock ou keep e traduz o erro do banco", async () => {
    signedIn(["sales_channels.manage"], () => ({ data: null, error: { message: "a paid order cannot be restocked" } }));
    expect(await resolveStockReviewAction({ orderId: ORDER, decision: "drop" as never })).toEqual({ ok: false, error: "Dados inválidos." });
    expect(await resolveStockReviewAction({ orderId: ORDER, decision: "restock" })).toEqual({ ok: false, error: "Um pedido pago no canal não pode voltar ao estoque." });
  });

  it("pausar não depende da assinatura; ativar depende", async () => {
    vi.mocked(checkBillingWriteAccess).mockResolvedValue({ allowed: false, message: "Assinatura suspensa." } as never);
    const rpc = signedIn(["sales_channels.manage"], () => ({ data: { enabled: false } }));
    expect(await setStockSyncAction({ connectionId: CONNECTION, enabled: true })).toEqual({ ok: false, error: "Assinatura suspensa." });
    expect(await setStockSyncAction({ connectionId: CONNECTION, enabled: false })).toMatchObject({ ok: true, data: { enabled: false } });
    expect(rpc).toHaveBeenCalledWith("sales_channel_set_stock_sync", { p_tenant_id: TENANT_A, p_connection_id: CONNECTION, p_enabled: false });
  });

  it("busca curta não consulta o banco", async () => {
    const rpc = signedIn(["sales_channels.manage"]);
    expect(await searchLinkCatalogAction({ query: "a" })).toEqual({ ok: true, data: [] });
    expect(rpc).not.toHaveBeenCalled();
  });
});
