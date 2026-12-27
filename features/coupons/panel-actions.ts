"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { likePattern, searchNormalize } from "@/features/storefront/listing-page";

import { couponFormSchema, couponLimitsSchema, firstFieldErrors } from "./coupon-rules";

export type CouponPanelResult = { ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string> };

/** Erros do banco em texto para o lojista. A permissão e o plano são conferidos nas funções do banco. */
function friendlyPanelError(error: { code?: string; message?: string }): string {
  const message = error.message ?? "";
  if (error.code === "23505") return "Já existe um cupom com esse código.";
  if (message.includes("coupon_limit_below_uses")) return "O limite total não pode ficar abaixo dos usos já feitos.";
  if (message.includes("not included in the current plan")) return "Cupons não estão incluídos no seu plano.";
  if (error.code === "42501") return "Sua função não pode alterar cupons.";
  if (error.code === "23514") return "Confira as datas: o fim precisa ser depois do início.";
  return "Não foi possível salvar o cupom. Tente de novo.";
}

const couponIdSchema = z.string().uuid();

async function context() {
  const membership = await getCurrentMembership();
  if (!membership) return null;
  return { tenantId: membership.tenant.id, supabase: await createSupabaseServerClient() };
}

export async function createCouponAction(input: Record<string, string>): Promise<CouponPanelResult> {
  const parsed = couponFormSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Confira os campos destacados.", fieldErrors: firstFieldErrors(parsed.error) };
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Sessão expirada. Entre de novo." };
  const v = parsed.data;
  const { error } = await ctx.supabase.rpc("coupon_create", {
    p_tenant_id: ctx.tenantId,
    p_code: v.code,
    p_kind: v.kind,
    p_percent_off: v.percentOff,
    p_amount_off: v.amountOff,
    p_min_subtotal: v.minSubtotal,
    p_starts_local: v.startsLocal,
    p_ends_local: v.endsLocal,
    p_usage_limit: v.usageLimit,
    p_per_customer_limit: v.perCustomerLimit,
  });
  if (error) return { ok: false, error: friendlyPanelError(error) };
  revalidatePath("/painel/cupons");
  return { ok: true };
}

export async function updateCouponLimitsAction(couponId: string, input: Record<string, string>): Promise<CouponPanelResult> {
  const parsed = couponLimitsSchema.safeParse(input);
  if (!couponIdSchema.safeParse(couponId).success) return { ok: false, error: "Cupom não encontrado." };
  if (!parsed.success) return { ok: false, error: "Confira os campos destacados.", fieldErrors: firstFieldErrors(parsed.error) };
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Sessão expirada. Entre de novo." };
  const { error } = await ctx.supabase.rpc("coupon_update_limits", {
    p_tenant_id: ctx.tenantId,
    p_coupon_id: couponId,
    p_usage_limit: parsed.data.usageLimit,
    p_per_customer_limit: parsed.data.perCustomerLimit,
    p_ends_local: parsed.data.endsLocal,
  });
  if (error) return { ok: false, error: friendlyPanelError(error) };
  revalidatePath("/painel/cupons");
  return { ok: true };
}

export async function setCouponStatusAction(couponId: string, status: "active" | "paused"): Promise<CouponPanelResult> {
  if (!couponIdSchema.safeParse(couponId).success || (status !== "active" && status !== "paused")) return { ok: false, error: "Cupom não encontrado." };
  const ctx = await context();
  if (!ctx) return { ok: false, error: "Sessão expirada. Entre de novo." };
  const { error } = await ctx.supabase.rpc("coupon_set_status", { p_tenant_id: ctx.tenantId, p_coupon_id: couponId, p_status: status });
  if (error) return { ok: false, error: friendlyPanelError(error) };
  revalidatePath("/painel/cupons");
  return { ok: true };
}

const targetSearchSchema = z.object({ kind: z.enum(["product", "category"]), query: z.string().trim().min(1).max(80) });

/**
 * Busca de destino para o "Link do cupom". Produto: nome sem diferença de
 * acento e de caixa (products.search_name), só ativos com slug. Categoria:
 * nome sem diferença de caixa, só ativas. 20 resultados por nome. A lista
 * inicial da página traz só os primeiros; a busca alcança o resto. RLS de
 * products e categories limita à loja do lojista.
 */
export async function searchCouponLinkTargetsAction(kind: "product" | "category", query: string): Promise<{ name: string; slug: string }[]> {
  const parsed = targetSearchSchema.safeParse({ kind, query });
  if (!parsed.success) return [];
  const ctx = await context();
  if (!ctx) return [];
  const { data } =
    parsed.data.kind === "product"
      ? await ctx.supabase
          .from("products")
          .select("name, slug")
          .eq("tenant_id", ctx.tenantId)
          .eq("status", "active")
          .not("slug", "is", null)
          .ilike("search_name", likePattern(searchNormalize(parsed.data.query)))
          .order("name")
          .limit(20)
      : await ctx.supabase
          .from("categories")
          .select("name, slug")
          .eq("tenant_id", ctx.tenantId)
          .eq("status", "active")
          .ilike("name", likePattern(parsed.data.query))
          .order("name")
          .limit(20);
  return (data ?? []).filter((row): row is { name: string; slug: string } => typeof row.slug === "string" && row.slug !== "");
}
