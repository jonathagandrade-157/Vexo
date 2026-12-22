import { createHmac } from "node:crypto";

/**
 * TikTok Shop Partner API — funções puras (sem rede). Fontes oficiais
 * lidas em 22/12/2026:
 * - https://partner.tiktokshop.com/docv2/page/authorization-overview-202407
 * - https://partner.tiktokshop.com/docv2/page/seller-authorization-guide
 * - https://partner.tiktokshop.com/docv2/page/sign-your-api-request
 * - https://partner.tiktokshop.com/docv2/page/common-parameters
 * - https://partner.tiktokshop.com/docv2/page/get-order-detail-202309
 *   (escopo seller.order.info)
 *
 * Não confirmados nesta etapa (páginas não carregaram neste ambiente):
 * Search Orders, Get Authorized Shops (necessário para o shop_cipher) e a
 * lista de status de pedido. Por isso nada de pedido do TikTok Shop é
 * importado ainda, e nenhum status é mapeado.
 */
export const TIKTOK_SHOP_AUTHORIZE_URL = "https://services.tiktokshop.com/open/authorize";
export const TIKTOK_SHOP_AUTH_HOST = "https://auth.tiktok-shops.com";
export const TIKTOK_SHOP_API_HOST = "https://open-api.tiktokglobalshop.com";

export function buildTikTokShopAuthorizeUrl(params: { serviceId: string; state: string }): string {
  const url = new URL(TIKTOK_SHOP_AUTHORIZE_URL);
  url.searchParams.set("service_id", params.serviceId);
  url.searchParams.set("state", params.state);
  return url.toString();
}

/**
 * Assinatura oficial: parâmetros de query (exceto sign e access_token) em
 * ordem alfabética como {chave}{valor}, prefixados pelo path; corpo JSON
 * anexado quando não é multipart; envolto pelo app_secret dos dois lados;
 * HMAC-SHA256 com o app_secret, em hexadecimal.
 */
export function signTikTokShopRequest(params: {
  path: string;
  query: Record<string, string>;
  body?: string | null;
  multipart?: boolean;
  appSecret: string;
}): string {
  const paramString = Object.keys(params.query)
    .filter((key) => key !== "sign" && key !== "access_token")
    .sort()
    .map((key) => `${key}${params.query[key]}`)
    .join("");
  let base = `${params.path}${paramString}`;
  if (!params.multipart && params.body) base += params.body;
  return createHmac("sha256", params.appSecret).update(`${params.appSecret}${base}${params.appSecret}`).digest("hex");
}
