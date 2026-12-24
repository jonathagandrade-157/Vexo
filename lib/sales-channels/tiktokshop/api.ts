import "server-only";

import { channelFetchJson } from "../http";
import { ChannelApiError, type ChannelApiErrorCode, type ChannelTokens } from "../types";
import { signTikTokShopRequest, TIKTOK_SHOP_API_HOST, TIKTOK_SHOP_AUTH_HOST } from "./sign";

/**
 * Cliente do TikTok Shop Partner API (somente leitura de loja, mais troca e
 * renovação de token). Contratos conferidos em 22/12/2026:
 *
 * - Token: `GET auth.tiktok-shops.com/api/v2/token/get?app_key&app_secret&
 *   auth_code&grant_type=authorized_code` (código de uso único, 30 min) e
 *   `/api/v2/token/refresh?…&grant_type=refresh_token`. Resposta `code`=0 e
 *   `data` com access_token (7 dias), `access_token_expire_in` e
 *   `refresh_token_expire_in` (instantes Unix), `seller_name`,
 *   `seller_base_region`, `user_type` e `granted_scopes`. O `app_secret` vai
 *   na URL: a URL nunca é registrada (http.ts não registra URLs).
 * - Demais chamadas: query `app_key`, `timestamp` (segundos), `sign` e, quando
 *   a API pede, `shop_cipher`; token no cabeçalho `x-tts-access-token`;
 *   envelope `{ code, message, request_id, data }`.
 *
 * A documentação lida não publica a lista de códigos de erro de token; por
 * isso nenhum código é tratado como autorização revogada (a desautorização
 * chega pelo webhook tipo 6 e o vencimento pelo `refresh_token_expire_in`).
 * Nenhuma chamada daqui altera produto, preço, estoque ou pedido.
 */
export interface TikTokShopAppConfig {
  appKey: string;
  appSecret: string;
}

export interface TikTokShopAuth extends TikTokShopAppConfig {
  accessToken: string;
  shopCipher: string;
}

export const TIKTOK_SHOP_ORDER_PAGE_SIZE = 50;
export const TIKTOK_SHOP_DETAIL_BATCH = 50;
export const TIKTOK_SHOP_PRODUCT_PAGE_SIZE = 50;
/** A busca por update_time não tem limite documentado de janela; fatias de 7 dias mantêm cada paginação curta. */
export const TIKTOK_SHOP_MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

interface Envelope<T> {
  code?: unknown;
  message?: unknown;
  data?: T;
}

function envelopeCode(body: unknown): number | null {
  const code = body && typeof body === "object" ? (body as Envelope<unknown>).code : undefined;
  return typeof code === "number" ? code : null;
}

export function classifyTikTokShopError(status: number): ChannelApiErrorCode {
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500) return "SERVER_ERROR";
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 400) return "BAD_REQUEST";
  return "UNKNOWN";
}

function fail(operation: string, status: number, code: number | null): never {
  throw new ChannelApiError({
    channel: "tiktokshop",
    status,
    code: classifyTikTokShopError(status),
    message: `tiktokshop: ${operation} failed (${code ?? status})`,
  });
}

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Chamada assinada à Open API. `code` diferente de 0 vira ChannelApiError. */
async function call<T>(
  auth: TikTokShopAppConfig & { accessToken: string; shopCipher?: string | null },
  params: { method: "GET" | "POST"; path: string; operation: string; query?: Record<string, string>; body?: Record<string, unknown> },
): Promise<T> {
  const query: Record<string, string> = { app_key: auth.appKey, timestamp: String(nowSeconds()), ...(params.query ?? {}) };
  if (auth.shopCipher) query.shop_cipher = auth.shopCipher;
  const body = params.body ? JSON.stringify(params.body) : null;
  query.sign = signTikTokShopRequest({ path: params.path, query, body, appSecret: auth.appSecret });
  const url = new URL(`${TIKTOK_SHOP_API_HOST}${params.path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const { status, data } = await channelFetchJson<Envelope<T>>({
    channel: "tiktokshop",
    operation: params.operation,
    url: url.toString(),
    method: params.method,
    headers: { "content-type": "application/json", "x-tts-access-token": auth.accessToken },
    body: body ?? undefined,
    classifyError: (httpStatus) => classifyTikTokShopError(httpStatus),
  });
  const code = envelopeCode(data);
  if (code !== 0) fail(params.operation, status, code);
  return (data?.data ?? {}) as T;
}

// ------------------------------------------------------------------- token

interface TokenData {
  access_token?: unknown;
  access_token_expire_in?: unknown;
  refresh_token?: unknown;
  refresh_token_expire_in?: unknown;
  seller_name?: unknown;
  seller_base_region?: unknown;
  user_type?: unknown;
  granted_scopes?: unknown;
}

export interface TikTokShopTokenResult extends ChannelTokens {
  sellerName: string | null;
  sellerBaseRegion: string | null;
  userType: number | null;
  grantedScopes: string[];
}

function epochDate(value: unknown): Date | null {
  return typeof value === "number" && value > 0 ? new Date(value * 1000) : null;
}

export function mapTikTokShopTokens(data: TokenData): TikTokShopTokenResult {
  if (typeof data.access_token !== "string" || data.access_token === "") {
    throw new ChannelApiError({ channel: "tiktokshop", status: 200, code: "INVALID_RESPONSE", message: "tiktokshop: token response without access_token" });
  }
  const refreshToken = typeof data.refresh_token === "string" && data.refresh_token !== "" ? data.refresh_token : null;
  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: epochDate(data.access_token_expire_in),
    refreshExpiresAt: refreshToken ? epochDate(data.refresh_token_expire_in) : null,
    sellerName: typeof data.seller_name === "string" && data.seller_name.trim() ? data.seller_name.trim().slice(0, 200) : null,
    sellerBaseRegion: typeof data.seller_base_region === "string" ? data.seller_base_region : null,
    userType: typeof data.user_type === "number" ? data.user_type : null,
    grantedScopes: Array.isArray(data.granted_scopes) ? data.granted_scopes.filter((s): s is string => typeof s === "string") : [],
  };
}

async function tokenCall(path: string, operation: string, params: Record<string, string>): Promise<TikTokShopTokenResult> {
  const url = new URL(`${TIKTOK_SHOP_AUTH_HOST}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const { status, data } = await channelFetchJson<Envelope<TokenData>>({
    channel: "tiktokshop",
    operation,
    url: url.toString(),
    classifyError: (httpStatus) => classifyTikTokShopError(httpStatus),
    // Código e refresh_token: nunca repetir automaticamente.
    maxAttempts: 1,
  });
  const code = envelopeCode(data);
  if (code !== 0) fail(operation, status, code);
  return mapTikTokShopTokens(data?.data ?? {});
}

export function exchangeTikTokShopCode(config: TikTokShopAppConfig, authCode: string) {
  return tokenCall("/api/v2/token/get", "token_get", {
    app_key: config.appKey,
    app_secret: config.appSecret,
    auth_code: authCode,
    grant_type: "authorized_code",
  });
}

export function refreshTikTokShopToken(config: TikTokShopAppConfig, refreshToken: string) {
  return tokenCall("/api/v2/token/refresh", "token_refresh", {
    app_key: config.appKey,
    app_secret: config.appSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
}

// ------------------------------------------------------------------- lojas

export interface TikTokShopAuthorizedShop {
  id: string;
  name: string | null;
  region: string | null;
  sellerType: string | null;
  cipher: string;
}

/** GET /authorization/202309/shops (sem shop_cipher). */
export async function getTikTokShopAuthorizedShops(config: TikTokShopAppConfig, accessToken: string): Promise<TikTokShopAuthorizedShop[]> {
  const data = await call<{ shops?: unknown }>(
    { ...config, accessToken },
    { method: "GET", path: "/authorization/202309/shops", operation: "authorized_shops" },
  );
  const shops = Array.isArray(data.shops) ? data.shops : [];
  const out: TikTokShopAuthorizedShop[] = [];
  for (const raw of shops) {
    if (!raw || typeof raw !== "object") continue;
    const s = raw as Record<string, unknown>;
    const shopId = typeof s.id === "string" ? s.id : typeof s.id === "number" ? String(s.id) : null;
    const cipher = typeof s.cipher === "string" && s.cipher.length > 0 && s.cipher.length <= 256 ? s.cipher : null;
    if (!shopId || !/^\d{1,24}$/.test(shopId) || !cipher) continue;
    out.push({
      id: shopId,
      name: typeof s.name === "string" ? s.name.slice(0, 200) : null,
      region: typeof s.region === "string" ? s.region : null,
      sellerType: typeof s.seller_type === "string" ? s.seller_type : null,
      cipher,
    });
  }
  return out;
}

// ----------------------------------------------------------------- pedidos

/** POST /order/202309/orders/search por update_time (a busca já traz o pedido completo). */
export async function searchTikTokShopOrders(
  auth: TikTokShopAuth,
  params: { updatedFrom: Date; updatedTo: Date; pageToken: string | null },
): Promise<{ orders: unknown[]; nextPageToken: string | null }> {
  const query: Record<string, string> = { page_size: String(TIKTOK_SHOP_ORDER_PAGE_SIZE), sort_field: "update_time", sort_order: "ASC" };
  if (params.pageToken) query.page_token = params.pageToken;
  const data = await call<{ orders?: unknown; next_page_token?: unknown }>(auth, {
    method: "POST",
    path: "/order/202309/orders/search",
    operation: "orders_search",
    query,
    body: {
      update_time_ge: Math.floor(params.updatedFrom.getTime() / 1000),
      update_time_lt: Math.floor(params.updatedTo.getTime() / 1000),
    },
  });
  const orders = Array.isArray(data.orders) ? data.orders : [];
  const next = typeof data.next_page_token === "string" && data.next_page_token !== "" ? data.next_page_token : null;
  return { orders, nextPageToken: orders.length > 0 ? next : null };
}

/** GET /order/202507/orders?ids=… (1 a 50 ids). */
export async function getTikTokShopOrders(auth: TikTokShopAuth, orderIds: string[]): Promise<unknown[]> {
  if (orderIds.length === 0) return [];
  if (orderIds.length > TIKTOK_SHOP_DETAIL_BATCH) throw new Error("at most 50 order ids per call");
  const data = await call<{ orders?: unknown }>(auth, {
    method: "GET",
    path: "/order/202507/orders",
    operation: "orders_detail",
    query: { ids: orderIds.join(",") },
  });
  return Array.isArray(data.orders) ? data.orders : [];
}

// ---------------------------------------------------------------- catálogo

/** POST /product/202502/products/search (todos os status, por página). */
export async function searchTikTokShopProducts(
  auth: TikTokShopAuth,
  pageToken: string | null,
): Promise<{ products: unknown[]; nextPageToken: string | null }> {
  const query: Record<string, string> = { page_size: String(TIKTOK_SHOP_PRODUCT_PAGE_SIZE) };
  if (pageToken) query.page_token = pageToken;
  const data = await call<{ products?: unknown; next_page_token?: unknown }>(auth, {
    method: "POST",
    path: "/product/202502/products/search",
    operation: "products_search",
    query,
    body: { status: "ALL" },
  });
  const products = Array.isArray(data.products) ? data.products : [];
  const next = typeof data.next_page_token === "string" && data.next_page_token !== "" ? data.next_page_token : null;
  return { products, nextPageToken: products.length > 0 ? next : null };
}

/** GET /product/202309/products/{id}: nomes das variações (sales_attributes). */
export async function getTikTokShopProduct(auth: TikTokShopAuth, productId: string): Promise<unknown | null> {
  if (!/^\d{1,24}$/.test(productId)) return null;
  try {
    return await call<unknown>(auth, { method: "GET", path: `/product/202309/products/${productId}`, operation: "product_detail" });
  } catch (err) {
    if (err instanceof ChannelApiError && err.code === "NOT_FOUND") return null;
    throw err;
  }
}

// ------------------------------------------------------- estoque (escrita)

/** Limites de Update Inventory (lido em 22/12/2026): quantidade de 1 a 99.999. */
export const TIKTOK_SHOP_MIN_QUANTITY = 1;
export const TIKTOK_SHOP_MAX_QUANTITY = 99_999;

/**
 * POST /product/202309/products/{id}/inventory/update. Sem `warehouse_id`
 * (opcional quando o SKU tem um único armazém); modo padrão, que mantém os
 * armazéns já associados. Erros por SKU vêm em `data.errors` mesmo com
 * code 0. Usado apenas pela distribuição de estoque (desligada por padrão).
 */
export async function updateTikTokShopInventory(
  auth: TikTokShopAuth,
  params: { productId: string; skuId: string; quantity: number },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const data = await call<{ errors?: unknown }>(auth, {
    method: "POST",
    path: `/product/202309/products/${encodeURIComponent(params.productId)}/inventory/update`,
    operation: "update inventory",
    body: { skus: [{ id: params.skuId, inventory: [{ quantity: params.quantity }] }] },
  });
  const errors = Array.isArray(data.errors) ? data.errors : [];
  if (errors.length === 0) return { ok: true };
  const first = errors[0] as { detail?: { extra_errors?: Array<{ code?: unknown }> } };
  const extra = first?.detail?.extra_errors?.[0]?.code;
  // 12019022: SKU precisa de armazém válido (vários armazéns: exige escolher).
  return { ok: false, reason: extra === 12019022 || extra === 12052097 ? "warehouse_required" : "sku_rejected" };
}
