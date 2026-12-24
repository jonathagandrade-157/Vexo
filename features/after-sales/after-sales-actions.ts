"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { describeAfterSalesError, type AfterSalesResult } from "./after-sales-schema";

/**
 * Pós-venda (JON-188). Cliente de SESSÃO: o banco confere
 * `after_sales.operate` (e `after_sales.refund` para devolver dinheiro),
 * recalcula valores e aplica cada etapa uma única vez por chave.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context(): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "after_sales.operate" });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId: membership.tenant.id };
}

function validKey(key: unknown): key is string {
  return typeof key === "string" && key.length >= 8 && key.length <= 120;
}

function intOrZero(v: unknown) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 9999 ? n : -1;
}

export interface OpenCaseInput {
  saleId: string;
  kind: "exchange" | "return";
  reason: string;
  customerName?: string;
  items: Array<{ saleItemId: string; quantity: number }>;
  newItems: Array<{ productId: string; variantId: string | null; quantity: number }>;
}

export async function openCaseAction(key: string, input: OpenCaseInput): Promise<AfterSalesResult<{ caseId: string }>> {
  if (!validKey(key) || !UUID.test(input.saleId) || !["exchange", "return"].includes(input.kind)) return { ok: false, error: "Envio inválido." };
  const reason = input.reason?.trim() ?? "";
  if (!reason || reason.length > 300) return { ok: false, error: "Informe o motivo (até 300 caracteres)." };
  const items = input.items.filter((i) => i.quantity > 0);
  if (items.length === 0) return { ok: false, error: "Escolha ao menos uma peça que volta." };
  if (items.some((i) => !UUID.test(i.saleItemId) || intOrZero(i.quantity) < 1)) return { ok: false, error: "Quantidade inválida." };
  const newItems = input.kind === "exchange" ? input.newItems.filter((i) => i.quantity > 0) : [];
  if (input.kind === "exchange" && newItems.length === 0) return { ok: false, error: "Escolha a peça que o cliente vai levar." };
  if (newItems.some((i) => !UUID.test(i.productId) || (i.variantId !== null && !UUID.test(i.variantId)) || intOrZero(i.quantity) < 1)) return { ok: false, error: "Peça nova inválida." };

  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("after_sales_open_case", {
    p_tenant_id: ctx.tenantId,
    p_key: key,
    p_sale_id: input.saleId,
    p_kind: input.kind,
    p_reason: reason,
    p_customer_name: input.customerName?.trim().slice(0, 200) || null,
    p_items: items.map((i) => ({ sale_item_id: i.saleItemId, quantity: i.quantity })),
    p_new_items: newItems.map((i) => ({ product_id: i.productId, variant_id: i.variantId, quantity: i.quantity })),
  });
  if (error) return { ok: false, error: describeAfterSalesError(error.message) };
  revalidatePath("/painel/pdv", "layout");
  return { ok: true, data: { caseId: (data as { case_id: string }).case_id } };
}

export async function settleCaseAction(key: string, caseId: string, method: "cash" | "pix" | "card" | "store_credit"): Promise<AfterSalesResult<{ storeCreditCode: string | null; duplicate: boolean }>> {
  if (!validKey(key) || !UUID.test(caseId) || !["cash", "pix", "card", "store_credit"].includes(method)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("after_sales_settle", { p_tenant_id: ctx.tenantId, p_case_id: caseId, p_key: key, p_method: method });
  if (error) return { ok: false, error: describeAfterSalesError(error.message) };
  revalidatePath("/painel/pdv", "layout");
  const r = data as { status_code: string; store_credit_code: string | null };
  return { ok: true, data: { storeCreditCode: r.store_credit_code ?? null, duplicate: r.status_code === "duplicate" } };
}

export async function receiveCaseAction(key: string, caseId: string, items: Array<{ caseItemId: string; quantity: number }>): Promise<AfterSalesResult> {
  if (!validKey(key) || !UUID.test(caseId) || items.some((i) => !UUID.test(i.caseItemId) || intOrZero(i.quantity) < 0)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("after_sales_receive", {
    p_tenant_id: ctx.tenantId,
    p_case_id: caseId,
    p_key: key,
    p_items: items.map((i) => ({ case_item_id: i.caseItemId, quantity: i.quantity })),
  });
  if (error) return { ok: false, error: describeAfterSalesError(error.message) };
  revalidatePath("/painel/pdv", "layout");
  return { ok: true, data: undefined };
}

export async function inspectCaseAction(
  key: string,
  caseId: string,
  locationId: string | null,
  items: Array<{ caseItemId: string; apt: number; damaged: number; note: string }>,
): Promise<AfterSalesResult<{ restocked: number; damaged: number }>> {
  if (!validKey(key) || !UUID.test(caseId) || (locationId !== null && !UUID.test(locationId))) return { ok: false, error: "Envio inválido." };
  if (items.some((i) => !UUID.test(i.caseItemId) || intOrZero(i.apt) < 0 || intOrZero(i.damaged) < 0 || i.note.length > 500)) return { ok: false, error: "Quantidade inválida." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("after_sales_inspect", {
    p_tenant_id: ctx.tenantId,
    p_case_id: caseId,
    p_key: key,
    p_location_id: locationId,
    p_items: items.map((i) => ({ case_item_id: i.caseItemId, apt: i.apt, damaged: i.damaged, note: i.note.trim() || null })),
  });
  if (error) return { ok: false, error: describeAfterSalesError(error.message) };
  revalidatePath("/painel/pdv", "layout");
  const r = data as { restocked: number; damaged: number };
  return { ok: true, data: { restocked: r.restocked, damaged: r.damaged } };
}
