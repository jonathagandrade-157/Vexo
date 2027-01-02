import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

/**
 * Se um cupom de frete grátis tem frete para zerar nesta loja.
 * - "disabled": a loja não calcula frete no checkout.
 * - "no_paid_option": o frete está ligado, mas todas as formas ativas custam
 *   zero (ou não há nenhuma) e não há transportadora conectada: o comprador
 *   veria que o cupom não vale.
 * - "ok": há uma forma ativa com preço ou frete calculado pela
 *   transportadora (conta como pago: o valor só se sabe no CEP).
 */
export type FreeShippingReadiness = "disabled" | "no_paid_option" | "ok";

export async function getFreeShippingReadiness(tenantId: string): Promise<FreeShippingReadiness> {
  const supabase = createSupabaseServiceRoleClient();
  const [settings, paidMethods, carrier] = await Promise.all([
    supabase.from("shipping_settings").select("enabled, origin_zip").eq("tenant_id", tenantId).maybeSingle<{ enabled: boolean; origin_zip: string | null }>(),
    supabase.from("shipping_methods").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "active").gt("price", 0),
    supabase
      .from("store_shipping_providers")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("provider", "melhor_envio")
      .eq("status", "connected"),
  ]);
  if (!settings.data?.enabled) return "disabled";
  if ((paidMethods.count ?? 0) > 0) return "ok";
  if ((carrier.count ?? 0) > 0 && settings.data.origin_zip) return "ok";
  return "no_paid_option";
}
