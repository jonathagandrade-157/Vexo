import { z } from "zod";

import type { ChannelShipmentInfo, NormalizedChannelOrder, NormalizedChannelOrderItem, VexoOrderStatus } from "../types";

/**
 * Conversão do recurso `order` do Mercado Livre para o formato unificado.
 * Fonte: https://developers.mercadolivre.com.br/pt_br/gerenciamento-de-vendas
 * (página "Orders", atualizada em 21/09/2026).
 *
 * Status documentados: confirmed, payment_required, payment_in_process,
 * partially_paid, paid, partially_refunded, pending_cancel, cancelled,
 * invalid. O status original sempre é preservado em `externalStatus`.
 */
export const MERCADO_LIVRE_STATUS_LABELS: Record<string, string> = {
  confirmed: "Confirmado (aguardando pagamento)",
  payment_required: "Pagamento pendente",
  payment_in_process: "Pagamento em processamento",
  partially_paid: "Parcialmente pago",
  paid: "Pago",
  partially_refunded: "Parcialmente reembolsado",
  pending_cancel: "Cancelamento pendente",
  cancelled: "Cancelado",
  invalid: "Inválido",
};

/** Pedidos nestes status não mudam mais; ficam fora da reconsulta de pedidos em aberto. */
export const MERCADO_LIVRE_FINAL_STATUSES = ["cancelled", "invalid"] as const;

export function mapMercadoLivreStatus(status: string, tags: readonly string[] = []): VexoOrderStatus | null {
  switch (status) {
    case "confirmed":
    case "payment_required":
    case "payment_in_process":
    case "partially_paid":
      return "PENDING";
    case "paid":
      // A tag "delivered" é documentada nas respostas de /orders. As
      // demais etapas de envio exigem /shipments, fora do escopo desta etapa.
      return tags.includes("delivered") ? "DELIVERED" : "PAID";
    case "pending_cancel":
    case "cancelled":
    case "invalid":
      return "CANCELLED";
    default:
      // partially_refunded e qualquer status novo: sem correspondência.
      return null;
  }
}

const idSchema = z.union([z.number(), z.string()]).transform((v) => String(v));
const optionalId = z.union([z.number(), z.string()]).nullish().transform((v) => (v === null || v === undefined || v === "" ? null : String(v)));

const variationAttributeSchema = z.object({
  name: z.string().nullish(),
  value_name: z.string().nullish(),
});

const orderItemSchema = z.object({
  item: z.object({
    id: optionalId,
    title: z.string().nullish(),
    variation_id: optionalId,
    seller_sku: z.string().nullish(),
    seller_custom_field: z.string().nullish(),
    variation_attributes: z.array(variationAttributeSchema).nullish(),
  }),
  quantity: z.number().int().positive(),
  unit_price: z.number().nullish(),
  currency_id: z.string().nullish(),
});

const statusDetailSchema = z.union([
  z.string(),
  z.object({ code: z.string().nullish(), description: z.string().nullish() }),
]).nullish();

export const mercadoLivreOrderSchema = z.object({
  id: idSchema,
  status: z.string().min(1),
  status_detail: statusDetailSchema,
  date_created: z.string().min(1),
  date_closed: z.string().nullish(),
  last_updated: z.string().nullish(),
  shipping: z.object({ id: optionalId }).nullish(),
  pack_id: optionalId,
  total_amount: z.number().nullish(),
  paid_amount: z.number().nullish(),
  currency_id: z.string().nullish(),
  tags: z.array(z.string()).nullish(),
  order_items: z.array(orderItemSchema).default([]),
});

export type MercadoLivreOrder = z.infer<typeof mercadoLivreOrderSchema>;

function toIso(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("invalid_order_date");
  return date.toISOString();
}

function statusDetailText(detail: MercadoLivreOrder["status_detail"]): string | null {
  if (!detail) return null;
  if (typeof detail === "string") return detail || null;
  return detail.description || detail.code || null;
}

function variationLabel(attributes: z.infer<typeof variationAttributeSchema>[] | null | undefined): string | null {
  if (!attributes || attributes.length === 0) return null;
  const parts = attributes
    .filter((a) => a.value_name)
    .map((a) => (a.name ? `${a.name}: ${a.value_name}` : (a.value_name as string)));
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function mapMercadoLivreOrder(raw: unknown): NormalizedChannelOrder {
  const order = mercadoLivreOrderSchema.parse(raw);
  const tags = order.tags ?? [];
  const items: NormalizedChannelOrderItem[] = order.order_items.map((entry) => ({
    externalItemId: entry.item.id,
    externalVariationId: entry.item.variation_id,
    sellerSku: entry.item.seller_sku || entry.item.seller_custom_field || null,
    title: entry.item.title?.trim() || "Item sem título",
    variationLabel: variationLabel(entry.item.variation_attributes),
    quantity: entry.quantity,
    unitPrice: entry.unit_price ?? null,
    currency: entry.currency_id ?? order.currency_id ?? null,
  }));

  return {
    externalOrderId: order.id,
    externalPackId: order.pack_id,
    externalStatus: order.status,
    externalStatusDetail: statusDetailText(order.status_detail),
    vexoStatus: mapMercadoLivreStatus(order.status, tags),
    currency: order.currency_id ?? null,
    totalAmount: order.total_amount ?? null,
    paidAmount: order.paid_amount ?? null,
    orderedAt: toIso(order.date_created),
    // Sempre `last_updated` (presente em GET /orders/{id} e em
    // /orders/search) para que a comparação de versões seja coerente.
    externalUpdatedAt: order.last_updated ? toIso(order.last_updated) : null,
    // "date_closed: data de confirmação da ordem. Quando uma ordem muda pela
    // primeira vez de status é definida como: confirmed / paid e descontada
    // do estoque do item." (Gerenciar orders, 21/09/2026)
    closedAt: order.date_closed ? toIso(order.date_closed) : null,
    shippingId: order.shipping?.id ?? null,
    items,
  };
}

/** Status de envio que comprovam que a mercadoria ainda não saiu. */
export const MERCADO_LIVRE_PRE_SHIPMENT_STATUSES = ["pending", "handling", "ready_to_ship", "cancelled"] as const;

const shipmentSchema = z.object({
  status: z.string().nullish(),
  status_history: z.object({ date_shipped: z.string().nullish() }).nullish(),
});

/**
 * Recurso de envio: status (pending, handling, ready_to_ship, shipped,
 * delivered, not_delivered, not_verified, cancelled) e
 * status_history.date_shipped. Fonte: Gerenciar orders → Consultar envios.
 */
export function mapMercadoLivreShipment(raw: unknown): ChannelShipmentInfo {
  const shipment = shipmentSchema.parse(raw);
  const shipped = shipment.status_history?.date_shipped;
  return {
    status: shipment.status?.trim() || null,
    shippedAt: shipped ? toIso(shipped) : null,
  };
}
