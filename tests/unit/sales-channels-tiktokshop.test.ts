import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { channelOrderStockState } from "@/features/sales-channels/stock-schema";
import {
  mapTikTokShopListings,
  mapTikTokShopOrder,
  mapTikTokShopStatus,
  parseTikTokShopPush,
  TIKTOK_SHOP_CANCEL_REQUESTED,
} from "@/lib/sales-channels/tiktokshop/mapper";
import { verifyTikTokShopWebhookSignature } from "@/lib/sales-channels/tiktokshop/sign";

// Exemplo reproduzível da documentação (Webhooks overview).
const DOC_BODY =
  '{"type":1,"tts_notification_id":"7380066284010030890","shop_id":"7495540735365777507","timestamp":1718305585,"data":{"is_on_hold_order":true,"order_id":"576653688135258178","order_status":"UNPAID","update_time":1718305585}}';
const DOC_SIGNATURE = "5dec0f11ec2f6783b8deee53c9ffbf8d024302f7c7e7fa55a35d17629031ac05";

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: String(Math.floor(Math.random() * 1e12)),
    product_id: "1729582718312380123",
    sku_id: "2729382476852921560",
    product_name: "Camiseta Básica",
    sku_name: "Preta, M",
    seller_sku: "CAM-PRE-M",
    sale_price: "49.90",
    currency: "BRL",
    display_status: "TO_SHIP",
    package_status: "TO_FULFILL",
    ...overrides,
  };
}

function order(overrides: Record<string, unknown> = {}) {
  return {
    id: "576461413038785752",
    status: "AWAITING_SHIPMENT",
    create_time: 1766400000,
    update_time: 1766400600,
    paid_time: 1766400060,
    payment: { currency: "BRL", total_amount: "99.80", sub_total: "99.80" },
    line_items: [line(), line()],
    // Dados pessoais que nunca podem sair do mapeamento.
    recipient_address: { name: "Fulano", full_address: "Rua X, 1", phone_number: "(11) 9****-0000" },
    cpf: "123.456.789-00",
    buyer_email: "x@chat.seller.tiktok.com",
    user_id: "7021436810468230477",
    ...overrides,
  };
}

describe("assinatura do webhook", () => {
  it("confere com o exemplo oficial", () => {
    expect(verifyTikTokShopWebhookSignature({ appKey: "abcdef", appSecret: "123", rawBody: DOC_BODY, authorization: DOC_SIGNATURE })).toBe(true);
  });

  it("recusa corpo alterado, assinatura ausente, prefixo Bearer e outra chave", () => {
    const base = { appKey: "abcdef", appSecret: "123", rawBody: DOC_BODY };
    expect(verifyTikTokShopWebhookSignature({ ...base, rawBody: DOC_BODY.replace("UNPAID", "ON_HOLD"), authorization: DOC_SIGNATURE })).toBe(false);
    expect(verifyTikTokShopWebhookSignature({ ...base, authorization: null })).toBe(false);
    expect(verifyTikTokShopWebhookSignature({ ...base, authorization: `Bearer ${DOC_SIGNATURE}` })).toBe(false);
    expect(verifyTikTokShopWebhookSignature({ ...base, appSecret: "124", authorization: DOC_SIGNATURE })).toBe(false);
    expect(verifyTikTokShopWebhookSignature({ ...base, authorization: DOC_SIGNATURE.toUpperCase() })).toBe(false);
  });
});

describe("pedido", () => {
  it("cada line_item é uma unidade; mesmo produto+SKU soma", () => {
    const mapped = mapTikTokShopOrder(order());
    expect(mapped.items).toHaveLength(1);
    expect(mapped.items[0]).toMatchObject({
      externalItemId: "1729582718312380123",
      externalVariationId: "2729382476852921560",
      quantity: 2,
      unitPrice: 49.9,
      sellerSku: "CAM-PRE-M",
      variationLabel: "Preta, M",
    });
    expect(mapped).toMatchObject({
      externalStatus: "AWAITING_SHIPMENT",
      externalStatusDetail: null,
      vexoStatus: "PAID",
      currency: "BRL",
      totalAmount: 99.8,
      paidAmount: 99.8,
      orderedAt: new Date(1766400000 * 1000).toISOString(),
      closedAt: new Date(1766400060 * 1000).toISOString(),
    });
  });

  it("variações diferentes ficam separadas", () => {
    const mapped = mapTikTokShopOrder(order({ line_items: [line(), line({ sku_id: "2729382476852921561", sku_name: "Preta, G" })] }));
    expect(mapped.items.map((i) => [i.externalVariationId, i.quantity])).toEqual([
      ["2729382476852921560", 1],
      ["2729382476852921561", 1],
    ]);
  });

  it("não leva nenhum dado pessoal do comprador", () => {
    const text = JSON.stringify(mapTikTokShopOrder(order()));
    for (const secret of ["Fulano", "Rua X", "123.456.789-00", "chat.seller.tiktok.com", "7021436810468230477", "9****"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("não pago: sem valor pago e status VEXO pendente", () => {
    const mapped = mapTikTokShopOrder(order({ status: "UNPAID", paid_time: null }));
    expect(mapped.paidAmount).toBeNull();
    expect(mapped.closedAt).toBeNull();
    expect(mapped.vexoStatus).toBe("PENDING");
  });

  it("pedido de cancelamento do comprador vira o marcador de revisão", () => {
    expect(mapTikTokShopOrder(order({ is_buyer_request_cancel: true })).externalStatusDetail).toBe(TIKTOK_SHOP_CANCEL_REQUESTED);
    expect(mapTikTokShopOrder(order({ is_buyer_request_cancel: false, request_cancel_time: 1766400700 })).externalStatusDetail).toBeNull();
    // Busca sem o campo booleano: request_cancel_time sem cancel_time.
    expect(mapTikTokShopOrder(order({ request_cancel_time: 1766400700 })).externalStatusDetail).toBe(TIKTOK_SHOP_CANCEL_REQUESTED);
    expect(mapTikTokShopOrder(order({ status: "CANCELLED", is_buyer_request_cancel: true })).externalStatusDetail).toBeNull();
  });

  it("kit virtual e caixa surpresa entram sem identificador de anúncio (revisão)", () => {
    const mapped = mapTikTokShopOrder(
      order({
        line_items: [
          line(),
          line({ id: "1", product_id: "9", sku_id: "8", combined_listing_skus: [{ sku_id: "1", product_id: "2" }] }),
          line({ id: "2", product_id: "7", sku_id: "6", is_unboxing_item: true }),
        ],
      }),
    );
    expect(mapped.items.filter((i) => i.externalItemId === null)).toHaveLength(2);
    expect(mapped.items.find((i) => i.externalItemId === "1729582718312380123")?.quantity).toBe(1);
  });

  it("envio: antes da coleta, coletado e status desconhecido", () => {
    expect(mapTikTokShopOrder(order()).shipment).toEqual({ status: "TO_FULFILL", shippedAt: null });
    expect(mapTikTokShopOrder(order({ line_items: [line({ package_status: "PROCESSING" })] })).shipment).toEqual({ status: "PROCESSING", shippedAt: null });
    expect(mapTikTokShopOrder(order({ status: "IN_TRANSIT", collection_time: 1766401000 })).shipment).toEqual({
      status: "FULFILLING",
      shippedAt: new Date(1766401000 * 1000).toISOString(),
    });
    expect(mapTikTokShopOrder(order({ line_items: [line({ package_status: "COMPLETED" })] })).shipment?.status).toBe("COMPLETED");
    expect(mapTikTokShopOrder(order({ line_items: [line({ package_status: "NOVO_STATUS" })] })).shipment?.status).toBe("NOVO_STATUS");
    expect(mapTikTokShopOrder(order({ status: "CANCELLED", line_items: [line({ package_status: "CANCELLED" })] })).shipment).toEqual({
      status: "CANCELLED",
      shippedAt: null,
    });
  });

  it("recusa id fora do formato", () => {
    expect(() => mapTikTokShopOrder(order({ id: "1; drop table" }))).toThrow();
  });
});

describe("status", () => {
  it("mapeia os status documentados", () => {
    expect(["UNPAID", "ON_HOLD", "AWAITING_SHIPMENT", "PARTIALLY_SHIPPING", "AWAITING_COLLECTION", "IN_TRANSIT", "DELIVERED", "COMPLETED", "CANCELLED", "X"].map(mapTikTokShopStatus)).toEqual(
      ["PENDING", "PAID", "PAID", "PREPARING", "PREPARING", "SHIPPED", "DELIVERED", "DELIVERED", "CANCELLED", null],
    );
  });

  it("regra de estoque: baixa a partir de ON_HOLD; pedido de cancelamento vai para revisão", () => {
    expect(channelOrderStockState("tiktokshop", "UNPAID")).toBe("unpaid");
    expect(channelOrderStockState("tiktokshop", "ON_HOLD")).toBe("paid");
    expect(channelOrderStockState("tiktokshop", "COMPLETED")).toBe("paid");
    expect(channelOrderStockState("tiktokshop", "AWAITING_SHIPMENT", "cancel_requested")).toBe("review");
    expect(channelOrderStockState("tiktokshop", "CANCELLED", "cancel_requested")).toBe("cancelled");
    expect(channelOrderStockState("tiktokshop", "DESCONHECIDO")).toBe("unpaid");
    // Outros canais ignoram o marcador.
    expect(channelOrderStockState("shopee", "READY_TO_SHIP", "cancel_requested")).toBe("paid");
  });
});

describe("catálogo", () => {
  const product = {
    id: "1729592969712207008",
    title: "Meia Invisível",
    status: "ACTIVATE",
    update_time: 1766400000,
    skus: [
      { id: "1729592969712207012", seller_sku: "MEIA-P", inventory: [{ quantity: 3 }, { quantity: 2 }], status_info: { status: "NORMAL" } },
      { id: "1729592969712207013", seller_sku: "MEIA-G", inventory: [{ quantity: 0 }] },
    ],
  };

  it("uma linha por SKU, rótulo vindo do Get Product e estoque somado", () => {
    const detail = {
      id: product.id,
      skus: [
        { id: "1729592969712207012", sales_attributes: [{ name: "Tamanho", value_name: "P" }] },
        { id: "1729592969712207013", sales_attributes: [{ name: "Tamanho", value_name: "G" }] },
      ],
    };
    const rows = mapTikTokShopListings(product, detail);
    expect(rows).toEqual([
      expect.objectContaining({ externalItemId: product.id, externalVariationId: "1729592969712207012", variationLabel: "Tamanho: P", channelStock: 5, variationSku: "MEIA-P", variationStatus: "NORMAL" }),
      expect.objectContaining({ externalVariationId: "1729592969712207013", variationLabel: "Tamanho: G", channelStock: 0 }),
    ]);
  });

  it("produto de SKU único não leva rótulo de variação", () => {
    const rows = mapTikTokShopListings({ ...product, skus: [product.skus[0]] });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.variationLabel).toBeNull();
  });
});

describe("notificações", () => {
  it("pedido (1, 11, 12) usa o tts_notification_id para deduplicar", () => {
    expect(parseTikTokShopPush(DOC_BODY)).toEqual({
      kind: "order",
      type: 1,
      shopId: "7495540735365777507",
      orderId: "576653688135258178",
      dedupeKey: "n:7380066284010030890",
    });
    for (const type of [11, 12]) {
      const push = parseTikTokShopPush(JSON.stringify({ type, tts_notification_id: `t${type}`, shop_id: "1", timestamp: 1, data: { order_id: "2" } }));
      expect(push).toMatchObject({ kind: "order", type, orderId: "2" });
    }
  });

  it("desautorização e vencimento", () => {
    expect(parseTikTokShopPush(JSON.stringify({ type: 6, tts_notification_id: "a", shop_id: "7494049642642441621", timestamp: 1, data: { message: "x" } }))).toEqual({
      kind: "deauthorized",
      shopId: "7494049642642441621",
      dedupeKey: "n:a",
    });
    expect(parseTikTokShopPush(JSON.stringify({ type: 7, tts_notification_id: "b", shop_id: "1", timestamp: 1, data: {} }))?.kind).toBe("ignored");
  });

  it("recusa formato inválido", () => {
    expect(parseTikTokShopPush("{")).toBeNull();
    expect(parseTikTokShopPush(JSON.stringify({ type: 1, shop_id: "1", data: { order_id: "../x" } }))).toBeNull();
    expect(parseTikTokShopPush(JSON.stringify({ type: 1, data: { order_id: "2" } }))).toBeNull();
  });

  it("confere a assinatura calculada localmente", () => {
    const sig = createHmac("sha256", "s").update(`k${DOC_BODY}`).digest("hex");
    expect(verifyTikTokShopWebhookSignature({ appKey: "k", appSecret: "s", rawBody: DOC_BODY, authorization: sig })).toBe(true);
  });
});
