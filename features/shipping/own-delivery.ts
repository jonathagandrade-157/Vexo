import "server-only";

import { lookupCep } from "@/lib/address/cep-lookup";
import { createSupabasePublicClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

/**
 * F-1a — entrega própria por região, lado do servidor. A conta (zona, preço, frete grátis, mínimo) é SEMPRE a do banco
 * (`own_delivery_quote`, docs/drafts/own-delivery-zones.sql); a vitrine mostra o que ela devolve e o checkout cobra o que ela
 * devolve. O cliente nunca manda distância, zona nem preço que valham.
 */

export type OwnDeliveryQuote =
  /** O rascunho SQL ainda não está no banco: vale o comportamento anterior (preço fixo da modalidade, sem conferir o CEP). */
  | { status: "legacy" }
  | { status: "disabled" | "invalid_zip" | "out_of_area" }
  | {
      status: "ok";
      zoneId: string;
      zoneName: string;
      price: number;
      estimatedDays: number | null;
      free: boolean;
      missingForFree: number | null;
      minOrder: number | null;
      belowMinimum: boolean;
    };

interface QuoteJson {
  status?: string;
  zoneId?: string;
  zoneName?: string;
  price?: number | string;
  estimatedDays?: number | null;
  free?: boolean;
  missingForFree?: number | string | null;
  minOrder?: number | string | null;
  belowMinimum?: boolean;
}

const num = (v: number | string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

/** Função ausente no banco (PostgREST responde 404 / PGRST202; Postgres, 42883): o rascunho ainda não foi aplicado. */
function isMissingFunction(error: { code?: string; message?: string } | null): boolean {
  return Boolean(error) && (error!.code === "PGRST202" || error!.code === "42883" || /could not find the function|does not exist/i.test(error!.message ?? ""));
}

export async function quoteOwnDelivery(tenantId: string, zip: string, subtotal: number): Promise<OwnDeliveryQuote> {
  const { data, error } = await createSupabasePublicClient().rpc("own_delivery_quote", { p_tenant_id: tenantId, p_zip: zip, p_subtotal: subtotal });
  if (error) {
    if (isMissingFunction(error)) return { status: "legacy" };
    // Qualquer outra falha: não arrisca vender fora da área (sem resposta, a entrega própria não é oferecida).
    return { status: "disabled" };
  }
  const q = (data ?? {}) as QuoteJson;
  if (q.status === "ok" && q.zoneId && q.zoneName !== undefined) {
    return {
      status: "ok",
      zoneId: q.zoneId,
      zoneName: q.zoneName,
      price: Number(q.price ?? 0),
      estimatedDays: q.estimatedDays ?? null,
      free: Boolean(q.free),
      missingForFree: num(q.missingForFree),
      minOrder: num(q.minOrder),
      belowMinimum: Boolean(q.belowMinimum),
    };
  }
  if (q.status === "out_of_area" || q.status === "invalid_zip") return { status: q.status };
  return { status: "disabled" };
}

/**
 * Zona por BAIRRO: o banco só confere bairro com cidade/UF/bairro que o SERVIDOR conhece do CEP (nunca o que o cliente digitou).
 * Antes de cotar ou fechar, garante o cache: só consulta a fonte pública (BrasilAPI v2, sem chave) quando a loja tem zona por
 * bairro, o CEP não caiu em nenhuma faixa e o cache falta ou passou de 90 dias. Nunca lança: sem resposta da fonte, o CEP
 * simplesmente não casa por bairro (fora da área, nunca um palpite).
 */
export async function ensureCepLookup(tenantId: string, zip: string): Promise<void> {
  try {
    const admin = createSupabaseServiceRoleClient();
    const { data, error } = await admin.rpc("own_delivery_cep_lookup_needed", { p_tenant_id: tenantId, p_zip: zip });
    if (error || data !== true) return;
    const found = await lookupCep(zip);
    if (!found) return;
    await admin.from("cep_lookup_cache").upsert({ cep: zip, state: found.state, city: found.city, neighborhood: found.neighborhood || null, fetched_at: new Date().toISOString() });
  } catch {
    // Melhor esforço: a cotação segue sem o cache.
  }
}
