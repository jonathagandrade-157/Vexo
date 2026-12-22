import { z } from "zod";

import type { ChannelShipmentInfo, NormalizedChannelOrder, NormalizedChannelOrderItem } from "../types";
import { mapShopeeStatus } from "./sign";

/**
 * Conversão dos recursos da Shopee para o formato unificado. Fontes oficiais
 * (22/12/2026): v2.order.get_order_detail, v2.product.get_item_base_info,
 * v2.product.get_model_list, guia 383 (status no Brasil), Data Definition
 * (LogisticsStatus) e Push `order_status_push` (código 3).
 *
 * Nenhum dado pessoal do comprador é pedido nem guardado: os campos de
 * endereço, nome e usuário ficam fora de `response_optional_fields`.
 */
export const SHOPEE_STATUS_LABELS: Record<string, string> = {
  UNPAID: "Não pago",
  PENDING: "Pendente",
  INVOICE_PENDING: "Aguardando nota fiscal",
  READY_TO_SHIP: "A enviar",
  PROCESSED: "Processado",
  RETRY_SHIP: "Reenvio",
  SHIPPED: "Enviado",
  TO_CONFIRM_RECEIVE: "Aguardando confirmação de recebimento",
  COMPLETED: "Concluído",
  IN_CANCEL: "Cancelamento em análise",
  TO_RETURN: "Devolução solicitada",
  CANCELLED: "Cancelado",
};

/** Status que não mudam mais (fora da reconsulta de pedidos em aberto). */
export const SHOPEE_FINAL_STATUSES = ["CANCELLED"] as const;

/**
 * LogisticsStatus em que a mercadoria ainda não foi entregue à
 * transportadora (Data Definition): o cancelamento integral nestes estados
 * pode devolver o estoque sem confirmação de retorno físico.
 * LOGISTICS_PICKUP_FAILED e LOGISTICS_PICKUP_RETRY ficam de fora: a
 * documentação admite coleta feita sem entrega.
 */
export const SHOPEE_PRE_PICKUP_LOGISTICS = [
  "LOGISTICS_NOT_START",
  "LOGISTICS_PENDING_ARRANGE",
  "LOGISTICS_READY",
  "LOGISTICS_REQUEST_CREATED",
  "LOGISTICS_INVALID",
  "LOGISTICS_REQUEST_CANCELED",
  "LOGISTICS_COD_REJECTED",
] as const;

const PRE_PICKUP = new Set<string>(SHOPEE_PRE_PICKUP_LOGISTICS);

const id = z.union([z.number(), z.string()]).transform((v) => String(v));
const optionalText = z
  .string()
  .nullish()
  .transform((v) => {
    const t = (v ?? "").trim();
    return t === "" || t === "-" ? null : t;
  });
const epoch = z.number().int().nonnegative().nullish();

function toIso(seconds: number | null | undefined): string | null {
  return seconds ? new Date(seconds * 1000).toISOString() : null;
}

const orderItemSchema = z.object({
  item_id: id.nullish(),
  item_name: z.string().nullish(),
  item_sku: optionalText,
  model_id: z.union([z.number(), z.string()]).nullish(),
  model_name: optionalText,
  model_sku: optionalText,
  model_quantity_purchased: z.number().int().nonnegative(),
  model_discounted_price: z.number().nullish(),
});

export const shopeeOrderSchema = z.object({
  order_sn: z.string().min(1),
  order_status: z.string().min(1),
  currency: z.string().nullish(),
  total_amount: z.number().nullish(),
  create_time: z.number().int().positive(),
  update_time: epoch,
  pay_time: epoch,
  cancel_by: optionalText,
  cancel_reason: optionalText,
  item_list: z.array(orderItemSchema).nullish(),
  package_list: z
    .array(
      z.object({
        package_number: optionalText,
        logistics_status: optionalText,
      }),
    )
    .nullish(),
});

export type ShopeeOrder = z.infer<typeof shopeeOrderSchema>;

/**
 * Logística do pedido para a regra de estoque. Com vários pacotes, basta um
 * fora da fase anterior à coleta para o pedido inteiro contar como enviado.
 * Sem pacote informado, o envio fica desconhecido (revisão do lojista).
 */
export function shopeeShipmentFromPackages(packages: ShopeeOrder["package_list"]): ChannelShipmentInfo | null {
  const statuses = (packages ?? []).map((p) => p.logistics_status).filter((s): s is string => Boolean(s));
  if (statuses.length === 0) return null;
  const advanced = statuses.find((s) => !PRE_PICKUP.has(s));
  return { status: advanced ?? statuses[0]!, shippedAt: null };
}

function variationId(raw: number | string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const v = String(raw);
  // model_id 0 = anúncio sem variação.
  return v === "0" || v === "" ? null : v;
}

export function mapShopeeOrder(raw: unknown): NormalizedChannelOrder {
  const order = shopeeOrderSchema.parse(raw);
  const currency = order.currency ?? null;
  const items: NormalizedChannelOrderItem[] = (order.item_list ?? []).map((item) => ({
    externalItemId: item.item_id ?? null,
    externalVariationId: variationId(item.model_id),
    sellerSku: item.model_sku ?? item.item_sku ?? null,
    title: (item.item_name ?? "").trim() || "Item sem título",
    variationLabel: item.model_name ?? null,
    quantity: item.model_quantity_purchased,
    unitPrice: item.model_discounted_price ?? null,
    currency,
  }));
  const detail = [order.cancel_by ? `por ${order.cancel_by}` : null, order.cancel_reason].filter(Boolean).join(": ");
  return {
    externalOrderId: order.order_sn,
    externalPackId: null,
    externalStatus: order.order_status,
    externalStatusDetail: detail || null,
    vexoStatus: mapShopeeStatus(order.order_status),
    currency,
    totalAmount: order.total_amount ?? null,
    paidAmount: order.pay_time ? (order.total_amount ?? null) : null,
    orderedAt: toIso(order.create_time)!,
    externalUpdatedAt: toIso(order.update_time),
    closedAt: toIso(order.pay_time),
    shippingId: order.package_list?.find((p) => p.package_number)?.package_number ?? null,
    shipment: shopeeShipmentFromPackages(order.package_list),
    items,
  };
}

// ---------------------------------------------------------------- catálogo

const itemBaseSchema = z.object({
  item_id: id,
  item_name: z.string().nullish(),
  item_sku: optionalText,
  item_status: z.string().nullish(),
  has_model: z.boolean().nullish(),
  update_time: epoch,
  gtin_code: optionalText,
  stock_info_v2: z.object({ summary_info: z.object({ total_available_stock: z.number().nullish() }).nullish() }).nullish(),
});

const modelListSchema = z.object({
  tier_variation: z
    .array(z.object({ name: z.string().nullish(), option_list: z.array(z.object({ option: z.string().nullish() })).nullish() }))
    .nullish(),
  model: z
    .array(
      z.object({
        model_id: id,
        model_sku: optionalText,
        model_status: z.string().nullish(),
        tier_index: z.array(z.number().int()).nullish(),
        gtin_code: optionalText,
        stock_info_v2: z.object({ summary_info: z.object({ total_available_stock: z.number().nullish() }).nullish() }).nullish(),
      }),
    )
    .nullish(),
});

export interface ShopeeListing {
  externalItemId: string;
  externalVariationId: string | null;
  title: string;
  itemSku: string | null;
  variationSku: string | null;
  variationLabel: string | null;
  itemStatus: string | null;
  variationStatus: string | null;
  /** Estoque exibido no anúncio da Shopee (informativo; a VEXO não escreve nele). */
  channelStock: number | null;
  gtin: string | null;
  externalUpdatedAt: string | null;
}

/** Um anúncio vira uma linha por variação, ou uma linha sem variação. */
export function mapShopeeListings(rawItem: unknown, rawModels: unknown | null): ShopeeListing[] {
  const item = itemBaseSchema.parse(rawItem);
  const base = {
    externalItemId: item.item_id,
    title: (item.item_name ?? "").trim() || "Anúncio sem título",
    itemSku: item.item_sku ?? null,
    itemStatus: item.item_status ?? null,
    externalUpdatedAt: toIso(item.update_time),
  };
  if (!item.has_model || rawModels === null) {
    return [
      {
        ...base,
        externalVariationId: null,
        variationSku: null,
        variationLabel: null,
        variationStatus: null,
        channelStock: item.stock_info_v2?.summary_info?.total_available_stock ?? null,
        gtin: item.gtin_code ?? null,
      },
    ];
  }
  const models = modelListSchema.parse(rawModels);
  const tiers = models.tier_variation ?? [];
  return (models.model ?? []).map((model) => {
    const label = (model.tier_index ?? [])
      .map((optionIndex, tierIndex) => {
        const tier = tiers[tierIndex];
        const option = tier?.option_list?.[optionIndex]?.option?.trim();
        if (!option) return null;
        return tier?.name?.trim() ? `${tier.name.trim()}: ${option}` : option;
      })
      .filter(Boolean)
      .join(" · ");
    return {
      ...base,
      externalVariationId: variationId(model.model_id),
      variationSku: model.model_sku ?? null,
      variationLabel: label || null,
      variationStatus: model.model_status ?? null,
      channelStock: model.stock_info_v2?.summary_info?.total_available_stock ?? null,
      gtin: model.gtin_code ?? null,
    };
  });
}

// -------------------------------------------------------------------- push

export const SHOPEE_PUSH_CODES = {
  shopAuthorized: 1,
  authorizationCancelled: 2,
  orderStatus: 3,
  authorizationExpiring: 12,
} as const;

const pushSchema = z.object({
  code: z.number().int(),
  shop_id: id.nullish(),
  timestamp: z.number().int().nullish(),
  data: z.record(z.string(), z.unknown()).nullish(),
});

export type ShopeePush =
  | { kind: "order_status"; shopId: string; orderSn: string; status: string; updateTime: number | null; dedupeKey: string }
  | { kind: "authorization_cancelled"; shopIds: string[]; dedupeKey: string }
  | { kind: "ignored"; code: number; dedupeKey: string };

function idList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v)).filter((v) => /^\d{1,20}$/.test(v));
  if (typeof value === "number" || (typeof value === "string" && /^\d{1,20}$/.test(value))) return [String(value)];
  return [];
}

/**
 * Interpreta um push já autenticado. Só os campos documentados são lidos;
 * o texto livre (`extra`) nunca é interpretado. A chave de deduplicação
 * combina código, loja, pedido e momento da alteração.
 */
export function parseShopeePush(rawBody: string): ShopeePush | null {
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
  if (push.code === SHOPEE_PUSH_CODES.orderStatus) {
    const orderSn = typeof data.ordersn === "string" ? data.ordersn : null;
    const status = typeof data.status === "string" ? data.status : null;
    const updateTime = typeof data.update_time === "number" ? data.update_time : null;
    if (!push.shop_id || !orderSn || !status) return null;
    return {
      kind: "order_status",
      shopId: push.shop_id,
      orderSn,
      status,
      updateTime,
      dedupeKey: `3:${push.shop_id}:${orderSn}:${status}:${updateTime ?? push.timestamp ?? ""}`,
    };
  }
  if (push.code === SHOPEE_PUSH_CODES.authorizationCancelled) {
    const shopIds = [...idList(data.shop_id), ...idList(data.shopid), ...idList(data.shop_id_list), ...idList(push.shop_id)];
    return { kind: "authorization_cancelled", shopIds: [...new Set(shopIds)], dedupeKey: `2:${[...new Set(shopIds)].join(",")}:${push.timestamp ?? ""}` };
  }
  return { kind: "ignored", code: push.code, dedupeKey: `${push.code}:${push.shop_id ?? ""}:${push.timestamp ?? ""}` };
}
