"use server";

import { searchCalculatorProducts, type CalculatorProduct } from "@/features/margin/calculator-data";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type CalculatorSearchResult = { ok: true; items: CalculatorProduct[] } | { ok: false; error: string };

/**
 * Busca de produto para a calculadora. Só leitura: a loja vem da sessão (nunca do cliente), exige `margin.view` e a RLS do
 * banco limita ao que a pessoa já pode ver. Não grava nada.
 */
export async function searchCalculatorProductsAction(query: string): Promise<CalculatorSearchResult> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership) return { ok: false, error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "margin.view" });
  if (!allowed) return { ok: false, error: "Você não tem permissão para ver a margem desta loja." };
  return { ok: true, items: await searchCalculatorProducts(membership.tenant.id, typeof query === "string" ? query : "") };
}
