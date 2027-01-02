import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { channelOrderStockState, canRestockFromReview } from "@/features/sales-channels/stock-schema";
import { describeSalesChannelError } from "@/features/sales-channels/schema";
import {
  classifyShopeeError,
  exchangeShopeeCode,
  getShopeeOrderDetails,
  getShopeeShopInfo,
  listShopeeItems,
  listShopeeOrders,
  refreshShopeeToken,
  shopeeErrorName,
  SHOPEE_ORDER_DETAIL_FIELDS,
} from "@/lib/sales-channels/shopee/api";
import { createShopeeAdapter } from "@/lib/sales-channels/shopee/adapter";
import { mapShopeeListings, mapShopeeOrder, parseShopeePush, shopeeShipmentFromPackages } from "@/lib/sales-channels/shopee/mapper";
import { signShopeePublic, signShopeeShop, verifyShopeePushSignature } from "@/lib/sales-channels/shopee/sign";
import { ChannelApiError, toUpsertPayload } from "@/lib/sales-channels/types";

const CONFIG = { partnerId: "2001234", partnerKey: "test-partner-key-not-real", environment: "sandbox" as const };
const SHOP = { ...CONFIG, accessToken: "shop-access-token", shopId: "600001" };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** Recorte do exemplo oficial de v2.order.get_order_detail (sem dados pessoais). */
const ORDER_SAMPLE = {
  order_sn: "201214JAJXU6G7",
  order_status: "READY_TO_SHIP",
  currency: "BRL",
  total_amount: 129.9,
  create_time: 1607930885,
  update_time: 1608134691,
  pay_time: 1607931000,
  item_list: [
    { item_id: 2600144043, item_name: "Camiseta", item_sku: "CAM", model_id: 0, model_name: "-", model_sku: "-", model_quantity_purchased: 2, model_discounted_price: 49.9 },
    { item_id: 2600144044, item_name: "Bolsa", item_sku: "BOL", model_id: 9001, model_name: "Azul", model_sku: "BOL-AZ", model_quantity_purchased: 1, model_discounted_price: 30.1 },
  ],
  package_list: [{ package_number: "OFG0001", logistics_status: "LOGISTICS_READY" }],
};

describe("assinatura do push (url|corpo cru)", () => {
  const url = "https://loja.example/api/webhooks/shopee";
  const body = '{"data":{"items":[],"ordersn":"220810QSK8S7BX","status":"PROCESSED","completed_scenario":"","update_time":1660123127},"shop_id":727720655,"code":3,"timestamp":1660123127}';
  const sign = (u: string, b: string) => createHmac("sha256", CONFIG.partnerKey).update(`${u}|${b}`).digest("hex");

  it("aceita a assinatura calculada sobre a URL de callback e o corpo cru", () => {
    expect(verifyShopeePushSignature({ url, rawBody: body, partnerKey: CONFIG.partnerKey, authorization: sign(url, body) })).toBe(true);
    expect(verifyShopeePushSignature({ url, rawBody: body, partnerKey: CONFIG.partnerKey, authorization: sign(url, body).toUpperCase() })).toBe(true);
  });

  it("recusa corpo reserializado, URL diferente, chave errada e cabeçalho malformado", () => {
    const reserialized = JSON.stringify(JSON.parse(body), null, 1);
    expect(verifyShopeePushSignature({ url, rawBody: reserialized, partnerKey: CONFIG.partnerKey, authorization: sign(url, body) })).toBe(false);
    expect(verifyShopeePushSignature({ url: `${url}?x=1`, rawBody: body, partnerKey: CONFIG.partnerKey, authorization: sign(url, body) })).toBe(false);
    expect(verifyShopeePushSignature({ url, rawBody: body, partnerKey: "outra", authorization: sign(url, body) })).toBe(false);
    expect(verifyShopeePushSignature({ url, rawBody: body, partnerKey: CONFIG.partnerKey, authorization: null })).toBe(false);
    expect(verifyShopeePushSignature({ url, rawBody: body, partnerKey: CONFIG.partnerKey, authorization: "Bearer abc" })).toBe(false);
  });
});

describe("mapShopeeOrder", () => {
  it("preserva o status original, usa pay_time como confirmação e model_id 0 como sem variação", () => {
    const order = mapShopeeOrder(ORDER_SAMPLE);
    expect(order.externalOrderId).toBe("201214JAJXU6G7");
    expect(order.externalStatus).toBe("READY_TO_SHIP");
    expect(order.vexoStatus).toBe("PAID");
    expect(order.closedAt).toBe(new Date(1607931000 * 1000).toISOString());
    expect(order.orderedAt).toBe(new Date(1607930885 * 1000).toISOString());
    expect(order.paidAmount).toBe(129.9);
    expect(order.items[0]).toMatchObject({ externalItemId: "2600144043", externalVariationId: null, sellerSku: "CAM", variationLabel: null, quantity: 2 });
    expect(order.items[1]).toMatchObject({ externalItemId: "2600144044", externalVariationId: "9001", sellerSku: "BOL-AZ", variationLabel: "Azul" });
    expect(order.shipment).toEqual({ status: "LOGISTICS_READY", shippedAt: null });
    expect(order.shippingId).toBe("OFG0001");
  });

  it("pedido não pago: sem confirmação nem valor pago", () => {
    const order = mapShopeeOrder({ ...ORDER_SAMPLE, order_status: "UNPAID", pay_time: null });
    expect(order.closedAt).toBeNull();
    expect(order.paidAmount).toBeNull();
    expect(order.vexoStatus).toBe("PENDING");
  });

  it("sem package_list o envio fica desconhecido (não sobrescreve o gravado)", () => {
    const order = mapShopeeOrder({ ...ORDER_SAMPLE, package_list: undefined });
    expect(order.shipment).toBeNull();
    expect(toUpsertPayload(order).shipment_known).toBe(false);
  });

  it("formato fora do documentado é recusado", () => {
    expect(() => mapShopeeOrder({ order_sn: "X" })).toThrow();
  });
});

describe("shopeeShipmentFromPackages", () => {
  it("basta um pacote coletado para o pedido contar como enviado", () => {
    expect(
      shopeeShipmentFromPackages([
        { package_number: "A", logistics_status: "LOGISTICS_READY" },
        { package_number: "B", logistics_status: "LOGISTICS_PICKUP_DONE" },
      ]),
    ).toEqual({ status: "LOGISTICS_PICKUP_DONE", shippedAt: null });
    expect(shopeeShipmentFromPackages([{ package_number: "A", logistics_status: "LOGISTICS_INVALID" }])?.status).toBe("LOGISTICS_INVALID");
    expect(shopeeShipmentFromPackages([])).toBeNull();
  });
});

describe("mapShopeeListings", () => {
  const base = { item_id: 800, item_name: "Bolsa", item_sku: "BOL", item_status: "NORMAL", has_model: true, update_time: 1700000000 };

  it("uma linha por variação, com rótulo montado pelas opções", () => {
    const models = {
      tier_variation: [
        { name: "Cor", option_list: [{ option: "Azul" }, { option: "Preta" }] },
        { name: "Tamanho", option_list: [{ option: "P" }, { option: "M" }] },
      ],
      model: [
        { model_id: 11, model_sku: "BOL-AZ-P", model_status: "MODEL_NORMAL", tier_index: [0, 0], stock_info_v2: { summary_info: { total_available_stock: 4 } } },
        { model_id: 12, model_sku: "-", model_status: "MODEL_UNAVAILABLE", tier_index: [1, 1] },
      ],
    };
    const listings = mapShopeeListings(base, models);
    expect(listings).toHaveLength(2);
    expect(listings[0]).toMatchObject({ externalItemId: "800", externalVariationId: "11", variationSku: "BOL-AZ-P", variationLabel: "Cor: Azul · Tamanho: P", channelStock: 4 });
    expect(listings[1]).toMatchObject({ externalVariationId: "12", variationSku: null, variationLabel: "Cor: Preta · Tamanho: M", variationStatus: "MODEL_UNAVAILABLE" });
  });

  it("anúncio sem variação vira uma linha sem variação", () => {
    const listings = mapShopeeListings({ ...base, has_model: false, stock_info_v2: { summary_info: { total_available_stock: 7 } } }, null);
    expect(listings).toEqual([expect.objectContaining({ externalItemId: "800", externalVariationId: null, itemSku: "BOL", channelStock: 7 })]);
  });
});

describe("parseShopeePush", () => {
  it("order_status_push (código 3) do exemplo oficial", () => {
    const push = parseShopeePush(
      '{"data":{"items":[],"ordersn":"220810QSK8S7BX","status":"PROCESSED","completed_scenario":"","update_time":1660123127},"shop_id":727720655,"code":3,"timestamp":1660123127}',
    );
    expect(push).toEqual({
      kind: "order_status",
      shopId: "727720655",
      orderSn: "220810QSK8S7BX",
      status: "PROCESSED",
      updateTime: 1660123127,
      dedupeKey: "3:727720655:220810QSK8S7BX:PROCESSED:1660123127",
    });
  });

  it("cancelamento e expiração da autorização (código 2)", () => {
    const cancelled = parseShopeePush('{"data":{"authorize_type":"expiry","shopid":220000,"success":1},"code":2,"partner_id":800000,"timestamp":1653394175}');
    expect(cancelled).toMatchObject({ kind: "authorization_cancelled", shopIds: ["220000"] });
  });

  it("outros códigos são ignorados; JSON inválido é recusado", () => {
    expect(parseShopeePush('{"code":12,"timestamp":1,"data":{"shop_expire_soon":[1]}}')).toMatchObject({ kind: "ignored", code: 12 });
    expect(parseShopeePush("not json")).toBeNull();
    expect(parseShopeePush('{"code":3,"data":{"ordersn":"X"}}')).toBeNull();
  });
});

describe("erros da Shopee", () => {
  it("remove o prefixo de módulo e ignora valores vazios", () => {
    expect(shopeeErrorName({ error: "common.error_auth" })).toBe("error_auth");
    expect(shopeeErrorName({ error: "" })).toBeNull();
    expect(shopeeErrorName({ error: "-" })).toBeNull();
  });

  it("só falhas de autorização do vendedor pedem reconexão", () => {
    expect(classifyShopeeError("refresh_token_expired", 403)).toBe("INVALID_GRANT");
    expect(classifyShopeeError("invalid_code", 400)).toBe("INVALID_GRANT");
    expect(classifyShopeeError("error_merchant_refresh_token", 400)).toBe("INVALID_GRANT");
    expect(classifyShopeeError("invalid_acceess_token", 403)).toBe("UNAUTHORIZED");
    expect(classifyShopeeError("error_auth", 403)).toBe("UNAUTHORIZED");
    expect(classifyShopeeError("error_sign", 403)).toBe("INVALID_CLIENT");
    expect(classifyShopeeError("error_rate_limit", 429)).toBe("RATE_LIMITED");
    expect(classifyShopeeError(null, 503)).toBe("SERVER_ERROR");
  });

  it("mensagens ao lojista citam o canal certo", () => {
    expect(describeSalesChannelError("invalid_grant", "shopee")).toContain("Shopee");
    expect(describeSalesChannelError("invalid_grant")).toContain("Mercado Livre");
  });
});

describe("token (troca e renovação)", () => {
  it("troca o code por tokens com assinatura pública e partner_id numérico, sem repetir", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { access_token: "new-access", refresh_token: "new-refresh", expire_in: 14400, shop_id_list: [600001], error: "", request_id: "r" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const tokens = await exchangeShopeeCode(CONFIG, { code: "abc", shopId: "600001", mainAccountId: null });
    expect(tokens.accessToken).toBe("new-access");
    expect(tokens.refreshToken).toBe("new-refresh");
    expect(tokens.shopIds).toEqual(["600001"]);
    expect(tokens.expiresAt?.toISOString()).toBe("2026-12-22T16:00:00.000Z");
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://openplatform.sandbox.test-stable.shopee.sg/api/v2/auth/token/get");
    const timestamp = Number(parsed.searchParams.get("timestamp"));
    expect(parsed.searchParams.get("sign")).toBe(signShopeePublic({ ...CONFIG, path: "/api/v2/auth/token/get", timestamp }));
    expect(JSON.parse(String(init.body))).toEqual({ code: "abc", shop_id: 600001, partner_id: 2001234 });
  });

  it("refresh_token expirado vira INVALID_GRANT e não é repetido", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(403, { error: "refresh_token_expired", message: "expired" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(refreshShopeeToken(CONFIG, { refreshToken: "old", shopId: "600001" })).rejects.toMatchObject({ code: "INVALID_GRANT" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("erro no envelope com HTTP 200 também falha", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { error: "error_param", message: "Wrong parameters" })));
    await expect(exchangeShopeeCode(CONFIG, { code: "abc", shopId: "1", mainAccountId: null })).rejects.toBeInstanceOf(ChannelApiError);
  });
});

describe("APIs de loja (somente leitura)", () => {
  it("get_order_list por update_time com cursor e assinatura de loja", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { error: "", response: { more: true, next_cursor: "20", order_list: [{ order_sn: "A" }, { order_sn: "B" }] } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await listShopeeOrders(SHOP, { updatedFrom: new Date(1_700_000_000_000), updatedTo: new Date(1_700_086_400_000), cursor: "10" });
    expect(result).toEqual({ orderSns: ["A", "B"], nextCursor: "20" });
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.pathname).toBe("/api/v2/order/get_order_list");
    expect(url.searchParams.get("time_range_field")).toBe("update_time");
    expect(url.searchParams.get("time_from")).toBe("1700000000");
    expect(url.searchParams.get("time_to")).toBe("1700086400");
    expect(url.searchParams.get("cursor")).toBe("10");
    expect(url.searchParams.get("shop_id")).toBe("600001");
    const timestamp = Number(url.searchParams.get("timestamp"));
    expect(url.searchParams.get("sign")).toBe(signShopeeShop({ ...SHOP, path: "/api/v2/order/get_order_list", timestamp }));
    expect((fetchMock.mock.calls[0]![1] as RequestInit | undefined)?.method ?? "GET").toBe("GET");
  });

  it("última página: more=false encerra o cursor", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { response: { more: false, next_cursor: "", order_list: [] } })));
    expect(await listShopeeOrders(SHOP, { updatedFrom: new Date(0), updatedTo: new Date(1000), cursor: null })).toEqual({ orderSns: [], nextCursor: null });
  });

  it("get_order_detail pede só os campos usados (sem dados pessoais) e limita 50 por chamada", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { response: { order_list: [ORDER_SAMPLE] } }));
    vi.stubGlobal("fetch", fetchMock);
    await getShopeeOrderDetails(SHOP, ["201214JAJXU6G7"]);
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.searchParams.get("order_sn_list")).toBe("201214JAJXU6G7");
    expect(url.searchParams.get("response_optional_fields")).toBe(SHOPEE_ORDER_DETAIL_FIELDS);
    expect(SHOPEE_ORDER_DETAIL_FIELDS).not.toMatch(/recipient|buyer_user|buyer_username|address/);
    await expect(getShopeeOrderDetails(SHOP, Array.from({ length: 51 }, (_, i) => `S${i}`))).rejects.toThrow();
  });

  it("get_shop_info lê os campos da raiz do envelope", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { error: "", shop_name: "Loja Teste", region: "BR", status: "NORMAL" })));
    expect(await getShopeeShopInfo(SHOP)).toEqual({ shopName: "Loja Teste", region: "BR", status: "NORMAL" });
  });

  it("get_item_list envia os status como parâmetros repetidos e devolve o próximo offset", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { response: { item: [{ item_id: 1, item_status: "NORMAL", update_time: 5 }], has_next_page: true, next_offset: 100 } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const page = await listShopeeItems(SHOP, { offset: 0 });
    expect(page).toEqual({ items: [{ itemId: "1", status: "NORMAL", updateTime: 5 }], nextOffset: 100 });
    const url = new URL(fetchMock.mock.calls[0]![0] as string);
    expect(url.searchParams.getAll("item_status")).toEqual(["NORMAL", "UNLIST", "BANNED", "REVIEWING"]);
  });
});

describe("adaptador de pedidos", () => {
  it("cada página da lista vira um get_order_detail com os mesmos números", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { response: { more: true, next_cursor: "c2", order_list: [{ order_sn: "201214JAJXU6G7" }] } }))
      .mockResolvedValueOnce(jsonResponse(200, { response: { order_list: [ORDER_SAMPLE] } }));
    vi.stubGlobal("fetch", fetchMock);
    const adapter = createShopeeAdapter({ getAuth: async () => SHOP });
    const page = await adapter.fetchUpdatedPage({ from: new Date(0), to: new Date(1000) }, null);
    expect(page.nextPage).toBe("c2");
    expect(page.orders.map((o) => o.externalOrderId)).toEqual(["201214JAJXU6G7"]);
    expect(adapter.maxSliceMs).toBeLessThanOrEqual(15 * 24 * 60 * 60 * 1000);
  });

  it("fetchOrder devolve null quando a Shopee não traz o pedido pedido", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse(200, { response: { order_list: [] } })));
    const adapter = createShopeeAdapter({ getAuth: async () => SHOP });
    expect(await adapter.fetchOrder("NAOEXISTE")).toBeNull();
  });
});

describe("regra de estoque por canal (espelho do banco)", () => {
  it("Shopee", () => {
    for (const s of ["READY_TO_SHIP", "PROCESSED", "SHIPPED", "TO_CONFIRM_RECEIVE", "COMPLETED", "INVOICE_PENDING", "RETRY_SHIP"]) {
      expect(channelOrderStockState("shopee", s)).toBe("paid");
    }
    expect(channelOrderStockState("shopee", "CANCELLED")).toBe("cancelled");
    expect(channelOrderStockState("shopee", "IN_CANCEL")).toBe("review");
    expect(channelOrderStockState("shopee", "TO_RETURN")).toBe("review");
    expect(channelOrderStockState("shopee", "UNPAID")).toBe("unpaid");
    expect(channelOrderStockState("shopee", "paid")).toBe("unpaid");
  });

  it("Mercado Livre sem mudança", () => {
    expect(channelOrderStockState("mercadolivre", "paid")).toBe("paid");
    expect(channelOrderStockState("mercadolivre", "pending_cancel")).toBe("review");
    expect(channelOrderStockState("mercadolivre", "READY_TO_SHIP")).toBe("unpaid");
  });

  it("devolução da Shopee permite devolver ao estoque mesmo com COMPLETED", () => {
    expect(canRestockFromReview({ channel: "shopee", externalStatus: "COMPLETED", stockReviewReason: "return_requested" })).toBe(true);
    expect(canRestockFromReview({ channel: "shopee", externalStatus: "COMPLETED", stockReviewReason: "quantity_changed" })).toBe(false);
    expect(canRestockFromReview({ channel: "mercadolivre", externalStatus: "paid", stockReviewReason: "quantity_changed" })).toBe(false);
  });
});
