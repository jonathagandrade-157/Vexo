import "server-only";

import { channelFetchJson } from "../http";
import { ChannelApiError, type ChannelApiErrorCode, type ChannelTokens } from "../types";
import { SHOPEE_API_HOSTS, SHOPEE_PATHS, signShopeePublic, signShopeeShop } from "./sign";

/**
 * Cliente da Shopee Open Platform v2 (somente leitura de loja, mais troca e
 * renovação de token). Contratos conferidos na referência oficial em
 * 22/12/2026 (open.shopee.com, módulos Public, Shop, Order, Product e Push):
 *
 * - `POST /api/v2/auth/token/get`: `code` de uso único (10 min); devolve
 *   `access_token` (4 h, `expire_in` em segundos), `refresh_token` (30 dias,
 *   uso único) e `shop_id_list`.
 * - `POST /api/v2/auth/access_token/get`: renova; o refresh_token antigo deixa
 *   de valer e um novo é devolvido.
 * - APIs de loja (`GET`): parâmetros comuns na query, assinatura
 *   `partner_id + path + timestamp + access_token + shop_id`.
 * - Erros vêm no campo `error` (às vezes com prefixo de módulo, como
 *   `common.error_auth`), com HTTP 200 ou 4xx/5xx.
 *
 * Nenhuma chamada daqui altera anúncio, preço, estoque ou pedido na Shopee.
 */
export type ShopeeEnvironment = keyof typeof SHOPEE_API_HOSTS;

export interface ShopeeAppConfig {
  partnerId: string;
  partnerKey: string;
  environment: ShopeeEnvironment;
}

export interface ShopeeShopAuth extends ShopeeAppConfig {
  accessToken: string;
  shopId: string;
}

export const SHOPEE_ORDER_PAGE_SIZE = 50;
export const SHOPEE_DETAIL_BATCH = 50;
export const SHOPEE_ITEM_PAGE_SIZE = 100;
/** Janela máxima documentada de get_order_list (15 dias); usamos 14 por margem. */
export const SHOPEE_MAX_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** Campos opcionais de get_order_detail usados no mapeamento (nenhum dado pessoal do comprador). */
export const SHOPEE_ORDER_DETAIL_FIELDS = "item_list,pay_time,package_list,cancel_by,cancel_reason,total_amount,pending_terms";

interface ShopeeEnvelope {
  error?: unknown;
  message?: unknown;
  response?: unknown;
}

/** Código de erro da Shopee sem o prefixo de módulo (`common.error_auth` → `error_auth`). */
export function shopeeErrorName(body: unknown): string | null {
  const error = body && typeof body === "object" ? (body as ShopeeEnvelope).error : undefined;
  if (typeof error !== "string" || error.trim() === "" || error.trim() === "-") return null;
  const parts = error.trim().split(".");
  return parts[parts.length - 1] ?? null;
}

export function classifyShopeeError(name: string | null, status: number): ChannelApiErrorCode {
  switch (name) {
    case "invalid_code":
    case "invalid_shop_id":
    case "invalid_main_acount_id":
    case "refresh_token_expired":
    case "error_merchant_refresh_token":
    case "invalid_refresh_token":
    case "merchant_access_expired":
    case "shop_no_linked":
    case "partner_shop_no_link":
    case "shop_banned":
      return "INVALID_GRANT";
    // Token de acesso recusado: a próxima execução renova; só a renovação
    // recusada marca a conexão para reconectar.
    case "invalid_acceess_token":
    case "invalid_access_token":
    case "error_auth":
      return "UNAUTHORIZED";
    case "error_sign":
    case "invalid_partner_id":
    case "error_partner_key_expired":
      return "INVALID_CLIENT";
    case "error_api_call_restricted":
    case "api_suspended":
    case "error_api_permission":
    case "source_ip_undeclared":
      return "APP_BLOCKED";
    case "error_rate_limit":
    case "error_limit":
      return "RATE_LIMITED";
    case "error_server":
    case "error_network":
    case "error_busy":
      return "SERVER_ERROR";
    case "error_not_found":
      return "NOT_FOUND";
    case "error_permission":
      return "FORBIDDEN";
    case "error_param":
    case "order_list_invalid_time":
      return "BAD_REQUEST";
    default:
      if (status === 429) return "RATE_LIMITED";
      if (status >= 500) return "SERVER_ERROR";
      return "UNKNOWN";
  }
}

function fail(operation: string, status: number, name: string | null): never {
  throw new ChannelApiError({
    channel: "shopee",
    status,
    code: classifyShopeeError(name, status),
    message: `shopee: ${operation} failed (${name ?? status})`,
  });
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** Chamada de loja assinada (GET). Erro no envelope vira ChannelApiError classificado. */
async function shopGet<T>(
  auth: ShopeeShopAuth,
  path: string,
  operation: string,
  params: Record<string, string | string[]>,
  envelope = false,
): Promise<T> {
  const timestamp = nowSeconds();
  const url = new URL(`${SHOPEE_API_HOSTS[auth.environment]}${path}`);
  url.searchParams.set("partner_id", auth.partnerId);
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("access_token", auth.accessToken);
  url.searchParams.set("shop_id", auth.shopId);
  url.searchParams.set("sign", signShopeeShop({ ...auth, path, timestamp }));
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) for (const v of value) url.searchParams.append(key, v);
    else url.searchParams.set(key, value);
  }
  const { status, data } = await channelFetchJson<ShopeeEnvelope>({
    channel: "shopee",
    operation,
    url: url.toString(),
    classifyError: (httpStatus, body) => classifyShopeeError(shopeeErrorName(body), httpStatus),
  });
  const name = shopeeErrorName(data);
  if (name) fail(operation, status, name);
  return (envelope ? (data ?? {}) : (data?.response ?? {})) as T;
}

interface TokenResponse extends ShopeeEnvelope {
  access_token?: unknown;
  refresh_token?: unknown;
  expire_in?: unknown;
  shop_id_list?: unknown;
  shop_id?: unknown;
}

export interface ShopeeTokenResult extends ChannelTokens {
  shopIds: string[];
}

const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function mapTokens(data: TokenResponse, now = Date.now()): ShopeeTokenResult {
  if (typeof data.access_token !== "string" || data.access_token === "") {
    throw new ChannelApiError({ channel: "shopee", status: 200, code: "INVALID_RESPONSE", message: "shopee: token response without access_token" });
  }
  const refreshToken = typeof data.refresh_token === "string" && data.refresh_token !== "" ? data.refresh_token : null;
  const expiresIn = typeof data.expire_in === "number" && data.expire_in > 0 ? data.expire_in : null;
  const ids = Array.isArray(data.shop_id_list) ? data.shop_id_list : data.shop_id !== undefined && data.shop_id !== null ? [data.shop_id] : [];
  const shopIds = ids.map((v) => String(v)).filter((v) => /^\d{1,20}$/.test(v));
  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: expiresIn ? new Date(now + expiresIn * 1000) : null,
    refreshExpiresAt: refreshToken ? new Date(now + REFRESH_TOKEN_TTL_MS) : null,
    shopIds,
  };
}

async function postPublic(config: ShopeeAppConfig, path: string, operation: string, body: Record<string, unknown>): Promise<ShopeeTokenResult> {
  const timestamp = nowSeconds();
  const url = new URL(`${SHOPEE_API_HOSTS[config.environment]}${path}`);
  url.searchParams.set("partner_id", config.partnerId);
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("sign", signShopeePublic({ ...config, path, timestamp }));
  const { status, data } = await channelFetchJson<TokenResponse>({
    channel: "shopee",
    operation,
    url: url.toString(),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, partner_id: Number(config.partnerId) }),
    classifyError: (httpStatus, payload) => classifyShopeeError(shopeeErrorName(payload), httpStatus),
    // code e refresh_token são de uso único: nunca repetir automaticamente.
    maxAttempts: 1,
  });
  const name = shopeeErrorName(data);
  if (name) fail(operation, status, name);
  return mapTokens(data ?? {});
}

export function exchangeShopeeCode(config: ShopeeAppConfig, params: { code: string; shopId: string | null; mainAccountId: string | null }) {
  const body: Record<string, unknown> = { code: params.code };
  if (params.shopId) body.shop_id = Number(params.shopId);
  else if (params.mainAccountId) body.main_account_id = Number(params.mainAccountId);
  return postPublic(config, SHOPEE_PATHS.tokenGet, "token_get", body);
}

export function refreshShopeeToken(config: ShopeeAppConfig, params: { refreshToken: string; shopId: string }) {
  return postPublic(config, SHOPEE_PATHS.accessTokenRefresh, "token_refresh", { refresh_token: params.refreshToken, shop_id: Number(params.shopId) });
}

export async function getShopeeShopInfo(auth: ShopeeShopAuth): Promise<{ shopName: string | null; region: string | null; status: string | null }> {
  const data = await shopGet<Record<string, unknown>>(auth, SHOPEE_PATHS.shopInfo, "shop_info", {}, true);
  // get_shop_info devolve os campos na raiz do envelope.
  const pick = (k: string) => (typeof data[k] === "string" ? (data[k] as string) : null);
  return { shopName: pick("shop_name"), region: pick("region"), status: pick("status") };
}

export async function listShopeeOrders(
  auth: ShopeeShopAuth,
  params: { updatedFrom: Date; updatedTo: Date; cursor: string | null },
): Promise<{ orderSns: string[]; nextCursor: string | null }> {
  const data = await shopGet<{ more?: unknown; order_list?: Array<{ order_sn?: unknown }>; next_cursor?: unknown }>(auth, SHOPEE_PATHS.orderList, "order_list", {
    time_range_field: "update_time",
    time_from: String(Math.floor(params.updatedFrom.getTime() / 1000)),
    time_to: String(Math.floor(params.updatedTo.getTime() / 1000)),
    page_size: String(SHOPEE_ORDER_PAGE_SIZE),
    cursor: params.cursor ?? "",
    request_order_status_pending: "true",
  });
  const orderSns = (data.order_list ?? []).map((o) => (typeof o.order_sn === "string" ? o.order_sn : "")).filter(Boolean);
  const next = typeof data.next_cursor === "string" && data.next_cursor !== "" ? data.next_cursor : null;
  return { orderSns, nextCursor: data.more === true && next ? next : null };
}

export async function getShopeeOrderDetails(auth: ShopeeShopAuth, orderSns: string[]): Promise<unknown[]> {
  if (orderSns.length === 0) return [];
  if (orderSns.length > SHOPEE_DETAIL_BATCH) throw new Error("shopee_detail_batch_too_large");
  const data = await shopGet<{ order_list?: unknown[] }>(auth, SHOPEE_PATHS.orderDetail, "order_detail", {
    order_sn_list: orderSns.join(","),
    response_optional_fields: SHOPEE_ORDER_DETAIL_FIELDS,
    request_order_status_pending: "true",
  });
  return Array.isArray(data.order_list) ? data.order_list : [];
}

export const SHOPEE_CATALOG_STATUSES = ["NORMAL", "UNLIST", "BANNED", "REVIEWING"] as const;

export async function listShopeeItems(
  auth: ShopeeShopAuth,
  params: { offset: number; updatedFrom?: Date; updatedTo?: Date },
): Promise<{ items: Array<{ itemId: string; status: string; updateTime: number | null }>; nextOffset: number | null }> {
  const query: Record<string, string | string[]> = {
    offset: String(params.offset),
    page_size: String(SHOPEE_ITEM_PAGE_SIZE),
    item_status: [...SHOPEE_CATALOG_STATUSES],
  };
  if (params.updatedFrom) query.update_time_from = String(Math.floor(params.updatedFrom.getTime() / 1000));
  if (params.updatedTo) query.update_time_to = String(Math.floor(params.updatedTo.getTime() / 1000));
  const data = await shopGet<{ item?: Array<{ item_id?: unknown; item_status?: unknown; update_time?: unknown }>; has_next_page?: unknown; next_offset?: unknown }>(
    auth,
    SHOPEE_PATHS.itemList,
    "item_list",
    query,
  );
  const items = (data.item ?? [])
    .map((i) => ({
      itemId: typeof i.item_id === "number" || typeof i.item_id === "string" ? String(i.item_id) : "",
      status: typeof i.item_status === "string" ? i.item_status : "",
      updateTime: typeof i.update_time === "number" ? i.update_time : null,
    }))
    .filter((i) => /^\d{1,20}$/.test(i.itemId));
  const nextOffset = data.has_next_page === true && typeof data.next_offset === "number" ? data.next_offset : null;
  return { items, nextOffset };
}

export async function getShopeeItemBaseInfo(auth: ShopeeShopAuth, itemIds: string[]): Promise<unknown[]> {
  if (itemIds.length === 0) return [];
  const data = await shopGet<{ item_list?: unknown[] }>(auth, SHOPEE_PATHS.itemBaseInfo, "item_base_info", { item_id_list: itemIds.join(",") });
  return Array.isArray(data.item_list) ? data.item_list : [];
}

export async function getShopeeModelList(auth: ShopeeShopAuth, itemId: string): Promise<unknown> {
  return shopGet<unknown>(auth, SHOPEE_PATHS.modelList, "model_list", { item_id: itemId });
}

/**
 * Mensagens de push perdidas nos últimos 3 dias (nível do aplicativo, todas
 * as lojas). Chamada pública: assinatura `partner_id + path + timestamp`.
 */
export async function getShopeeLostPushMessages(
  config: ShopeeAppConfig,
): Promise<{ messages: Array<{ shopId: string | null; code: number; data: string }>; hasNextPage: boolean; lastMessageId: number | null }> {
  const path = SHOPEE_PATHS.lostPush;
  const timestamp = nowSeconds();
  const url = new URL(`${SHOPEE_API_HOSTS[config.environment]}${path}`);
  url.searchParams.set("partner_id", config.partnerId);
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("sign", signShopeePublic({ ...config, path, timestamp }));
  const { status, data } = await channelFetchJson<ShopeeEnvelope>({
    channel: "shopee",
    operation: "lost_push",
    url: url.toString(),
    classifyError: (httpStatus, body) => classifyShopeeError(shopeeErrorName(body), httpStatus),
  });
  const name = shopeeErrorName(data);
  if (name) fail("lost_push", status, name);
  const response = (data?.response ?? {}) as { push_message_list?: Array<Record<string, unknown>>; has_next_page?: unknown; last_message_id?: unknown };
  const messages = (response.push_message_list ?? [])
    .map((m) => ({
      shopId: typeof m.shop_id === "number" || typeof m.shop_id === "string" ? String(m.shop_id) : null,
      code: typeof m.code === "number" ? m.code : -1,
      data: typeof m.data === "string" ? m.data : "",
    }))
    .filter((m) => m.code >= 0 && m.data !== "");
  return {
    messages,
    hasNextPage: response.has_next_page === true,
    lastMessageId: typeof response.last_message_id === "number" ? response.last_message_id : null,
  };
}

export async function confirmShopeeLostPushMessages(config: ShopeeAppConfig, lastMessageId: number): Promise<void> {
  const path = SHOPEE_PATHS.confirmLostPush;
  const timestamp = nowSeconds();
  const url = new URL(`${SHOPEE_API_HOSTS[config.environment]}${path}`);
  url.searchParams.set("partner_id", config.partnerId);
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("sign", signShopeePublic({ ...config, path, timestamp }));
  const { status, data } = await channelFetchJson<ShopeeEnvelope>({
    channel: "shopee",
    operation: "confirm_lost_push",
    url: url.toString(),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ last_message_id: lastMessageId }),
    classifyError: (httpStatus, body) => classifyShopeeError(shopeeErrorName(body), httpStatus),
  });
  const name = shopeeErrorName(data);
  if (name) fail("confirm_lost_push", status, name);
}

// ------------------------------------------------------- estoque (escrita)

/**
 * v2.product.update_stock (lido em 22/12/2026): um item por chamada, até 50
 * modelos; `model_id` 0 para item sem variação; atualiza só `seller_stock`.
 * Falhas por modelo vêm em `failure_list` mesmo com a chamada aceita.
 * Usado apenas pela distribuição de estoque (desligada por padrão).
 */
export async function updateShopeeStock(
  auth: ShopeeShopAuth,
  params: { itemId: string; modelId: string | null; stock: number },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const path = "/api/v2/product/update_stock";
  const timestamp = nowSeconds();
  const url = new URL(`${SHOPEE_API_HOSTS[auth.environment]}${path}`);
  url.searchParams.set("partner_id", auth.partnerId);
  url.searchParams.set("timestamp", String(timestamp));
  url.searchParams.set("access_token", auth.accessToken);
  url.searchParams.set("shop_id", auth.shopId);
  url.searchParams.set("sign", signShopeeShop({ ...auth, path, timestamp }));
  const itemId = Number(params.itemId);
  const modelId = params.modelId ? Number(params.modelId) : 0;
  if (!Number.isSafeInteger(itemId) || !Number.isSafeInteger(modelId)) return { ok: false, reason: "invalid_id" };
  const body = JSON.stringify({
    item_id: itemId,
    stock_list: [{ model_id: modelId, seller_stock: [{ stock: params.stock }] }],
  });
  const { status, data } = await channelFetchJson<ShopeeEnvelope & { response?: { failure_list?: unknown } }>({
    channel: "shopee",
    operation: "update stock",
    url: url.toString(),
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    classifyError: (httpStatus, payload) => classifyShopeeError(shopeeErrorName(payload), httpStatus),
  });
  const name = shopeeErrorName(data);
  if (name) fail("update stock", status, name);
  const failures = Array.isArray(data?.response?.failure_list) ? data.response.failure_list : [];
  if (failures.length > 0) return { ok: false, reason: "model_rejected" };
  return { ok: true };
}
