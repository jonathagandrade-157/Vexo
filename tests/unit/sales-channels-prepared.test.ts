import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { getSalesChannelConfiguration } from "@/lib/env";
import { salesChannelStateKey } from "@/lib/sales-channels/oauth-state";
import { buildShopeeAuthorizeUrl, mapShopeeStatus, signShopeePublic, signShopeeShop } from "@/lib/sales-channels/shopee/sign";
import { buildTikTokShopAuthorizeUrl, signTikTokShopRequest } from "@/lib/sales-channels/tiktokshop/sign";

/**
 * Shopee e TikTok Shop: só as partes confirmadas na documentação oficial,
 * sem rede. As assinaturas são conferidas contra a fórmula escrita
 * diretamente a partir das páginas oficiais.
 */
describe("Shopee (preparado)", () => {
  it("assinatura de chamada pública: HMAC-SHA256(partner_id + path + timestamp)", () => {
    const expected = createHmac("sha256", "key").update("1000/api/v2/auth/token/get1700000000").digest("hex");
    expect(signShopeePublic({ partnerId: "1000", partnerKey: "key", path: "/api/v2/auth/token/get", timestamp: 1700000000 })).toBe(expected);
  });

  it("assinatura de chamada de loja inclui access_token e shop_id", () => {
    const expected = createHmac("sha256", "key").update("1000/api/v2/order/get_order_list1700000000tok42").digest("hex");
    expect(signShopeeShop({ partnerId: "1000", partnerKey: "key", path: "/api/v2/order/get_order_list", timestamp: 1700000000, accessToken: "tok", shopId: "42" })).toBe(expected);
  });

  it("URL de autorização do Brasil", () => {
    const url = new URL(buildShopeeAuthorizeUrl({ environment: "sandbox", partnerId: "1000", redirectUri: "https://x/cb", state: "st" }));
    expect(url.origin + url.pathname).toBe("https://open.sandbox.test-stable.shopee.com.br/auth");
    expect(url.searchParams.get("auth_type")).toBe("seller");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(new URL(buildShopeeAuthorizeUrl({ environment: "production", partnerId: "1", redirectUri: "r", state: "s" })).host).toBe("open.shopee.com.br");
  });

  it("mapa de status do Brasil, preservando os sem correspondência", () => {
    expect(mapShopeeStatus("UNPAID")).toBe("PENDING");
    expect(mapShopeeStatus("READY_TO_SHIP")).toBe("PAID");
    expect(mapShopeeStatus("PROCESSED")).toBe("PREPARING");
    expect(mapShopeeStatus("SHIPPED")).toBe("SHIPPED");
    expect(mapShopeeStatus("COMPLETED")).toBe("DELIVERED");
    expect(mapShopeeStatus("CANCELLED")).toBe("CANCELLED");
    expect(mapShopeeStatus("IN_CANCEL")).toBeNull();
    expect(mapShopeeStatus("TO_RETURN")).toBeNull();
  });
});

describe("TikTok Shop (preparado)", () => {
  it("assinatura: parâmetros ordenados sem sign/access_token, path, corpo, envolto pelo segredo", () => {
    const base = '/order/202309/ordersapp_keyAKids1,2shop_cipherSCtimestamp1700000000{"a":1}';
    const expected = createHmac("sha256", "sec").update(`sec${base}sec`).digest("hex");
    const sign = signTikTokShopRequest({
      path: "/order/202309/orders",
      query: { timestamp: "1700000000", ids: "1,2", app_key: "AK", shop_cipher: "SC", sign: "ignored", access_token: "ignored" },
      body: '{"a":1}',
      appSecret: "sec",
    });
    expect(sign).toBe(expected);
  });

  it("URL de autorização do vendedor (fora dos EUA)", () => {
    const url = new URL(buildTikTokShopAuthorizeUrl({ serviceId: "svc", state: "st" }));
    expect(url.origin + url.pathname).toBe("https://services.tiktokshop.com/open/authorize");
    expect(url.searchParams.get("service_id")).toBe("svc");
  });
});

describe("configuração dos canais", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("só informa presença, por canal", () => {
    expect(getSalesChannelConfiguration({})).toEqual({ mercadolivre: false, shopee: false, tiktokshop: false });
    expect(
      getSalesChannelConfiguration({ MERCADO_LIVRE_CLIENT_ID: "1", MERCADO_LIVRE_CLIENT_SECRET: "s", OAUTH_STATE_SECRET: "x".repeat(32), SHOPEE_PARTNER_ID: "abc", SHOPEE_PARTNER_KEY: "k" }),
    ).toEqual({ mercadolivre: true, shopee: false, tiktokshop: false });
  });

  it("chave do state é diferente por canal e diferente do segredo base", () => {
    const base = "x".repeat(32);
    expect(salesChannelStateKey(base, "mercadolivre")).not.toBe(salesChannelStateKey(base, "shopee"));
    expect(salesChannelStateKey(base, "mercadolivre")).not.toBe(base);
  });
});
