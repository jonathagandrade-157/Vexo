import "server-only";

import { z } from "zod";

import { channelFetchJson } from "../http";
import { ChannelApiError } from "../types";
import { MERCADO_LIVRE_API_BASE } from "./oauth";

/**
 * Leitura de usuário e pedidos do Mercado Livre. Somente GET.
 * Fontes oficiais (lidas em 22/12/2026):
 * - https://developers.mercadolivre.com.br/pt_br/gerenciamento-de-vendas
 *   GET /orders/{id}; GET /orders/search?seller=…&order.date_last_updated.from=…
 *   &order.date_last_updated.to=…&sort=date_asc|date_desc, paginação
 *   offset/limit, resposta { results, paging: { total, offset, limit } }.
 *   Pedidos guardados por até 12 meses; a busca do vendedor filtra
 *   pedidos cancelados; filtros de data usam só até a hora.
 * - https://developers.mercadolivre.com.br/pt_br/usuarios-e-aplicativos
 *   GET /users/{id} com id, nickname, site_id.
 * - https://developers.mercadolivre.com.br/pt_br/rate-limit-erro-429
 *   backoff exponencial com jitter em 429.
 */
export const MERCADO_LIVRE_PAGE_SIZE = 50;

function authHeaders(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` };
}

const userSchema = z.object({
  id: z.union([z.number(), z.string()]).transform(String),
  nickname: z.string().nullish(),
  site_id: z.string().nullish(),
});

export async function getMercadoLivreUser(accessToken: string, userId: string): Promise<{ id: string; nickname: string | null; siteId: string | null }> {
  const { data } = await channelFetchJson({
    channel: "mercadolivre",
    operation: "get user",
    url: `${MERCADO_LIVRE_API_BASE}/users/${encodeURIComponent(userId)}`,
    headers: authHeaders(accessToken),
  });
  const parsed = userSchema.safeParse(data);
  if (!parsed.success) {
    throw new ChannelApiError({ channel: "mercadolivre", status: 200, code: "INVALID_RESPONSE", message: "mercadolivre: unexpected user payload" });
  }
  return { id: parsed.data.id, nickname: parsed.data.nickname ?? null, siteId: parsed.data.site_id ?? null };
}

/** Formato de data do exemplo oficial: 2015-07-01T00:00:00.000-00:00 (UTC). */
export function formatMercadoLivreDate(date: Date): string {
  return date.toISOString().replace("Z", "-00:00");
}

const searchSchema = z.object({
  results: z.array(z.unknown()).default([]),
  paging: z.object({ total: z.number().int().nonnegative(), offset: z.number().int().nonnegative(), limit: z.number().int().positive() }),
});

export async function searchMercadoLivreOrders(params: {
  accessToken: string;
  sellerId: string;
  updatedFrom: Date;
  updatedTo: Date;
  offset: number;
  limit?: number;
}): Promise<{ results: unknown[]; total: number; offset: number; limit: number }> {
  const url = new URL(`${MERCADO_LIVRE_API_BASE}/orders/search`);
  url.searchParams.set("seller", params.sellerId);
  url.searchParams.set("order.date_last_updated.from", formatMercadoLivreDate(params.updatedFrom));
  url.searchParams.set("order.date_last_updated.to", formatMercadoLivreDate(params.updatedTo));
  url.searchParams.set("sort", "date_asc");
  url.searchParams.set("offset", String(params.offset));
  url.searchParams.set("limit", String(params.limit ?? MERCADO_LIVRE_PAGE_SIZE));

  const { data } = await channelFetchJson({
    channel: "mercadolivre",
    operation: "search orders",
    url: url.toString(),
    headers: authHeaders(params.accessToken),
  });
  const parsed = searchSchema.safeParse(data);
  if (!parsed.success) {
    throw new ChannelApiError({ channel: "mercadolivre", status: 200, code: "INVALID_RESPONSE", message: "mercadolivre: unexpected orders search payload" });
  }
  return { results: parsed.data.results, ...parsed.data.paging };
}

/** GET /orders/{id}. Devolve null quando o pedido não existe mais ou não pertence ao vendedor. */
export async function getMercadoLivreOrder(accessToken: string, orderId: string): Promise<unknown | null> {
  try {
    const { data } = await channelFetchJson({
      channel: "mercadolivre",
      operation: "get order",
      url: `${MERCADO_LIVRE_API_BASE}/orders/${encodeURIComponent(orderId)}`,
      headers: authHeaders(accessToken),
    });
    return data;
  } catch (err) {
    if (err instanceof ChannelApiError && err.code === "NOT_FOUND") return null;
    throw err;
  }
}

/**
 * GET /shipments/{id}: só para pedidos cancelados, para saber se a
 * mercadoria saiu. Devolve null quando o envio não existe ou não pode ser
 * lido pela conta (o pedido fica em revisão, sem estorno automático).
 */
export async function getMercadoLivreShipment(accessToken: string, shipmentId: string): Promise<unknown | null> {
  try {
    const { data } = await channelFetchJson({
      channel: "mercadolivre",
      operation: "get shipment",
      url: `${MERCADO_LIVRE_API_BASE}/shipments/${encodeURIComponent(shipmentId)}`,
      headers: authHeaders(accessToken),
    });
    return data;
  } catch (err) {
    if (err instanceof ChannelApiError && (err.code === "NOT_FOUND" || err.code === "FORBIDDEN")) return null;
    throw err;
  }
}

const missedFeedsSchema = z.object({ messages: z.array(z.unknown()).default([]) }).passthrough();

/**
 * GET /missed_feeds?app_id=… — notificações que não receberam HTTP 200
 * depois da oitava tentativa (1 hora). Guardadas por até 2 dias.
 * Fonte: https://developers.mercadolivre.com.br/pt_br/produto-receba-notificacoes
 * (atualizada em 03/11/2026). A página documenta só `app_id`; nada de
 * paginação ou confirmação de leitura é presumido aqui.
 */
export async function getMercadoLivreMissedFeeds(accessToken: string, appId: string): Promise<unknown[]> {
  const { data } = await channelFetchJson({
    channel: "mercadolivre",
    operation: "missed feeds",
    url: `${MERCADO_LIVRE_API_BASE}/missed_feeds?app_id=${encodeURIComponent(appId)}`,
    headers: authHeaders(accessToken),
  });
  const parsed = missedFeedsSchema.safeParse(data);
  return parsed.success ? parsed.data.messages : [];
}

// ------------------------------------------------------- estoque (escrita)

const itemStockSchema = z.object({
  id: z.string(),
  status: z.string().nullish(),
  shipping: z.object({ logistic_type: z.string().nullish() }).nullish(),
  variations: z.array(z.object({ id: z.union([z.number(), z.string()]).transform(String) })).nullish(),
});

/**
 * Atualiza `available_quantity` (Itens e Variações, lido em 22/12/2026).
 * Sem multi-origem, o Mercado Livre replica o estoque para os anúncios do
 * mesmo user_product. Regras de segurança:
 * - Full (`logistic_type` fulfillment): estoque gerido pelo Mercado Livre,
 *   não editável — bloqueado, nada é enviado;
 * - variação: o PUT em /items com `variations` APAGA as variações omitidas,
 *   então todas as variações existentes são reenviadas só com o `id`, e a
 *   alterada leva `available_quantity`;
 * - multi-origem (estoque por depósito) recusa o PUT: fica bloqueado.
 * Usado apenas pela distribuição de estoque (desligada por padrão).
 */
export async function updateMercadoLivreStock(
  accessToken: string,
  params: { itemId: string; variationId: string | null; quantity: number },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { data } = await channelFetchJson({
    channel: "mercadolivre",
    operation: "get item",
    url: `${MERCADO_LIVRE_API_BASE}/items/${encodeURIComponent(params.itemId)}?attributes=id,status,shipping,variations`,
    headers: authHeaders(accessToken),
  });
  const item = itemStockSchema.safeParse(data);
  if (!item.success) {
    throw new ChannelApiError({ channel: "mercadolivre", status: 200, code: "INVALID_RESPONSE", message: "mercadolivre: unexpected item payload" });
  }
  if (item.data.shipping?.logistic_type === "fulfillment") return { ok: false, reason: "fulfillment_managed" };
  const variations = item.data.variations ?? [];
  if (variations.some((v) => !Number.isSafeInteger(Number(v.id)))) return { ok: false, reason: "invalid_id" };

  let body: Record<string, unknown>;
  if (params.variationId) {
    if (!variations.some((v) => v.id === params.variationId)) return { ok: false, reason: "variation_not_found" };
    body = {
      variations: variations.map((v) => (v.id === params.variationId ? { id: Number(v.id), available_quantity: params.quantity } : { id: Number(v.id) })),
    };
  } else {
    if (variations.length > 0) return { ok: false, reason: "variation_required" };
    body = { available_quantity: params.quantity };
  }

  try {
    await channelFetchJson({
      channel: "mercadolivre",
      operation: "update item stock",
      url: `${MERCADO_LIVRE_API_BASE}/items/${encodeURIComponent(params.itemId)}`,
      method: "PUT",
      headers: { ...authHeaders(accessToken), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    if (err instanceof ChannelApiError && err.code === "BAD_REQUEST") return { ok: false, reason: "item_rejected" };
    throw err;
  }
  return { ok: true };
}
