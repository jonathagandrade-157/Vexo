"use server";

import { revalidatePath } from "next/cache";

import { getCurrentMembership } from "@/features/painel/current-tenant";
import { describeRouteError } from "@/features/shipping/delivery-route-errors";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type RouteActionResult = { ok: true } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context(orderId: string) {
  if (!UUID.test(orderId)) return { ok: false, error: "Pedido inválido." } as const;
  const membership = await getCurrentMembership();
  if (!membership || membership.tenant.onboarding_completed_at === null) return { ok: false, error: "Nenhuma loja configurada para esta conta." } as const;
  const supabase = await createSupabaseServerClient();
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "orders.update" });
  if (!allowed) return { ok: false, error: "Você não tem permissão para alterar pedidos." } as const;
  return { ok: true, supabase, tenantId: membership.tenant.id } as const;
}

function done(orderId: string) {
  revalidatePath("/painel/pedidos/entregas");
  revalidatePath("/painel/pedidos");
  revalidatePath(`/painel/pedidos/${orderId}`);
}

/** "Saiu para entrega". A marcação e a passagem do pedido pela máquina de estados são do banco (`own_delivery_route_mark`). */
export async function markOutForDeliveryAction(orderId: string): Promise<RouteActionResult> {
  const ctx = await context(orderId);
  if (!ctx.ok) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("own_delivery_route_mark", { p_tenant_id: ctx.tenantId, p_order_id: orderId, p_step: "out" });
  if (error) return { ok: false, error: describeRouteError(error.message, error.code) };
  done(orderId);
  return { ok: true };
}

/**
 * "Entregue". Em pedido de pagamento na entrega, `receivedPayment` confirma o recebimento (a mesma RPC da tela do pedido,
 * que exige `orders.update` E `payments.view`) ANTES de marcar a entrega: o banco recusa entregar com o pagamento por confirmar.
 */
export async function markDeliveredAction(orderId: string, options: { receivedPayment?: boolean } = {}): Promise<RouteActionResult> {
  const ctx = await context(orderId);
  if (!ctx.ok) return { ok: false, error: ctx.error };
  if (options.receivedPayment) {
    const { data: canSeePayments } = await ctx.supabase.rpc("has_permission", { p_tenant_id: ctx.tenantId, p_permission_key: "payments.view" });
    if (!canSeePayments) return { ok: false, error: "Você não tem permissão para confirmar pagamentos. Peça a quem tem, ou confirme pelo pedido." };
    const confirmed = await ctx.supabase.rpc("confirm_external_payment", { p_tenant_id: ctx.tenantId, p_order_id: orderId, p_reason: "Pagamento recebido na entrega" });
    if (confirmed.error) {
      const text = confirmed.error.message.includes("external payment orders") ? "Este pedido não tem pagamento externo a confirmar." : "Não foi possível confirmar o pagamento. Tente novamente.";
      return { ok: false, error: text };
    }
  }
  const { error } = await ctx.supabase.rpc("own_delivery_route_mark", { p_tenant_id: ctx.tenantId, p_order_id: orderId, p_step: "delivered" });
  if (error) return { ok: false, error: describeRouteError(error.message, error.code) };
  done(orderId);
  return { ok: true };
}
