"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  confirmLinkSchema,
  describeChannelStockError,
  linkListingSchema,
  linkSearchSchema,
  orderIdSchema,
  resolveReviewSchema,
  stockSyncSchema,
  type ChannelStockActionResult,
  type LinkCatalogItem,
} from "./stock-schema";

/**
 * Ações de estoque dos canais. Todas usam o cliente de SESSÃO: as funções
 * do banco conferem `sales_channels.manage` com auth.uid() e a loja.
 * Nada aqui fala com o marketplace.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

async function resolveContext(options: { requireBillingWrite: boolean }): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) {
    return { error: "Nenhuma loja configurada para esta conta." };
  }
  const { data: allowed } = await supabase.rpc("has_permission", {
    p_tenant_id: membership.tenant.id,
    p_permission_key: "sales_channels.manage",
  });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  if (options.requireBillingWrite) {
    const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
    if (!billing.allowed) return { error: billing.message! };
  }
  return { supabase, tenantId: membership.tenant.id };
}

function revalidateOrder(orderId?: string) {
  revalidatePath("/painel/canais/pedidos");
  revalidatePath("/painel/pedidos");
  if (orderId) revalidatePath(`/painel/canais/pedidos/${orderId}`);
}

export async function searchLinkCatalogAction(input: { query: string }): Promise<ChannelStockActionResult<LinkCatalogItem[]>> {
  const parsed = linkSearchSchema.safeParse(input);
  if (!parsed.success) return { ok: true, data: [] };
  const ctx = await resolveContext({ requireBillingWrite: false });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_search_catalog", { p_tenant_id: ctx.tenantId, p_query: parsed.data.query });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  type Row = {
    product_id: string;
    variant_id: string | null;
    product_name: string;
    variant_label: string | null;
    sku: string | null;
    barcode: string | null;
    stock_quantity: number | null;
    exact_match: boolean;
  };
  return {
    ok: true,
    data: ((data ?? []) as Row[]).map((r) => ({
      productId: r.product_id,
      variantId: r.variant_id,
      productName: r.product_name,
      variantLabel: r.variant_label,
      sku: r.sku,
      barcode: r.barcode,
      stockQuantity: r.stock_quantity,
      exactMatch: r.exact_match,
    })),
  };
}

export async function confirmListingLinkAction(input: {
  orderId: string;
  lineId: string;
  productId: string;
  variantId: string | null;
}): Promise<ChannelStockActionResult<{ stockStatus: string }>> {
  const parsed = confirmLinkSchema.safeParse(input);
  const order = orderIdSchema.safeParse({ orderId: input.orderId });
  if (!parsed.success || !order.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext({ requireBillingWrite: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_confirm_listing_link", {
    p_tenant_id: ctx.tenantId,
    p_line_id: parsed.data.lineId,
    p_product_id: parsed.data.productId,
    p_variant_id: parsed.data.variantId,
  });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  revalidateOrder(order.data.orderId);
  return { ok: true, data: { stockStatus: String(data) }, message: "Vínculo confirmado." };
}

/** Vínculo feito a partir do catálogo do canal, antes ou depois de qualquer venda. */
export async function linkListingAction(input: {
  listingId: string;
  productId: string;
  variantId: string | null;
}): Promise<ChannelStockActionResult<{ reprocessed: number }>> {
  const parsed = linkListingSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext({ requireBillingWrite: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_link_listing", {
    p_tenant_id: ctx.tenantId,
    p_listing_id: parsed.data.listingId,
    p_product_id: parsed.data.productId,
    p_variant_id: parsed.data.variantId,
  });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  revalidatePath("/painel/canais/anuncios");
  revalidateOrder();
  const reprocessed = Number(data ?? 0);
  return {
    ok: true,
    data: { reprocessed },
    message: reprocessed > 0 ? `Vínculo confirmado. ${reprocessed} pedido(s) pendente(s) reprocessado(s).` : "Vínculo confirmado.",
  };
}

export async function reprocessOrderStockAction(input: { orderId: string }): Promise<ChannelStockActionResult<{ stockStatus: string }>> {
  const parsed = orderIdSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext({ requireBillingWrite: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_reprocess_order_stock", { p_tenant_id: ctx.tenantId, p_order_id: parsed.data.orderId });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  revalidateOrder(parsed.data.orderId);
  return { ok: true, data: { stockStatus: String(data) }, message: "Pedido reprocessado." };
}

export async function reprocessPendingStockAction(): Promise<ChannelStockActionResult<{ count: number }>> {
  const ctx = await resolveContext({ requireBillingWrite: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_reprocess_pending_stock", { p_tenant_id: ctx.tenantId });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  revalidateOrder();
  return { ok: true, data: { count: Number(data) }, message: `${Number(data)} pedido(s) reprocessado(s).` };
}

export async function resolveStockReviewAction(input: { orderId: string; decision: "restock" | "keep" }): Promise<ChannelStockActionResult<{ stockStatus: string }>> {
  const parsed = resolveReviewSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext({ requireBillingWrite: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_resolve_stock_review", {
    p_tenant_id: ctx.tenantId,
    p_order_id: parsed.data.orderId,
    p_decision: parsed.data.decision,
  });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  revalidateOrder(parsed.data.orderId);
  return {
    ok: true,
    data: { stockStatus: String(data) },
    message: parsed.data.decision === "restock" ? "Quantidade devolvida ao estoque." : "Baixa mantida.",
  };
}

export async function setStockSyncAction(input: { connectionId: string; enabled: boolean }): Promise<ChannelStockActionResult<{ enabled: boolean }>> {
  const parsed = stockSyncSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  // Pausar sempre é permitido; ativar exige assinatura com escrita.
  const ctx = await resolveContext({ requireBillingWrite: parsed.data.enabled });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("sales_channel_set_stock_sync", {
    p_tenant_id: ctx.tenantId,
    p_connection_id: parsed.data.connectionId,
    p_enabled: parsed.data.enabled,
  });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  revalidatePath("/painel/canais");
  return {
    ok: true,
    data: { enabled: parsed.data.enabled },
    message: parsed.data.enabled ? "Atualização de estoque ativada." : "Atualização de estoque pausada.",
  };
}

/**
 * Liga/desliga o envio do estoque da VEXO para os anúncios vinculados do
 * canal. Desligado por padrão; sem a variável de ambiente do servidor, a
 * fila só acumula e nada é enviado.
 */
export async function setStockPublishAction(input: { connectionId: string; enabled: boolean }): Promise<ChannelStockActionResult<{ enabled: boolean }>> {
  const parsed = stockSyncSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext({ requireBillingWrite: parsed.data.enabled });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("sales_channel_set_stock_publish", {
    p_tenant_id: ctx.tenantId,
    p_connection_id: parsed.data.connectionId,
    p_enabled: parsed.data.enabled,
  });
  if (error) return { ok: false, error: describeChannelStockError(error.message) };
  revalidatePath("/painel/canais");
  return {
    ok: true,
    data: { enabled: parsed.data.enabled },
    message: parsed.data.enabled ? "Envio de estoque ao canal ligado." : "Envio de estoque ao canal desligado.",
  };
}

const divergenceSchema = z.object({
  connectionId: z.string().uuid(),
  externalItemId: z.string().min(1).max(64),
  externalVariationId: z.string().max(64),
  decision: z.enum(["use_vexo", "use_channel"]),
  seenVexoQuantity: z.number().int(),
  seenChannelQuantity: z.number().int().nullable(),
});

/**
 * Decide uma divergência de saldo: reenviar o saldo da VEXO ao anúncio ou
 * adotar o número do canal como novo saldo (distribuído a todos os canais).
 * Recusa se os números mudaram desde que foram exibidos.
 */
export async function resolveStockDivergenceAction(input: z.infer<typeof divergenceSchema>): Promise<ChannelStockActionResult<{ vexoQuantity: number }>> {
  const parsed = divergenceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext({ requireBillingWrite: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_resolve_stock_divergence", {
    p_tenant_id: ctx.tenantId,
    p_connection_id: parsed.data.connectionId,
    p_external_item_id: parsed.data.externalItemId,
    p_external_variation_id: parsed.data.externalVariationId,
    p_decision: parsed.data.decision,
    p_seen_vexo_quantity: parsed.data.seenVexoQuantity,
    p_seen_channel_quantity: parsed.data.seenChannelQuantity,
  });
  if (error) {
    if (error.code === "40001") return { ok: false, error: "Os números mudaram desde que a tela foi aberta. Recarregue e confira de novo." };
    return { ok: false, error: describeChannelStockError(error.message) };
  }
  revalidatePath("/painel/canais");
  revalidatePath("/painel");
  const vexoQuantity = Number((data as { vexoQuantity?: number } | null)?.vexoQuantity ?? 0);
  return {
    ok: true,
    data: { vexoQuantity },
    message: parsed.data.decision === "use_channel" ? `Saldo da Only Seller atualizado para ${vexoQuantity}.` : "Saldo da Only Seller reenviado ao anúncio.",
  };
}
