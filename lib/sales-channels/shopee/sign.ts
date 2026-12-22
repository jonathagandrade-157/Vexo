import { createHmac, timingSafeEqual } from "node:crypto";

import type { VexoOrderStatus } from "../types";

/**
 * Shopee Open Platform v2 — funções puras (sem rede), preparadas para o
 * aplicativo ISV "ERP System" do Brasil. Fontes oficiais lidas em
 * 22/12/2026:
 * - https://open.shopee.com/developer-guide/20 (autorização, token, assinatura)
 * - https://open.shopee.com/developer-guide/740 e /739 (app ERP no Brasil)
 * - https://open.shopee.com/developer-guide/16 (hosts da API)
 * - v2.order.get_order_list / v2.order.get_order_detail
 * - https://open.shopee.com/developer-guide/383 (status de pedido no Brasil)
 *
 * - https://open.shopee.com/developer-guide/18 (Push Mechanism: assinatura `url|corpo`)
 *
 * O fluxo depende do aplicativo criado, aprovado (Go-Live) e testado no
 * sandbox brasileiro (ver docs/runbooks/sales-channels.md). Até lá, só o
 * ambiente local e mocks exercitam estas funções.
 */
export const SHOPEE_AUTH_URLS = {
  production: "https://open.shopee.com.br/auth",
  sandbox: "https://open.sandbox.test-stable.shopee.com.br/auth",
} as const;

export const SHOPEE_API_HOSTS = {
  production: "https://openplatform.shopee.com.br",
  sandbox: "https://openplatform.sandbox.test-stable.shopee.sg",
} as const;

export const SHOPEE_PATHS = {
  tokenGet: "/api/v2/auth/token/get",
  accessTokenRefresh: "/api/v2/auth/access_token/get",
  orderList: "/api/v2/order/get_order_list",
  orderDetail: "/api/v2/order/get_order_detail",
  shopInfo: "/api/v2/shop/get_shop_info",
  itemList: "/api/v2/product/get_item_list",
  itemBaseInfo: "/api/v2/product/get_item_base_info",
  modelList: "/api/v2/product/get_model_list",
  lostPush: "/api/v2/push/get_lost_push_message",
  confirmLostPush: "/api/v2/push/confirm_consumed_lost_push_message",
} as const;

export const SHOPEE_CALLBACK_PATH = "/api/oauth/shopee/callback";
export const SHOPEE_WEBHOOK_PATH = "/api/webhooks/shopee";

/** HMAC-SHA256 em hexadecimal minúsculo com a partner_key. */
function hmacHex(partnerKey: string, base: string): string {
  return createHmac("sha256", partnerKey).update(base).digest("hex");
}

/** Chamadas públicas (token): partner_id + path + timestamp. */
export function signShopeePublic(params: { partnerId: string; partnerKey: string; path: string; timestamp: number }): string {
  return hmacHex(params.partnerKey, `${params.partnerId}${params.path}${params.timestamp}`);
}

/** Chamadas de loja: partner_id + path + timestamp + access_token + shop_id. */
export function signShopeeShop(params: {
  partnerId: string;
  partnerKey: string;
  path: string;
  timestamp: number;
  accessToken: string;
  shopId: string;
}): string {
  return hmacHex(params.partnerKey, `${params.partnerId}${params.path}${params.timestamp}${params.accessToken}${params.shopId}`);
}

/**
 * Assinatura do Push Mechanism: HMAC-SHA256 (hex) de `url|corpo cru` com a
 * partner_key, recebida no cabeçalho `Authorization`. O corpo precisa ser o
 * texto recebido, sem reserialização (a documentação desaconselha
 * `json.loads` antes de assinar). Comparação em tempo constante.
 */
export function verifyShopeePushSignature(params: { url: string; rawBody: string; partnerKey: string; authorization: string | null }): boolean {
  if (!params.authorization || !/^[0-9a-f]{64}$/i.test(params.authorization.trim())) return false;
  const expected = Buffer.from(hmacHex(params.partnerKey, `${params.url}|${params.rawBody}`), "hex");
  const received = Buffer.from(params.authorization.trim().toLowerCase(), "hex");
  return expected.length === received.length && timingSafeEqual(expected, received);
}

/** URL de autorização do vendedor (Brasil). `redirect_uri` precisa estar no domínio cadastrado no console. */
export function buildShopeeAuthorizeUrl(params: {
  environment: keyof typeof SHOPEE_AUTH_URLS;
  partnerId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(SHOPEE_AUTH_URLS[params.environment]);
  url.searchParams.set("partner_id", params.partnerId);
  url.searchParams.set("auth_type", "seller");
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", params.state);
  return url.toString();
}

/** Status oficiais do Brasil; o original é sempre preservado. */
export function mapShopeeStatus(status: string): VexoOrderStatus | null {
  switch (status) {
    case "UNPAID":
      return "PENDING";
    case "INVOICE_PENDING":
    case "READY_TO_SHIP":
      return "PAID";
    case "PROCESSED":
      return "PREPARING";
    case "SHIPPED":
    case "TO_CONFIRM_RECEIVE":
      return "SHIPPED";
    case "COMPLETED":
      return "DELIVERED";
    case "CANCELLED":
      return "CANCELLED";
    default:
      // IN_CANCEL, TO_RETURN e status novos: sem correspondência.
      return null;
  }
}
