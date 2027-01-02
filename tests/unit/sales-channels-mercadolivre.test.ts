import { afterEach, describe, expect, it, vi } from "vitest";

import { channelFetchJson } from "@/lib/sales-channels/http";
import { formatMercadoLivreDate, getMercadoLivreOrder, getMercadoLivreShipment, searchMercadoLivreOrders } from "@/lib/sales-channels/mercadolivre/api";
import { mapMercadoLivreOrder, mapMercadoLivreShipment, mapMercadoLivreStatus } from "@/lib/sales-channels/mercadolivre/mapper";
import { buildMercadoLivreAuthorizeUrl, classifyMercadoLivreOAuthError, exchangeMercadoLivreCode, refreshMercadoLivreToken } from "@/lib/sales-channels/mercadolivre/oauth";
import { ChannelApiError, toUpsertPayload } from "@/lib/sales-channels/types";

/**
 * Formatos usados aqui reproduzem os exemplos oficiais de
 * https://developers.mercadolivre.com.br/pt_br/autenticacao-e-autorizacao e
 * https://developers.mercadolivre.com.br/pt_br/gerenciamento-de-vendas
 * (dados fictícios; nenhum dado real de comprador).
 */

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const ORDER_FIXTURE = {
  id: 2000003508419013,
  date_created: "2026-12-20T10:15:00.000-03:00",
  date_closed: "2026-12-20T10:16:00.000-03:00",
  last_updated: "2026-12-20T11:00:00.000-03:00",
  pack_id: null,
  status: "paid",
  status_detail: null,
  tags: ["paid", "not_delivered"],
  total_amount: 149.9,
  paid_amount: 149.9,
  currency_id: "BRL",
  buyer: { id: 123, nickname: "COMPRADOR_TESTE" },
  seller: { id: 456 },
  order_items: [
    {
      item: {
        id: "MLB123",
        title: "Camiseta básica",
        variation_id: 987,
        seller_sku: "CAM-PRETA-M",
        variation_attributes: [
          { id: "COLOR", name: "Cor", value_name: "Preta" },
          { id: "SIZE", name: "Tamanho", value_name: "M" },
        ],
      },
      quantity: 2,
      unit_price: 74.95,
      currency_id: "BRL",
    },
  ],
};

describe("Mercado Livre — OAuth", () => {
  it("URL de autorização do Brasil com PKCE S256 e state", () => {
    const url = new URL(buildMercadoLivreAuthorizeUrl({ clientId: "123", redirectUri: "https://loja.exemplo/api/oauth/mercadolivre/callback", state: "st", codeChallenge: "ch" }));
    expect(url.origin + url.pathname).toBe("https://auth.mercadolivre.com.br/authorization");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("123");
    expect(url.searchParams.get("redirect_uri")).toBe("https://loja.exemplo/api/oauth/mercadolivre/callback");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("code_challenge")).toBe("ch");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("troca de code: POST form-urlencoded com code_verifier, sem nova tentativa automática", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { access_token: "APP_USR-a", token_type: "bearer", expires_in: 21600, scope: "offline_access read", user_id: 456, refresh_token: "TG-r" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const tokens = await exchangeMercadoLivreCode({ clientId: "123", clientSecret: "s", code: "TG-code", redirectUri: "https://x/cb", codeVerifier: "verifier" });

    expect(tokens.userId).toBe("456");
    expect(tokens.accessToken).toBe("APP_USR-a");
    expect(tokens.refreshToken).toBe("TG-r");
    expect(tokens.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 21_000_000);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.mercadolibre.com/oauth/token");
    expect(init.method).toBe("POST");
    expect(init.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    const body = new URLSearchParams(init.body as string);
    expect(body.get("grant_type")).toBe("authorization_code");
    expect(body.get("code_verifier")).toBe("verifier");
    expect(body.get("redirect_uri")).toBe("https://x/cb");
  });

  it("renovação com invalid_grant: erro classificado, mensagem sem token e uma única tentativa", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(400, { error: "invalid_grant", status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    const err = await refreshMercadoLivreToken({ clientId: "123", clientSecret: "secret-value", refreshToken: "TG-refresh-secret" }).catch((e) => e);
    expect(err).toBeInstanceOf(ChannelApiError);
    expect(err.code).toBe("INVALID_GRANT");
    expect(err.message).not.toContain("TG-refresh-secret");
    expect(err.message).not.toContain("secret-value");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("classifica os códigos de erro documentados", () => {
    expect(classifyMercadoLivreOAuthError(400, { error: "invalid_client" })).toBe("INVALID_CLIENT");
    expect(classifyMercadoLivreOAuthError(400, { error: "invalid_operator_user_id" })).toBe("OPERATOR_USER");
    expect(classifyMercadoLivreOAuthError(429, { error: "local_rate_limited" })).toBe("RATE_LIMITED");
    expect(classifyMercadoLivreOAuthError(401, { error: "unauthorized_application" })).toBe("APP_BLOCKED");
    expect(classifyMercadoLivreOAuthError(400, { message: "invalid_grant" })).toBe("INVALID_GRANT");
    expect(classifyMercadoLivreOAuthError(400, {})).toBeNull();
  });

  it("resposta de token sem user_id é recusada", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { access_token: "a", expires_in: 21600 })));
    await expect(exchangeMercadoLivreCode({ clientId: "1", clientSecret: "s", code: "c", redirectUri: "r", codeVerifier: "v" })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});

describe("Mercado Livre — pedidos", () => {
  it("busca por data de atualização, ordem crescente, offset/limit e Bearer", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { results: [ORDER_FIXTURE], paging: { total: 51, offset: 0, limit: 50 } }));
    vi.stubGlobal("fetch", fetchMock);
    const page = await searchMercadoLivreOrders({
      accessToken: "APP_USR-a",
      sellerId: "456",
      updatedFrom: new Date("2026-12-01T00:00:00.000Z"),
      updatedTo: new Date("2026-12-08T00:00:00.000Z"),
      offset: 0,
    });
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.pathname).toBe("/orders/search");
    expect(url.searchParams.get("seller")).toBe("456");
    expect(url.searchParams.get("order.date_last_updated.from")).toBe("2026-12-01T00:00:00.000-00:00");
    expect(url.searchParams.get("order.date_last_updated.to")).toBe("2026-12-08T00:00:00.000-00:00");
    expect(url.searchParams.get("sort")).toBe("date_asc");
    expect(url.searchParams.get("limit")).toBe("50");
    expect(fetchMock.mock.calls[0]![1].headers.authorization).toBe("Bearer APP_USR-a");
    expect(page.total).toBe(51);
    expect(page.results).toHaveLength(1);
  });

  it("formato de data igual ao exemplo oficial", () => {
    expect(formatMercadoLivreDate(new Date("2015-07-01T00:00:00.000Z"))).toBe("2015-07-01T00:00:00.000-00:00");
  });

  it("pedido inexistente (404) devolve null em vez de falhar a sincronização", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(404, { message: "order_not_found" })));
    await expect(getMercadoLivreOrder("t", "1")).resolves.toBeNull();
  });

  it("mapeia pedido: status original preservado, itens com SKU e variação, sem dados do comprador", () => {
    const mapped = mapMercadoLivreOrder(ORDER_FIXTURE);
    expect(mapped.externalOrderId).toBe("2000003508419013");
    expect(mapped.externalStatus).toBe("paid");
    expect(mapped.vexoStatus).toBe("PAID");
    expect(mapped.totalAmount).toBe(149.9);
    expect(mapped.orderedAt).toBe("2026-12-20T13:15:00.000Z");
    expect(mapped.externalUpdatedAt).toBe("2026-12-20T14:00:00.000Z");
    expect(mapped.items).toEqual([
      { externalItemId: "MLB123", externalVariationId: "987", sellerSku: "CAM-PRETA-M", title: "Camiseta básica", variationLabel: "Cor: Preta · Tamanho: M", quantity: 2, unitPrice: 74.95, currency: "BRL" },
    ]);
    expect(JSON.stringify(mapped)).not.toContain("COMPRADOR_TESTE");
  });

  it("mapa de status para o VEXO", () => {
    expect(mapMercadoLivreStatus("confirmed")).toBe("PENDING");
    expect(mapMercadoLivreStatus("payment_required")).toBe("PENDING");
    expect(mapMercadoLivreStatus("payment_in_process")).toBe("PENDING");
    expect(mapMercadoLivreStatus("partially_paid")).toBe("PENDING");
    expect(mapMercadoLivreStatus("paid")).toBe("PAID");
    expect(mapMercadoLivreStatus("paid", ["delivered"])).toBe("DELIVERED");
    expect(mapMercadoLivreStatus("pending_cancel")).toBe("CANCELLED");
    expect(mapMercadoLivreStatus("cancelled")).toBe("CANCELLED");
    expect(mapMercadoLivreStatus("invalid")).toBe("CANCELLED");
    expect(mapMercadoLivreStatus("partially_refunded")).toBeNull();
    expect(mapMercadoLivreStatus("status_novo")).toBeNull();
  });

  it("guarda date_closed (elegibilidade da baixa) e o ID do envio, sem consultar o envio", () => {
    const mapped = mapMercadoLivreOrder({ ...ORDER_FIXTURE, shipping: { id: 41297142475 } });
    expect(mapped.closedAt).toBe("2026-12-20T13:16:00.000Z");
    expect(mapped.shippingId).toBe("41297142475");
    expect(mapped.shipment).toBeUndefined();
    const payload = toUpsertPayload(mapped);
    expect(payload).toMatchObject({ external_closed_at: "2026-12-20T13:16:00.000Z", shipping_id: "41297142475", shipment_known: false, shipment_status: null });
    expect(mapMercadoLivreOrder({ ...ORDER_FIXTURE, date_closed: null }).closedAt).toBeNull();
  });

  it("envio: status e data de saída; envio consultado vai no payload", () => {
    expect(mapMercadoLivreShipment({ status: "ready_to_ship", status_history: { date_shipped: null } })).toEqual({ status: "ready_to_ship", shippedAt: null });
    expect(mapMercadoLivreShipment({ status: "shipped", status_history: { date_shipped: "2026-12-21T09:00:00.000-03:00" } })).toEqual({
      status: "shipped",
      shippedAt: "2026-12-21T12:00:00.000Z",
    });
    const payload = toUpsertPayload({ ...mapMercadoLivreOrder(ORDER_FIXTURE), shipment: { status: "shipped", shippedAt: "2026-12-21T12:00:00.000Z" } });
    expect(payload).toMatchObject({ shipment_known: true, shipment_status: "shipped", shipment_shipped_at: "2026-12-21T12:00:00.000Z" });
  });

  it("GET /shipments/{id}: 404 e 403 viram envio desconhecido (revisão), outros erros sobem", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(404, {})));
    await expect(getMercadoLivreShipment("t", "1")).resolves.toBeNull();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(403, {})));
    await expect(getMercadoLivreShipment("t", "1")).resolves.toBeNull();
    const ok = vi.fn().mockResolvedValue(jsonResponse(200, { status: "delivered" }));
    vi.stubGlobal("fetch", ok);
    await expect(getMercadoLivreShipment("t", "41297142475")).resolves.toEqual({ status: "delivered" });
    expect(String(ok.mock.calls[0]![0])).toBe("https://api.mercadolibre.com/shipments/41297142475");
    expect((ok.mock.calls[0]![1] as RequestInit).method ?? "GET").toBe("GET");
  });

  it("pedido cancelado mantém o motivo original em status_detail", () => {
    const mapped = mapMercadoLivreOrder({ ...ORDER_FIXTURE, status: "cancelled", status_detail: { code: "x", description: "Cancelado pelo comprador" } });
    expect(mapped.vexoStatus).toBe("CANCELLED");
    expect(mapped.externalStatusDetail).toBe("Cancelado pelo comprador");
  });
});

describe("channelFetchJson", () => {
  it("429 e 5xx: novas tentativas com backoff; 400 não é repetido", async () => {
    const sleep = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, {}))
      .mockResolvedValueOnce(jsonResponse(503, {}))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(channelFetchJson({ channel: "mercadolivre", operation: "get", url: "https://api.mercadolibre.com/x", sleep })).resolves.toMatchObject({ data: { ok: true } });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);

    const badRequest = vi.fn().mockResolvedValue(jsonResponse(400, {}));
    vi.stubGlobal("fetch", badRequest);
    await expect(channelFetchJson({ channel: "mercadolivre", operation: "get", url: "https://api.mercadolibre.com/x", sleep })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(badRequest).toHaveBeenCalledTimes(1);
  });
});
