import "server-only";

import { createSupabasePublicClient } from "@/lib/supabase/server";
import { quoteOwnDelivery } from "@/features/shipping/own-delivery";
import type { OwnDeliveryNotice, ShippingMethodType, ShippingProvider, ShippingQuoteOption, ShippingQuoteResult } from "./provider";

/**
 * Única implementação real desta etapa — preço fixo por modalidade,
 * configurado pelo lojista em `shipping_methods` (prompt §6: "custo
 * fixo"). Não varia por CEP/peso (isso fica para um provedor de
 * transportadora real, fora do escopo aqui). Lê via `anon` client — as
 * mesmas policies RLS que o storefront já usa (Etapa 12 migration 046),
 * nunca um valor calculado no cliente.
 *
 * A query já não filtra por `type`, então retirada na loja (`pickup`) e
 * entrega própria (`own_delivery`) — D3.1 — fluem por aqui automaticamente,
 * junto com `flat_rate`, sem nenhum provedor novo.
 */
export function createFlatRateProvider(): ShippingProvider {
  return {
    type: "flat_rate",
    async getQuote(tenantId, destinationZip, _cartId, context): Promise<ShippingQuoteResult> {
      const supabase = createSupabasePublicClient();

      const { data: settings } = await supabase
        .from("shipping_settings")
        .select("enabled")
        .eq("tenant_id", tenantId)
        .maybeSingle();

      if (!settings?.enabled) {
        return { status: "disabled" };
      }

      const { data: methods } = await supabase
        .from("shipping_methods")
        .select("id, name, price, estimated_days, type")
        .eq("tenant_id", tenantId)
        .eq("status", "active")
        .order("sort_order", { ascending: true })
        .order("price", { ascending: true });

      if (!methods || methods.length === 0) {
        return { status: "unavailable" };
      }

      const options: ShippingQuoteOption[] = [];
      let ownDelivery: OwnDeliveryNotice | undefined;

      for (const m of methods) {
        const base: ShippingQuoteOption = {
          id: m.id,
          name: m.name,
          price: m.price,
          estimatedDays: m.estimated_days,
          type: m.type as ShippingMethodType,
        };
        if (m.type !== "own_delivery") {
          options.push(base);
          continue;
        }
        // F-1a — a entrega própria só existe dentro da área atendida, com o preço da zona calculado pelo banco.
        const zone = await quoteOwnDelivery(tenantId, destinationZip, context?.subtotal ?? 0);
        if (zone.status === "legacy") {
          options.push(base);
        } else if (zone.status === "ok") {
          if (zone.belowMinimum) ownDelivery = { kind: "below_minimum", minOrder: zone.minOrder ?? 0 };
          else options.push({ ...base, price: zone.price, estimatedDays: zone.estimatedDays ?? m.estimated_days, zoneName: zone.zoneName, free: zone.free, missingForFree: zone.missingForFree });
        } else if (zone.status === "out_of_area") {
          ownDelivery = { kind: "out_of_area" };
        }
        // `disabled` (chave do plano desligada) e CEP inválido: a modalidade simplesmente não aparece.
      }

      if (options.length === 0) {
        return ownDelivery ? { status: "unavailable", ownDelivery } : { status: "unavailable" };
      }
      return ownDelivery ? { status: "ok", options, ownDelivery } : { status: "ok", options };
    },
  };
}
