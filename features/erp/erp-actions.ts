"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { describeErpError, erpModeChangeSchema, type ErpActionResult, type ErpDivergence, type ErpModeChangeInput, type ErpPreview } from "./erp-schema";

/**
 * Troca de modo ERP. Cliente de SESSÃO: as funções do banco conferem
 * `erp.manage` com auth.uid() e a loja; a prévia e a troca recalculam as
 * divergências no banco (o que a tela mostrou não é confiável).
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

async function resolveContext(): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "erp.manage" });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId: membership.tenant.id };
}

type DivergenceRow = {
  inventory_id: string;
  product_id: string;
  variant_id: string | null;
  vexo_quantity: number;
  erp_quantity: number | null;
  pending_delta: number;
  reason: ErpDivergence["reason"];
};

async function labelDivergences(supabase: Supabase, tenantId: string, rows: DivergenceRow[]): Promise<ErpDivergence[]> {
  const productIds = [...new Set(rows.map((r) => r.product_id))];
  const variantIds = rows.map((r) => r.variant_id).filter((v): v is string => Boolean(v));
  const [{ data: products }, { data: variants }] = await Promise.all([
    productIds.length ? supabase.from("products").select("id, name").eq("tenant_id", tenantId).in("id", productIds) : Promise.resolve({ data: [] }),
    variantIds.length ? supabase.from("product_variants").select("id, sku").eq("tenant_id", tenantId).in("id", variantIds) : Promise.resolve({ data: [] }),
  ]);
  const names = new Map((products ?? []).map((p) => [p.id as string, p.name as string]));
  const skus = new Map((variants ?? []).map((v) => [v.id as string, v.sku as string | null]));
  return rows.map((r) => {
    const sku = r.variant_id ? skus.get(r.variant_id) : null;
    return {
      inventoryId: r.inventory_id,
      productId: r.product_id,
      variantId: r.variant_id,
      label: [names.get(r.product_id) ?? "Produto", sku].filter(Boolean).join(" · "),
      vexoQuantity: r.vexo_quantity,
      erpQuantity: r.erp_quantity,
      pendingDelta: r.pending_delta,
      reason: r.reason,
    };
  });
}

export async function previewErpModeChangeAction(input: ErpModeChangeInput): Promise<ErpActionResult<ErpPreview>> {
  const parsed = erpModeChangeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const ctx = await resolveContext();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("erp_preview_mode_change", {
    p_tenant_id: ctx.tenantId,
    p_mode: parsed.data.mode,
    p_authorities: parsed.data.authorities,
  });
  if (error || !data) return { ok: false, error: describeErpError(error?.message ?? "") };
  const row = data as { stock_authority_changes: boolean; divergences: DivergenceRow[] };
  return {
    ok: true,
    data: { stockAuthorityChanges: row.stock_authority_changes, divergences: await labelDivergences(ctx.supabase, ctx.tenantId, row.divergences ?? []) },
  };
}

export async function changeErpModeAction(input: ErpModeChangeInput): Promise<ErpActionResult<{ divergences: number }>> {
  const parsed = erpModeChangeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const ctx = await resolveContext();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("erp_change_mode", {
    p_tenant_id: ctx.tenantId,
    p_mode: parsed.data.mode,
    p_authorities: parsed.data.authorities,
    p_erp_name: parsed.data.mode === "connected" ? (parsed.data.erpName ?? null) : null,
    p_resolution: parsed.data.resolution ?? null,
  });
  if (error) return { ok: false, error: describeErpError(error.message) };
  revalidatePath("/painel/configuracoes/erp");
  revalidatePath("/painel/produtos");
  return { ok: true, data: { divergences: Number((data as { divergences?: number } | null)?.divergences ?? 0) } };
}
