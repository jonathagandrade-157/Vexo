"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { describeFulfillmentError, describeScan } from "./fulfillment-schema";

/**
 * Expedição (JON-191). Cliente de SESSÃO; o banco confere
 * `fulfillment.operate`. Toda confirmação leva uma chave: repetir o envio
 * (duplo clique, rede instável) não despacha nem retira duas vezes.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validKey(key: unknown): key is string {
  return typeof key === "string" && key.length >= 8 && key.length <= 120;
}

async function context(): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "fulfillment.operate" });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId: membership.tenant.id };
}

function done(fulfillmentId?: string) {
  revalidatePath("/painel/expedicao");
  if (fulfillmentId) revalidatePath(`/painel/expedicao/${fulfillmentId}`);
}

async function call(name: string, args: Record<string, unknown>, fulfillmentId?: string): Promise<Result<Record<string, unknown>>> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc(name, { p_tenant_id: ctx.tenantId, ...args });
  if (error) return { ok: false, error: describeFulfillmentError(error.message) };
  done(fulfillmentId);
  return { ok: true, data: (data ?? {}) as Record<string, unknown> };
}

export async function openFulfillmentAction(sourceType: string, sourceId: string): Promise<Result<{ id: string }>> {
  if (!["site_order", "channel_order"].includes(sourceType) || !UUID.test(sourceId)) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_open", { p_source_type: sourceType, p_source_id: sourceId });
  return r.ok ? { ok: true, data: { id: String(r.data.fulfillment_id) } } : r;
}

export async function newPackageAction(key: string, fulfillmentId: string, method: string): Promise<Result> {
  if (!validKey(key) || !UUID.test(fulfillmentId) || !["shipping", "pickup"].includes(method)) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_new_package", { p_fulfillment_id: fulfillmentId, p_method: method, p_key: key }, fulfillmentId);
  return r.ok ? { ok: true, data: undefined } : r;
}

export async function scanAction(key: string, fulfillmentId: string, packageId: string, code: string): Promise<Result<{ ok: boolean; text: string }>> {
  if (!validKey(key) || !UUID.test(packageId) || !code.trim() || code.length > 120) return { ok: false, error: "Leia um código." };
  const r = await call("fulfillment_scan", { p_package_id: packageId, p_code: code.trim(), p_key: key }, fulfillmentId);
  return r.ok ? { ok: true, data: describeScan(r.data as Parameters<typeof describeScan>[0]) } : r;
}

export async function removeItemAction(key: string, fulfillmentId: string, packageId: string, lineId: string): Promise<Result> {
  if (!validKey(key) || !UUID.test(packageId) || !UUID.test(lineId)) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_remove_item", { p_package_id: packageId, p_line_id: lineId, p_key: key }, fulfillmentId);
  return r.ok ? { ok: true, data: undefined } : r;
}

export async function packAction(key: string, fulfillmentId: string, packageId: string): Promise<Result> {
  if (!validKey(key) || !UUID.test(packageId)) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_pack", { p_package_id: packageId, p_key: key }, fulfillmentId);
  return r.ok ? { ok: true, data: undefined } : r;
}

export async function labelAction(fulfillmentId: string, packageId: string, carrier: string, tracking: string): Promise<Result> {
  if (!UUID.test(packageId) || carrier.length > 60 || tracking.length > 40) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_label", { p_package_id: packageId, p_carrier: carrier, p_tracking: tracking }, fulfillmentId);
  return r.ok ? { ok: true, data: undefined } : r;
}

export async function shipAction(key: string, fulfillmentId: string, packageId: string): Promise<Result<{ duplicate: boolean }>> {
  if (!validKey(key) || !UUID.test(packageId)) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_ship", { p_package_id: packageId, p_key: key }, fulfillmentId);
  return r.ok ? { ok: true, data: { duplicate: r.data.status_code === "duplicate" } } : r;
}

export async function pickupAction(key: string, fulfillmentId: string, packageId: string, code: string, person: string): Promise<Result<{ duplicate: boolean }>> {
  if (!validKey(key) || !UUID.test(packageId) || code.length > 12 || person.length > 120) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_pickup", { p_package_id: packageId, p_key: key, p_pickup_code: code.trim(), p_person: person }, fulfillmentId);
  if (!r.ok) return r;
  if (r.data.status_code === "error") return { ok: false, error: describeScan(r.data as Parameters<typeof describeScan>[0]).text };
  return { ok: true, data: { duplicate: r.data.status_code === "duplicate" } };
}

export async function deliveredAction(key: string, fulfillmentId: string, packageId: string): Promise<Result> {
  if (!validKey(key) || !UUID.test(packageId)) return { ok: false, error: "Envio inválido." };
  const r = await call("fulfillment_mark_delivered", { p_package_id: packageId, p_key: key }, fulfillmentId);
  return r.ok ? { ok: true, data: undefined } : r;
}
