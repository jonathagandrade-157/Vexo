import "server-only";

import { orderConfirmationPath } from "@/features/checkout/order-access";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

export const BUYER_ORDERS_PAGE_SIZE = 10;

export interface BuyerOrderRow {
  id: string;
  orderNumber: string;
  createdAt: string;
  statusLabel: string;
  cancelled: boolean;
  total: number;
  itemCount: number;
  items: { name: string; variant: string | null; quantity: number }[];
  /** Só cidade/UF e o começo do CEP: rua e número não saem do banco. */
  place: string | null;
  /** Link da página do pedido com a prova de posse assinada. */
  href: string;
}

interface RawOrder {
  id: string;
  order_number: string;
  created_at: string;
  status: string;
  payment_status: string;
  order_source: string;
  total: number | string;
  city: string | null;
  state: string | null;
  zip_prefix: string | null;
  item_count: number;
  items: { name: string; variant: string | null; quantity: number }[];
}

/** Situação curta para a lista, a partir do status e do pagamento reais (nunca presume pago). */
export function buyerStatusLabel(order: Pick<RawOrder, "status" | "payment_status" | "order_source">): string {
  if (order.status === "CANCELLED") return "Cancelado";
  if (order.payment_status === "REFUNDED") return "Reembolsado";
  if (order.status === "DELIVERED") return "Entregue";
  if (order.status === "SHIPPED") return "Enviado";
  if (order.status === "PREPARING") return "Em preparação";
  if (order.payment_status === "APPROVED") return "Pago";
  if (order.payment_status === "EXTERNAL") return "Aguardando a loja confirmar o pagamento";
  if (order.payment_status === "REJECTED") return "Pagamento recusado";
  return "Aguardando pagamento";
}

export type BuyerOrdersPage = { status: "ok"; total: number; orders: BuyerOrderRow[] } | { status: "error" };

export async function getBuyerOrdersPage(input: { tenantId: string; slug: string; email: string; page: number }): Promise<BuyerOrdersPage> {
  const supabase = createSupabaseServiceRoleClient();
  const { data, error } = await supabase.rpc("buyer_orders_page", {
    p_tenant_id: input.tenantId,
    p_email: input.email,
    p_limit: BUYER_ORDERS_PAGE_SIZE,
    p_offset: (Math.max(1, input.page) - 1) * BUYER_ORDERS_PAGE_SIZE,
  });
  if (error || !data) {
    console.error("[buyer-orders] failed to load list", { code: error?.code });
    return { status: "error" };
  }
  const raw = data as { total: number; orders: RawOrder[] };
  return {
    status: "ok",
    total: Number(raw.total),
    orders: raw.orders.map((order) => ({
      id: order.id,
      orderNumber: order.order_number,
      createdAt: order.created_at,
      statusLabel: buyerStatusLabel(order),
      cancelled: order.status === "CANCELLED",
      total: Number(order.total),
      itemCount: Number(order.item_count),
      items: order.items,
      place: order.city && order.state ? `${order.city}/${order.state}${order.zip_prefix ? `, CEP ${order.zip_prefix}-***` : ""}` : null,
      href: orderConfirmationPath(input.slug, input.tenantId, order.id),
    })),
  };
}
