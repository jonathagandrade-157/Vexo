"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  describeInventoryError,
  locationSchema,
  reserveSchema,
  transferSchema,
  writeOffSchema,
  type InventoryActionResult,
  type ReserveInput,
  type TransferInput,
  type WriteOffInput,
} from "./inventory-schema";

/**
 * Inventário (JON-187). Cliente de SESSÃO: as funções do banco conferem a
 * permissão com auth.uid(), a loja e a autoridade do ERP conectado. Cada
 * operação leva uma chave idempotente gerada na tela: repetir o envio não
 * repete o movimento.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Permission = "inventory.view" | "inventory.count" | "inventory.manage";

async function resolveContext(permission: Permission): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: permission });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  if (permission !== "inventory.view") {
    const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
    if (!billing.allowed) return { error: billing.message! };
  }
  return { supabase, tenantId: membership.tenant.id };
}

function validKey(key: string) {
  return typeof key === "string" && key.length >= 8 && key.length <= 120;
}

function done(): InventoryActionResult<{ duplicate: boolean }> {
  revalidatePath("/painel/estoque", "layout");
  return { ok: true, data: { duplicate: false } };
}

async function run(permission: Permission, fn: (ctx: { supabase: Supabase; tenantId: string }) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const ctx = await resolveContext(permission);
  if ("error" in ctx) return { ok: false as const, error: ctx.error };
  const { data, error } = await fn(ctx);
  if (error) return { ok: false as const, error: describeInventoryError(error.message) };
  const duplicate = (data as { status?: string } | null)?.status === "duplicate";
  const result = done();
  return duplicate ? { ok: true as const, data: { duplicate: true } } : result;
}

export async function saveLocationAction(name: string): Promise<InventoryActionResult<{ duplicate: boolean }>> {
  const parsed = locationSchema.safeParse({ name });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]!.message };
  return run("inventory.manage", ({ supabase, tenantId }) =>
    supabase.rpc("inventory_save_location", { p_tenant_id: tenantId, p_location_id: null, p_name: parsed.data.name, p_is_active: true }),
  );
}

export async function reserveAction(key: string, input: ReserveInput): Promise<InventoryActionResult<{ duplicate: boolean }>> {
  const parsed = reserveSchema.safeParse(input);
  if (!parsed.success || !validKey(key)) return { ok: false, error: parsed.success ? "Envio inválido." : parsed.error.issues[0]!.message };
  const v = parsed.data;
  return run("inventory.manage", ({ supabase, tenantId }) =>
    supabase.rpc("inventory_reserve", {
      p_tenant_id: tenantId,
      p_key: key,
      p_product_id: v.productId,
      p_variant_id: v.variantId,
      p_quantity: v.quantity,
      p_reason: v.reason,
      p_reference: v.reference || null,
    }),
  );
}

export async function closeReservationAction(key: string, reservationId: string, action: "release" | "consume"): Promise<InventoryActionResult<{ duplicate: boolean }>> {
  if (!validKey(key) || !["release", "consume"].includes(action)) return { ok: false, error: "Envio inválido." };
  return run("inventory.manage", ({ supabase, tenantId }) =>
    supabase.rpc("inventory_close_reservation", { p_tenant_id: tenantId, p_key: key, p_reservation_id: reservationId, p_action: action }),
  );
}

export async function writeOffAction(key: string, input: WriteOffInput): Promise<InventoryActionResult<{ duplicate: boolean }>> {
  const parsed = writeOffSchema.safeParse(input);
  if (!parsed.success || !validKey(key)) return { ok: false, error: parsed.success ? "Envio inválido." : parsed.error.issues[0]!.message };
  const v = parsed.data;
  return run("inventory.manage", ({ supabase, tenantId }) =>
    supabase.rpc("inventory_write_off", {
      p_tenant_id: tenantId,
      p_key: key,
      p_product_id: v.productId,
      p_variant_id: v.variantId,
      p_location_id: v.locationId,
      p_quantity: v.quantity,
      p_kind: v.kind,
      p_note: v.note,
    }),
  );
}

export async function transferAction(key: string, input: TransferInput): Promise<InventoryActionResult<{ duplicate: boolean }>> {
  const parsed = transferSchema.safeParse(input);
  if (!parsed.success || !validKey(key)) return { ok: false, error: parsed.success ? "Envio inválido." : parsed.error.issues[0]!.message };
  const v = parsed.data;
  return run("inventory.manage", ({ supabase, tenantId }) =>
    supabase.rpc("inventory_transfer", {
      p_tenant_id: tenantId,
      p_key: key,
      p_product_id: v.productId,
      p_variant_id: v.variantId,
      p_from: v.from,
      p_to: v.to,
      p_quantity: v.quantity,
      p_note: v.note || null,
    }),
  );
}

export async function startCountAction(locationId: string): Promise<InventoryActionResult<{ countId: string }>> {
  const ctx = await resolveContext("inventory.count");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("inventory_count_start", { p_tenant_id: ctx.tenantId, p_location_id: locationId, p_note: null });
  if (error) return { ok: false, error: describeInventoryError(error.message) };
  revalidatePath("/painel/estoque");
  return { ok: true, data: { countId: data as string } };
}

/** Leitura por código (leitor ou câmera digitando o código) soma 1; digitado define o total. */
export async function recordCountAction(
  countId: string,
  input: { code?: string; productId?: string; variantId?: string | null; quantity: number; mode: "set" | "add" },
): Promise<InventoryActionResult<{ label: string; counted: number }>> {
  const ctx = await resolveContext("inventory.count");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (!Number.isInteger(input.quantity) || input.quantity < 0 || input.quantity > 10_000_000) return { ok: false, error: "Quantidade inválida." };
  let productId = input.productId;
  let variantId = input.variantId ?? null;
  let label = "";
  if (input.code !== undefined) {
    const { data } = await ctx.supabase.rpc("inventory_lookup_code", { p_tenant_id: ctx.tenantId, p_code: input.code.slice(0, 64) });
    const rows = (data ?? []) as Array<{ product_id: string; variant_id: string | null; label: string }>;
    if (rows.length === 0) return { ok: false, error: "Código não encontrado no catálogo." };
    if (rows.length > 1) return { ok: false, error: "Código repetido em mais de um item. Corrija o cadastro." };
    productId = rows[0]!.product_id;
    variantId = rows[0]!.variant_id;
    label = rows[0]!.label;
  }
  if (!productId) return { ok: false, error: "Escolha o item." };
  const { data, error } = await ctx.supabase.rpc("inventory_count_record", {
    p_tenant_id: ctx.tenantId,
    p_count_id: countId,
    p_product_id: productId,
    p_variant_id: variantId,
    p_quantity: input.quantity,
    p_mode: input.mode,
  });
  if (error) return { ok: false, error: describeInventoryError(error.message) };
  revalidatePath(`/painel/estoque/contagem/${countId}`);
  return { ok: true, data: { label, counted: (data as { counted: number }).counted } };
}

export async function submitCountAction(countId: string): Promise<InventoryActionResult<{ divergences: number }>> {
  const ctx = await resolveContext("inventory.count");
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("inventory_count_submit", { p_tenant_id: ctx.tenantId, p_count_id: countId });
  if (error) return { ok: false, error: describeInventoryError(error.message) };
  revalidatePath("/painel/estoque", "layout");
  return { ok: true, data: { divergences: (data as { divergences: number }).divergences } };
}

export async function reviewCountAction(key: string, countId: string, approve: boolean): Promise<InventoryActionResult<{ duplicate: boolean }>> {
  if (!validKey(key)) return { ok: false, error: "Envio inválido." };
  return run("inventory.manage", ({ supabase, tenantId }) =>
    supabase.rpc("inventory_count_review", { p_tenant_id: tenantId, p_key: key, p_count_id: countId, p_approve: approve }),
  );
}
