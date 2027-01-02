import "server-only";

import { isPaymentGatewayConnected } from "@/features/payments/checkout";
import type { PublicTenant } from "@/features/storefront/resolve-tenant";
import { createSupabasePublicClient } from "@/lib/supabase/server";

import { buildPurchaseInfo, type PurchaseInfo } from "./purchase-info-logic";

/**
 * Frete ligado no checkout (`shipping_settings.enabled`), a mesma
 * condição de `createFlatRateProvider` para responder "disabled". Usado
 * pelo resumo do checkout para dizer "A combinar com a loja" já antes do
 * CEP, em vez de prometer frete grátis.
 */
export async function isStorefrontShippingEnabled(tenantId: string): Promise<boolean> {
  const { data } = await createSupabasePublicClient().from("shipping_settings").select("enabled").eq("tenant_id", tenantId).maybeSingle();
  return Boolean(data?.enabled);
}

/**
 * JON-222 ordem visual 1 — lê o que a página do produto mostra em
 * "Entrega e pagamento": as mesmas tabelas públicas que o checkout usa
 * (`shipping_settings`, `shipping_methods` ativas) e a mesma checagem de
 * Mercado Pago conectado. Leituras independentes, em paralelo.
 */
export async function getStorefrontPurchaseInfo(tenant: Pick<PublicTenant, "id" | "checkout_mode" | "whatsapp_phone">): Promise<PurchaseInfo> {
  const supabase = createSupabasePublicClient();
  const [{ data: settings }, { data: methods }, gatewayConnected, zonesEnabled] = await Promise.all([
    supabase.from("shipping_settings").select("enabled").eq("tenant_id", tenant.id).maybeSingle(),
    supabase
      .from("shipping_methods")
      .select("name, price, estimated_days, type")
      .eq("tenant_id", tenant.id)
      .eq("status", "active")
      .order("sort_order", { ascending: true })
      .order("price", { ascending: true }),
    isPaymentGatewayConnected(tenant.id),
    // F-1a — com as zonas ligadas no plano, o preço da entrega própria depende do CEP (função ausente = falso: preço fixo de antes).
    supabase.rpc("own_delivery_zones_enabled", { p_tenant_id: tenant.id }).then(({ data, error }) => !error && data === true),
  ]);

  return buildPurchaseInfo({
    shippingEnabled: Boolean(settings?.enabled),
    shippingMethods: (methods ?? []).map((m) => ({ type: m.type, name: m.name, price: Number(m.price), estimatedDays: m.estimated_days, byRegion: zonesEnabled && m.type === "own_delivery" })),
    checkoutMode: tenant.checkout_mode,
    gatewayConnected,
    whatsappPhone: tenant.whatsapp_phone,
  });
}
