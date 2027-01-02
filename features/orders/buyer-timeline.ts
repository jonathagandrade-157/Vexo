import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import type { OrderConfirmation } from "@/features/checkout/order-confirmation";

import { buildOrderTimeline, type OrderStatus, type OrderTimeline, type TimelinePackageInput } from "./order-timeline";

const ORDER_STATUSES: OrderStatus[] = ["PENDING", "PAID", "PREPARING", "SHIPPED", "DELIVERED", "CANCELLED"];

interface TimelineEvents {
  status_changes?: { status?: unknown; at?: unknown }[];
  payment_confirmed_at?: string | null;
  paid_at?: string | null;
  refunded_at?: string | null;
}

/**
 * Dados da linha do tempo para a página do pedido do comprador. NUNCA chamar
 * antes de `verifyOrderAccess` (a mesma prova de posse da confirmação): o
 * `orderId` sozinho não é credencial. Lê só o que a linha mostra: datas de
 * pagamento (gateway ou confirmação da loja) e de mudança de status, e os
 * volumes da expedição (estado, transportadora, código de rastreio, código
 * de retirada e datas). O código
 * de retirada é do comprador (a loja o confere na entrega) e só sai enquanto
 * o volume espera a retirada. Nada de nota interna, ator ou quem retirou.
 */
export async function getBuyerOrderTimeline(tenantId: string, orderId: string, order: OrderConfirmation): Promise<OrderTimeline> {
  const supabase = createSupabaseServiceRoleClient();
  const [events, fulfillment] = await Promise.all([
    // service_role não lê audit_logs nem payments: a função devolve só as datas da linha (migration 20261227100000).
    supabase.rpc("buyer_order_timeline_events", { p_tenant_id: tenantId, p_order_id: orderId }),
    supabase
      .from("fulfillments")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("source_type", "site_order")
      .eq("source_id", orderId)
      .maybeSingle<{ id: string }>(),
  ]);
  // Sem as datas, a linha ainda mostra as etapas pelo status do pedido e pelos volumes; o erro fica no log, sem dado do pedido.
  if (events.error) console.error("[getBuyerOrderTimeline] failed to load timeline events", { code: events.error.code });
  if (fulfillment.error) console.error("[getBuyerOrderTimeline] failed to load fulfillment", { code: fulfillment.error.code });
  const dates = (events.data ?? null) as TimelineEvents | null;

  let packages: TimelinePackageInput[] = [];
  if (fulfillment.data) {
    const { data, error } = await supabase
      .from("fulfillment_packages")
      .select("number, method, status, carrier, tracking_code, pickup_code, packed_at, shipped_at, delivered_at")
      .eq("tenant_id", tenantId)
      .eq("fulfillment_id", fulfillment.data.id)
      .order("number")
      .returns<
        {
          number: number;
          method: TimelinePackageInput["method"];
          status: TimelinePackageInput["status"];
          carrier: string | null;
          tracking_code: string | null;
          pickup_code: string | null;
          packed_at: string | null;
          shipped_at: string | null;
          delivered_at: string | null;
        }[]
      >();
    if (error) console.error("[getBuyerOrderTimeline] failed to load packages", { code: error.code });
    packages = (data ?? []).map((row) => ({
      number: row.number,
      method: row.method,
      status: row.status,
      carrier: row.carrier,
      trackingCode: row.tracking_code,
      pickupCode: row.pickup_code,
      packedAt: row.packed_at,
      shippedAt: row.shipped_at,
      deliveredAt: row.delivered_at,
    }));
  }

  const statusChanges = (dates?.status_changes ?? []).flatMap((row) => (typeof row.status === "string" && typeof row.at === "string" ? [{ status: row.status, at: row.at }] : []));
  const status = (ORDER_STATUSES as string[]).includes(order.status) ? (order.status as OrderStatus) : "PENDING";

  return buildOrderTimeline({
    createdAt: order.createdAt,
    status,
    paymentStatus: order.paymentStatus,
    orderSource: order.orderSource,
    pickup: order.shippingProvider === "pickup",
    // Pedido externo (WhatsApp): a loja confirma o pagamento; vale mesmo quando o status já tinha passado de PENDING.
    paidAt: dates?.paid_at ?? dates?.payment_confirmed_at ?? null,
    refundedAt: dates?.refunded_at ?? null,
    statusChanges,
    packages,
  });
}
