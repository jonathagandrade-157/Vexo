"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  describePurchaseError,
  purchaseOrderSchema,
  receiveSchema,
  returnSchema,
  supplierSchema,
  type PurchaseActionResult,
  type PurchaseOrderInput,
  type ReceiveInput,
  type ReturnInput,
  type SupplierInput,
} from "./purchase-schema";

/**
 * Compras (JON-186). Cliente de SESSÃO: as funções do banco conferem
 * `purchases.manage` com auth.uid() e a loja. Quantidades e custos são
 * revalidados no banco; nada aqui confia no que a tela calculou.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

async function resolveContext(permission: "purchases.view" | "purchases.manage"): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: permission });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  if (permission === "purchases.manage") {
    const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
    if (!billing.allowed) return { error: billing.message! };
  }
  return { supabase, tenantId: membership.tenant.id };
}

export interface PurchaseCatalogItem {
  productId: string;
  variantId: string | null;
  label: string;
  sku: string | null;
  stockQuantity: number | null;
  averageCostCents: number | null;
}

export async function searchPurchaseCatalogAction(query: string): Promise<PurchaseActionResult<PurchaseCatalogItem[]>> {
  const ctx = await resolveContext("purchases.view");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("purchase_catalog", { p_tenant_id: ctx.tenantId, p_query: query.slice(0, 80) });
  if (error) return { ok: false, error: describePurchaseError(error.message) };
  type Row = { product_id: string; variant_id: string | null; product_name: string; variant_label: string | null; sku: string | null; stock_quantity: number | null; average_cost_cents: number | null };
  return {
    ok: true,
    data: ((data ?? []) as Row[]).map((r) => ({
      productId: r.product_id,
      variantId: r.variant_id,
      label: [r.product_name, r.variant_label].filter(Boolean).join(" · "),
      sku: r.sku,
      stockQuantity: r.stock_quantity,
      averageCostCents: r.average_cost_cents === null ? null : Number(r.average_cost_cents),
    })),
  };
}

export async function saveSupplierAction(input: SupplierInput): Promise<PurchaseActionResult<{ id: string }>> {
  const parsed = supplierSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const ctx = await resolveContext("purchases.manage");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const v = parsed.data;
  const { data, error } = await ctx.supabase.rpc("purchase_save_supplier", {
    p_tenant_id: ctx.tenantId,
    p_supplier_id: v.id ?? null,
    p_name: v.name,
    p_document: v.document || null,
    p_email: v.email || null,
    p_phone: v.phone || null,
    p_notes: v.notes || null,
    p_is_active: true,
  });
  if (error) return { ok: false, error: describePurchaseError(error.message) };
  revalidatePath("/painel/compras");
  return { ok: true, data: { id: data as string } };
}

export async function createPurchaseOrderAction(input: PurchaseOrderInput): Promise<PurchaseActionResult<{ id: string; number: number }>> {
  const parsed = purchaseOrderSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const ctx = await resolveContext("purchases.manage");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const v = parsed.data;
  const { data, error } = await ctx.supabase.rpc("purchase_order_create", {
    p_tenant_id: ctx.tenantId,
    p_supplier_id: v.supplierId,
    p_items: v.items.map((i) => ({ product_id: i.productId, variant_id: i.variantId, quantity: i.quantity, unit_cost_cents: i.unitCostCents })),
    p_freight_cents: v.freightCents,
    p_expected_at: v.expectedAt ?? null,
    p_payment_terms_days: v.paymentTermsDays,
    p_notes: v.notes || null,
  });
  if (error || !data) return { ok: false, error: describePurchaseError(error?.message ?? "") };
  revalidatePath("/painel/compras");
  return { ok: true, data: data as { id: string; number: number } };
}

export async function receivePurchaseAction(input: ReceiveInput): Promise<PurchaseActionResult<{ status: string; pending: number }>> {
  const parsed = receiveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const ctx = await resolveContext("purchases.manage");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const v = parsed.data;
  const { data, error } = await ctx.supabase.rpc("purchase_receive", {
    p_tenant_id: ctx.tenantId,
    p_order_id: v.orderId,
    p_idempotency_key: v.idempotencyKey,
    p_items: v.lines.map((l) => ({ item_id: l.itemId, received: l.received, rejected: l.rejected, reason: l.reason || null })),
    p_location_label: v.location || null,
    p_notes: v.notes || null,
  });
  if (error || !data) return { ok: false, error: describePurchaseError(error?.message ?? "") };
  revalidatePath(`/painel/compras/${v.orderId}`);
  revalidatePath("/painel/compras");
  revalidatePath("/painel/produtos");
  const row = data as { status: string; pending: number };
  return { ok: true, data: { status: row.status, pending: Number(row.pending) } };
}

export async function returnPurchaseAction(input: ReturnInput): Promise<PurchaseActionResult> {
  const parsed = returnSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const ctx = await resolveContext("purchases.manage");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const v = parsed.data;
  const { error } = await ctx.supabase.rpc("purchase_return", {
    p_tenant_id: ctx.tenantId,
    p_order_id: v.orderId,
    p_idempotency_key: v.idempotencyKey,
    p_items: [{ item_id: v.itemId, quantity: v.quantity, reason: v.reason || null }],
    p_notes: null,
  });
  if (error) return { ok: false, error: describePurchaseError(error.message) };
  revalidatePath(`/painel/compras/${v.orderId}`);
  revalidatePath("/painel/produtos");
  return { ok: true, data: undefined };
}

export async function closePurchaseOrderAction(orderId: string): Promise<PurchaseActionResult> {
  const ctx = await resolveContext("purchases.manage");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("purchase_order_close", { p_tenant_id: ctx.tenantId, p_order_id: orderId });
  if (error) return { ok: false, error: describePurchaseError(error.message) };
  revalidatePath(`/painel/compras/${orderId}`);
  revalidatePath("/painel/compras");
  return { ok: true, data: undefined };
}
