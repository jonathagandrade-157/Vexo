import { z } from "zod";

import type { ChannelShipmentInfo, NormalizedChannelOrder, NormalizedChannelOrderItem, VexoOrderStatus } from "../types";

/**
 * Conversão dos recursos do TikTok Shop para o formato unificado. Fontes
 * oficiais (Partner Center, lidas em 22/12/2026):
 * - Get Order List 202309 (POST /order/202309/orders/search) e Get Order
 *   Detail 202507 (GET /order/202507/orders): `status`, `line_items`
 *   (uma linha por unidade), `payment`, `create_time`, `update_time`,
 *   `paid_time`, `collection_time`, `is_buyer_request_cancel`,
 *   `is_replacement_order`;
 * - Search Products 202502 e Get Product 202309 (`skus`, `sales_attributes`);
 * - Webhooks overview e tópicos 1, 6, 7, 11 e 12.
 *
 * Nenhum dado pessoal é lido: endereço, nome, CPF, e-mail e usuário do
 * comprador ficam fora dos esquemas e nunca chegam ao banco.
 */
export const TIKTOK_SHOP_STATUS_LABELS: Record<string, string> = {
  UNPAID: "Não pago",
  ON_HOLD: "Pago (em período de cancelamento)",
  AWAITING_SHIPMENT: "Aguardando envio",
  PARTIALLY_SHIPPING: "Envio parcial",
  AWAITING_COLLECTION: "Aguardando coleta",
  IN_TRANSIT: "Em trânsito",
  DELIVERED: "Entregue",
  COMPLETED: "Concluído",
  CANCELLED: "Cancelado",
};

/** Status que não mudam mais (fora da reconsulta de pedidos em aberto). */
export const TIKTOK_SHOP_FINAL_STATUSES = ["CANCELLED", "COMPLETED"] as const;

/** Marcador gravado em `external_status_detail` que manda o pedido pago para revisão. */
export const TIKTOK_SHOP_CANCEL_REQUESTED = "cancel_requested";

export function mapTikTokShopStatus(status: string): VexoOrderStatus | null {
  switch (status) {
    case "UNPAID":
      return "PENDING";
    case "ON_HOLD":
    case "AWAITING_SHIPMENT":
      return "PAID";
    case "PARTIALLY_SHIPPING":
    case "AWAITING_COLLECTION":
      return "PREPARING";
    case "IN_TRANSIT":
      return "SHIPPED";
    case "DELIVERED":
    case "COMPLETED":
      return "DELIVERED";
    case "CANCELLED":
      return "CANCELLED";
    default:
      return null;
  }
}

const ID = /^\d{1,24}$/;
const id = z.union([z.number(), z.string()]).transform((v) => String(v)).refine((v) => ID.test(v), "invalid id");
const optionalId = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => (v === null || v === undefined || String(v) === "" ? null : String(v)))
  .refine((v) => v === null || ID.test(v), "invalid id");
const text = z
  .string()
  .nullish()
  .transform((v) => {
    const t = (v ?? "").trim();
    return t === "" ? null : t;
  });
const epoch = z.number().int().nonnegative().nullish();
/** Valores monetários chegam como texto ("5000", "0.01"). */
const money = z
  .union([z.string(), z.number()])
  .nullish()
  .transform((v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  });

const lineItemSchema = z.object({
  id: optionalId,
  product_id: optionalId,
  sku_id: optionalId,
  product_name: text,
  sku_name: text,
  seller_sku: text,
  sale_price: money,
  currency: text,
  display_status: text,
  package_status: text,
  is_unboxing_item: z.boolean().nullish(),
  combined_listing_skus: z.array(z.unknown()).nullish(),
  sub_item_info: z.array(z.unknown()).nullish(),
});

export const tiktokShopOrderSchema = z.object({
  id,
  status: z.string().min(1),
  create_time: z.number().int().nonnegative(),
  update_time: epoch,
  paid_time: epoch,
  collection_time: epoch,
  cancel_time: epoch,
  request_cancel_time: epoch,
  is_buyer_request_cancel: z.boolean().nullish(),
  is_replacement_order: z.boolean().nullish(),
  payment: z.object({ currency: text, total_amount: money }).nullish(),
  line_items: z.array(lineItemSchema).nullish(),
});
export type TikTokShopOrder = z.infer<typeof tiktokShopOrderSchema>;

function toIso(seconds: number | null | undefined): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

/** Ordem de avanço do pacote; o mais avançado entre os itens representa o pedido. */
const PACKAGE_RANK: Record<string, number> = { CANCELLED: 0, TO_FULFILL: 1, PROCESSING: 2, FULFILLING: 3, COMPLETED: 4 };

/**
 * Situação de envio do pedido para a regra de estoque. `collection_time`
 * marca a passagem a IN_TRANSIT (coleta); pacote em FULFILLING ou COMPLETED
 * também é saída. Status de pacote fora do documentado é mantido como veio
 * (a regra o trata como "não sabemos": revisão no cancelamento).
 */
export function tiktokShopShipment(order: TikTokShopOrder): ChannelShipmentInfo {
  let status: string | null = null;
  let unknown: string | null = null;
  for (const line of order.line_items ?? []) {
    const s = line.package_status;
    if (!s) continue;
    if (!(s in PACKAGE_RANK)) {
      unknown = unknown ?? s;
      continue;
    }
    if (status === null || PACKAGE_RANK[s]! > PACKAGE_RANK[status]!) status = s;
  }
  const collected = toIso(order.collection_time);
  if (collected) return { status: status && PACKAGE_RANK[status]! >= 3 ? status : "FULFILLING", shippedAt: collected };
  if (status && PACKAGE_RANK[status]! >= 3) return { status, shippedAt: null };
  return { status: unknown ?? status, shippedAt: null };
}

/** Item que não corresponde a um SKU único do catálogo (kit virtual, caixa surpresa). */
function isCompositeLine(line: z.infer<typeof lineItemSchema>): boolean {
  return Boolean(line.is_unboxing_item) || (line.combined_listing_skus?.length ?? 0) > 0 || (line.sub_item_info?.length ?? 0) > 0;
}

/**
 * Pedido do TikTok Shop → formato unificado.
 * - Cada `line_item` é uma unidade: itens iguais (produto + SKU) somam.
 * - Kit virtual e caixa surpresa entram sem identificador de anúncio: a regra
 *   de estoque põe o pedido em revisão (`missing_listing_id`) e não baixa
 *   esse item; os demais itens seguem normalmente.
 * - `is_buyer_request_cancel` vira o marcador `cancel_requested`. Sem o
 *   campo (busca), `request_cancel_time` sem `cancel_time` indica o mesmo.
 */
export function mapTikTokShopOrder(raw: unknown): NormalizedChannelOrder {
  const order = tiktokShopOrderSchema.parse(raw);
  const currency = order.payment?.currency ?? null;

  const grouped = new Map<string, NormalizedChannelOrderItem>();
  for (const line of order.line_items ?? []) {
    const composite = isCompositeLine(line);
    const productId = composite ? null : line.product_id;
    const skuId = composite ? null : line.sku_id;
    const key = productId ? `${productId}#${skuId ?? ""}` : `composite#${line.id ?? grouped.size}`;
    const current = grouped.get(key);
    if (current) {
      current.quantity += 1;
      continue;
    }
    grouped.set(key, {
      externalItemId: productId,
      externalVariationId: productId ? skuId : null,
      sellerSku: line.seller_sku,
      title: line.product_name ?? "Item sem título",
      variationLabel: line.sku_name,
      quantity: 1,
      unitPrice: line.sale_price,
      currency: line.currency ?? currency,
    });
  }

  const cancelRequested =
    order.status !== "CANCELLED" &&
    (order.is_buyer_request_cancel === true ||
      (order.is_buyer_request_cancel === undefined || order.is_buyer_request_cancel === null
        ? Boolean(order.request_cancel_time) && !order.cancel_time
        : false));

  const total = order.payment?.total_amount ?? null;
  return {
    externalOrderId: order.id,
    externalPackId: null,
    externalStatus: order.status,
    externalStatusDetail: cancelRequested ? TIKTOK_SHOP_CANCEL_REQUESTED : null,
    vexoStatus: mapTikTokShopStatus(order.status),
    currency,
    totalAmount: total,
    paidAmount: order.paid_time ? total : null,
    orderedAt: toIso(order.create_time)!,
    externalUpdatedAt: toIso(order.update_time),
    closedAt: toIso(order.paid_time),
    shippingId: null,
    shipment: tiktokShopShipment(order),
    items: [...grouped.values()],
  };
}

// ---------------------------------------------------------------- catálogo

const skuSchema = z.object({
  id,
  seller_sku: text,
  inventory: z.array(z.object({ quantity: z.number().int().nullish() })).nullish(),
  status_info: z.object({ status: text }).nullish(),
  sales_attributes: z.array(z.object({ name: text, value_name: text })).nullish(),
});

const productSchema = z.object({
  id,
  title: text,
  status: text,
  update_time: epoch,
  skus: z.array(skuSchema).nullish(),
});

export interface TikTokShopListing {
  externalItemId: string;
  externalVariationId: string;
  title: string;
  itemSku: string | null;
  variationSku: string | null;
  variationLabel: string | null;
  itemStatus: string | null;
  variationStatus: string | null;
  /** Soma do estoque dos armazéns no TikTok (informativo; a VEXO não escreve nele). */
  channelStock: number | null;
  gtin: string | null;
  externalUpdatedAt: string | null;
}

function skuLabel(sku: z.infer<typeof skuSchema>): string | null {
  const parts = (sku.sales_attributes ?? [])
    .map((a) => (a.value_name ? (a.name ? `${a.name}: ${a.value_name}` : a.value_name) : null))
    .filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Produto → uma linha por SKU (no TikTok todo produto tem ao menos um SKU,
 * e o pedido sempre traz `sku_id`). `detail` é o Get Product do mesmo
 * produto, quando lido, para os nomes das variações.
 */
export function mapTikTokShopListings(rawProduct: unknown, rawDetail: unknown | null = null): TikTokShopListing[] {
  const product = productSchema.parse(rawProduct);
  const detail = rawDetail ? productSchema.safeParse(rawDetail) : null;
  const detailSkus = new Map((detail?.success ? (detail.data.skus ?? []) : []).map((s) => [s.id, s]));
  const skus = product.skus ?? [];
  return skus.map((sku) => {
    const stock = sku.inventory?.reduce((sum, w) => sum + (w.quantity ?? 0), 0);
    const full = detailSkus.get(sku.id);
    return {
      externalItemId: product.id,
      externalVariationId: sku.id,
      title: product.title ?? (detail?.success ? detail.data.title : null) ?? "Anúncio sem título",
      itemSku: null,
      variationSku: sku.seller_sku ?? full?.seller_sku ?? null,
      variationLabel: skus.length > 1 ? skuLabel(full ?? sku) : null,
      itemStatus: product.status,
      variationStatus: sku.status_info?.status ?? null,
      channelStock: sku.inventory ? (stock ?? null) : null,
      gtin: null,
      externalUpdatedAt: toIso(product.update_time),
    };
  });
}

// ----------------------------------------------------------------- webhook

/** Tipos documentados (campo `type`). */
export const TIKTOK_SHOP_PUSH_TYPES = {
  orderStatus: 1,
  sellerDeauthorization: 6,
  authorizationExpiring: 7,
  cancellationStatus: 11,
  returnStatus: 12,
} as const;

const pushSchema = z.object({
  type: z.number().int(),
  tts_notification_id: z.string().max(64).nullish(),
  shop_id: optionalId,
  timestamp: z.number().int().nullish(),
  data: z.record(z.string(), z.unknown()).nullish(),
});

export type TikTokShopPush =
  | { kind: "order"; type: number; shopId: string; orderId: string; dedupeKey: string }
  | { kind: "deauthorized"; shopId: string; dedupeKey: string }
  | { kind: "ignored"; type: number; shopId: string | null; dedupeKey: string };

const ORDER_TYPES = new Set<number>([TIKTOK_SHOP_PUSH_TYPES.orderStatus, TIKTOK_SHOP_PUSH_TYPES.cancellationStatus, TIKTOK_SHOP_PUSH_TYPES.returnStatus]);

/**
 * Interpreta uma notificação já autenticada. Pedido (1, 11, 12): só o id é
 * usado; o pedido é sempre relido na API. A chave de deduplicação é o
 * `tts_notification_id` (recomendação da documentação), com reserva em
 * tipo + loja + pedido + instante.
 */
export function parseTikTokShopPush(rawBody: string): TikTokShopPush | null {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const parsed = pushSchema.safeParse(json);
  if (!parsed.success) return null;
  const push = parsed.data;
  const data = push.data ?? {};
  const orderId = typeof data.order_id === "string" && ID.test(data.order_id) ? data.order_id : null;
  const fallback = `${push.type}:${push.shop_id ?? ""}:${orderId ?? ""}:${push.timestamp ?? ""}`;
  const dedupeKey = push.tts_notification_id ? `n:${push.tts_notification_id}` : fallback;

  if (ORDER_TYPES.has(push.type)) {
    if (!push.shop_id || !orderId) return null;
    return { kind: "order", type: push.type, shopId: push.shop_id, orderId, dedupeKey };
  }
  if (push.type === TIKTOK_SHOP_PUSH_TYPES.sellerDeauthorization && push.shop_id) {
    return { kind: "deauthorized", shopId: push.shop_id, dedupeKey };
  }
  return { kind: "ignored", type: push.type, shopId: push.shop_id, dedupeKey };
}
