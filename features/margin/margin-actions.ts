"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { describeMarginError, isMarginChannel, parseNonNegativeCents, parsePercentToBps } from "./margin-schema";

/**
 * Rentabilidade (JON-193). Cliente de SESSÃO: o banco confere
 * `margin.manage` com auth.uid() e a loja em cada função.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const PATH = "/painel/financeiro/margem";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context(): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "margin.manage" });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId: membership.tenant.id };
}

export async function saveFeeRuleAction(input: {
  channel: string;
  commission: string;
  fixedFee: string;
  shippingCost: string;
  withheld: boolean;
  refundOnReturn: boolean;
}): Promise<Result> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (!isMarginChannel(input.channel)) return { ok: false, error: "Canal inválido." };
  const bps = parsePercentToBps(input.commission);
  const fixed = parseNonNegativeCents(input.fixedFee);
  const shipping = parseNonNegativeCents(input.shippingCost);
  if (bps === null) return { ok: false, error: "Comissão deve ser um percentual entre 0% e 100% (ex.: 14 ou 14,5)." };
  if (fixed === null || shipping === null) return { ok: false, error: "Taxa fixa e frete devem ser valores em reais (ex.: 6,00)." };
  const { error } = await ctx.supabase.rpc("margin_save_fee_rule", {
    p_tenant_id: ctx.tenantId,
    p_channel: input.channel,
    p_commission_bps: bps,
    p_fixed_fee_cents: fixed,
    p_shipping_cost_cents: shipping,
    p_withheld: Boolean(input.withheld),
    p_refund_on_return: Boolean(input.refundOnReturn),
  });
  if (error) return { ok: false, error: describeMarginError(error.message) };
  revalidatePath(PATH);
  return { ok: true, data: undefined };
}

export async function setMissingCostAction(lineId: string, unitCost: string): Promise<Result<string>> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (!UUID.test(lineId)) return { ok: false, error: "Item inválido." };
  const cents = parseNonNegativeCents(unitCost);
  if (cents === null || !unitCost.trim()) return { ok: false, error: "Informe o custo unitário em reais (ex.: 45,00)." };
  const { data, error } = await ctx.supabase.rpc("margin_set_missing_cost", { p_tenant_id: ctx.tenantId, p_line_id: lineId, p_unit_cost_cents: cents });
  if (error) return { ok: false, error: describeMarginError(error.message) };
  revalidatePath(PATH);
  return { ok: true, data: (data as { status: string }).status === "already_set" ? "Este item já tinha custo; nada mudou." : "Custo informado." };
}

export async function backfillMarginsAction(from: string): Promise<Result<string>> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return { ok: false, error: "Data inválida." };
  const { data, error } = await ctx.supabase.rpc("margin_backfill", { p_tenant_id: ctx.tenantId, p_from: from });
  if (error) return { ok: false, error: describeMarginError(error.message) };
  revalidatePath(PATH);
  const captured = (data as { captured: number }).captured;
  return { ok: true, data: captured === 0 ? "Nenhuma venda anterior sem margem." : `${captured} venda(s) anteriores calculadas com custo e taxas de hoje.` };
}
