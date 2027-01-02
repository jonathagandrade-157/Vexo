import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { RouteAddress, RouteOrder } from "@/features/shipping/delivery-route";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** A loja tem a tela de entregas? Função do rascunho F-1c: sem ela (ou sem a chave no plano), falso — a tela some. */
export async function isDeliveryRouteEnabled(tenantId: string): Promise<boolean> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("own_delivery_route_enabled", { p_tenant_id: tenantId });
  return !error && data === true;
}

const BASE_COLUMNS =
  "id, order_number, status, customer_name, customer_phone, shipping_address, total, payment_status, payment_channel, requested_payment_method, cash_change_for, delivery_out_at, delivery_done_at, created_at";
const SCHEDULE_COLUMNS = "delivery_date, delivery_slot_start, delivery_slot_end";

/** Pedido ainda aberto só entra se tiver até 60 dias: o que ficou esquecido além disso não é "entrega do dia" de ninguém. */
const OPEN_WINDOW_DAYS = 60;
const DONE_WINDOW_DAYS = 2;
const MAX_ROWS = 500;

interface RawRow {
  id: string;
  order_number: string;
  status: string;
  customer_name: string;
  customer_phone: string;
  shipping_address: RouteAddress | null;
  total: number | string;
  payment_status: string;
  payment_channel: string;
  requested_payment_method: string | null;
  cash_change_for: number | string | null;
  delivery_out_at: string | null;
  delivery_done_at: string | null;
  created_at: string;
  delivery_date?: string | null;
  delivery_slot_start?: string | null;
  delivery_slot_end?: string | null;
}

export function toRouteOrder(row: RawRow): RouteOrder {
  return {
    id: row.id,
    orderNumber: row.order_number,
    status: row.status,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    address: row.shipping_address && typeof row.shipping_address === "object" ? row.shipping_address : null,
    total: Number(row.total),
    paymentStatus: row.payment_status,
    paymentChannel: row.payment_channel,
    requestedPaymentMethod: row.requested_payment_method,
    cashChangeFor: row.cash_change_for === null ? null : Number(row.cash_change_for),
    deliveryDate: row.delivery_date ?? null,
    slotStart: row.delivery_slot_start ?? null,
    slotEnd: row.delivery_slot_end ?? null,
    deliveryOutAt: row.delivery_out_at,
    deliveryDoneAt: row.delivery_done_at,
    createdAt: row.created_at,
  };
}

async function select(supabase: SupabaseClient, tenantId: string, columns: string, now: Date) {
  const openSince = new Date(now.getTime() - OPEN_WINDOW_DAYS * 86_400_000).toISOString();
  const doneSince = new Date(now.getTime() - DONE_WINDOW_DAYS * 86_400_000).toISOString();
  return supabase
    .from("orders")
    .select(columns)
    .eq("tenant_id", tenantId)
    .eq("shipping_provider", "own_delivery")
    .neq("status", "CANCELLED")
    .or(`and(delivery_done_at.is.null,created_at.gte.${openSince}),delivery_done_at.gte.${doneSince}`)
    .order("created_at", { ascending: true })
    .limit(MAX_ROWS);
}

export type DeliveryRouteLoad = { status: "ok"; orders: RouteOrder[] } | { status: "error" };

/**
 * Pedidos de entrega própria da loja (RLS do membro; o filtro de loja é repetido de propósito). O dia e a faixa vêm do
 * rascunho do agendamento: se as colunas ainda não existem (`42703`), a leitura repete sem elas e todo pedido aberto cai em "hoje".
 */
export async function loadDeliveryRoute(tenantId: string, now: Date = new Date()): Promise<DeliveryRouteLoad> {
  const supabase = await createSupabaseServerClient();
  let result = await select(supabase, tenantId, `${BASE_COLUMNS}, ${SCHEDULE_COLUMNS}`, now);
  if (result.error?.code === "42703") result = await select(supabase, tenantId, BASE_COLUMNS, now);
  if (result.error) return { status: "error" };
  return { status: "ok", orders: ((result.data ?? []) as unknown as RawRow[]).map(toRouteOrder) };
}
