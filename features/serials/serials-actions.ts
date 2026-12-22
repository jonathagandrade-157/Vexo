"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { describeSerialError, isUuid, parseSerialList, parseWarrantyMonths, WARRANTY_RESOLUTIONS, type WarrantyResolution } from "./serials-schema";

/**
 * JON-196. Cliente de SESSÃO: o banco confere permissão e loja com
 * auth.uid() em cada função; a checagem aqui só antecipa a mensagem.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const PATH = "/painel/estoque/series";

async function context(anyOf: string[]): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const tenantId = membership.tenant.id;
  const checks = await Promise.all(anyOf.map((key) => supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: key })));
  if (!checks.some((c) => c.data === true)) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, tenantId);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId };
}

const fail = (message: string | undefined): { ok: false; error: string } => ({ ok: false, error: describeSerialError(message) });

export async function configureSerialProductAction(input: { productId: string; track: boolean; warrantyMonths: string | number }): Promise<Result> {
  if (!isUuid(input.productId)) return { ok: false, error: "Produto inválido." };
  const months = parseWarrantyMonths(input.warrantyMonths);
  if (months === null) return { ok: false, error: "Garantia em meses: de 0 a 120." };
  const ctx = await context(["serials.manage"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("serial_configure_product", {
    p_tenant_id: ctx.tenantId,
    p_product_id: input.productId,
    p_track: input.track,
    p_warranty_months: months,
  });
  if (error) return fail(error.message);
  revalidatePath(PATH);
  revalidatePath(`${PATH}/configurar`);
  return { ok: true, data: undefined };
}

export async function registerSerialsAction(input: { idempotencyKey: string; productId: string; variantId: string | null; text: string }): Promise<Result<{ registered: number }>> {
  if (!isUuid(input.productId) || (input.variantId !== null && !isUuid(input.variantId)) || !isUuid(input.idempotencyKey)) return { ok: false, error: "Escolha o produto." };
  const parsed = parseSerialList(input.text);
  if (parsed.error) return { ok: false, error: parsed.error };
  const ctx = await context(["serials.manage"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("serial_register", {
    p_tenant_id: ctx.tenantId,
    p_idempotency_key: `serials:${input.idempotencyKey}`,
    p_product_id: input.productId,
    p_variant_id: input.variantId,
    p_serials: parsed.serials,
    p_purchase_order_id: null,
    p_note: null,
  });
  if (error) return fail(error.message);
  revalidatePath(`${PATH}/configurar`);
  return { ok: true, data: { registered: Number((data as { registered: number }).registered) } };
}

export async function assignPendingSerialsAction(input: { sourceType: "pos_sale" | "site_order"; sourceId: string; itemId: string; serials: string[] }): Promise<Result<{ assigned: number }>> {
  if (!["pos_sale", "site_order"].includes(input.sourceType) || !isUuid(input.sourceId) || !isUuid(input.itemId)) return { ok: false, error: "Venda inválida." };
  const serials = input.serials.map((s) => s.trim()).filter(Boolean);
  if (serials.length === 0 || serials.some((s) => s.length < 3 || s.length > 80)) return { ok: false, error: "Informe os números de série." };
  const ctx = await context(["serials.manage", "pos.operate"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("serial_assign_sale", {
    p_tenant_id: ctx.tenantId,
    p_source_type: input.sourceType,
    p_source_id: input.sourceId,
    p_items: [{ item_id: input.itemId, serials }],
  });
  if (error) return fail(error.message);
  revalidatePath(PATH);
  return { ok: true, data: { assigned: Number((data as { assigned: number }).assigned) } };
}

export async function openWarrantyAction(input: { idempotencyKey: string; serialId: string; complaint: string }): Promise<Result<{ claimId: string; code: string; withinWarranty: boolean }>> {
  if (!isUuid(input.serialId) || !isUuid(input.idempotencyKey)) return { ok: false, error: "Unidade inválida." };
  const complaint = input.complaint.trim();
  if (complaint.length < 3 || complaint.length > 1000) return { ok: false, error: "Descreva o problema relatado pelo cliente." };
  const ctx = await context(["warranty.operate"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("warranty_open", {
    p_tenant_id: ctx.tenantId,
    p_idempotency_key: `warranty:${input.idempotencyKey}`,
    p_serial_id: input.serialId,
    p_complaint: complaint,
  });
  if (error) return fail(error.message);
  const r = data as { claim_id: string; code: string; within_warranty: boolean };
  revalidatePath(PATH);
  return { ok: true, data: { claimId: r.claim_id, code: r.code, withinWarranty: r.within_warranty } };
}

export async function diagnoseWarrantyAction(input: { claimId: string; diagnosis: string }): Promise<Result> {
  if (!isUuid(input.claimId)) return { ok: false, error: "Atendimento inválido." };
  const diagnosis = input.diagnosis.trim();
  if (diagnosis.length < 3 || diagnosis.length > 2000) return { ok: false, error: "Descreva o diagnóstico." };
  const ctx = await context(["warranty.operate"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("warranty_diagnose", { p_tenant_id: ctx.tenantId, p_claim_id: input.claimId, p_diagnosis: diagnosis });
  if (error) return fail(error.message);
  revalidatePath(PATH);
  return { ok: true, data: undefined };
}

export async function resolveWarrantyAction(input: { claimId: string; resolution: string; replacementSerial: string; note: string }): Promise<Result<{ replacement: string | null }>> {
  if (!isUuid(input.claimId)) return { ok: false, error: "Atendimento inválido." };
  if (!WARRANTY_RESOLUTIONS.includes(input.resolution as WarrantyResolution)) return { ok: false, error: "Escolha a resolução." };
  const replacement = input.replacementSerial.trim();
  if (input.resolution === "replaced" && replacement.length < 3) return { ok: false, error: "Leia ou digite o número de série da unidade nova." };
  if (input.resolution === "rejected" && input.note.trim().length < 3) return { ok: false, error: "Explique o motivo da recusa." };
  const ctx = await context(["warranty.operate"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("warranty_resolve", {
    p_tenant_id: ctx.tenantId,
    p_claim_id: input.claimId,
    p_resolution: input.resolution,
    p_replacement_serial: input.resolution === "replaced" ? replacement : null,
    p_note: input.note.trim() || null,
  });
  if (error) return fail(error.message);
  revalidatePath(PATH);
  return { ok: true, data: { replacement: ((data as { replacement: string | null }).replacement ?? null) as string | null } };
}

export async function restockSerialAction(input: { serialId: string }): Promise<Result> {
  if (!isUuid(input.serialId)) return { ok: false, error: "Unidade inválida." };
  const ctx = await context(["serials.manage"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("serial_restock", { p_tenant_id: ctx.tenantId, p_serial_id: input.serialId, p_note: "Devolução registrada no pós-venda" });
  if (error) return fail(error.message);
  revalidatePath(PATH);
  return { ok: true, data: undefined };
}

export async function returnToSupplierAction(input: { serialId: string; note: string }): Promise<Result> {
  if (!isUuid(input.serialId)) return { ok: false, error: "Unidade inválida." };
  const ctx = await context(["serials.manage"]);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("serial_return_supplier", { p_tenant_id: ctx.tenantId, p_serial_id: input.serialId, p_note: input.note.trim() || null });
  if (error) return fail(error.message);
  revalidatePath(PATH);
  return { ok: true, data: undefined };
}

