import "server-only";

import { lookupCep } from "@/lib/address/cep-lookup";
import { createSupabasePublicClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

/**
 * F-1a — entrega própria por região, lado do servidor. A conta (zona, preço, frete grátis, mínimo) é SEMPRE a do banco
 * (`own_delivery_quote`, supabase/migrations/20270102140000_own_delivery_zones.sql); a vitrine mostra o que ela devolve e o checkout cobra o que ela
 * devolve. O cliente nunca manda distância, zona nem preço que valham.
 */

export type OwnDeliveryQuote =
  /** O rascunho SQL ainda não está no banco: vale o comportamento anterior (preço fixo da modalidade, sem conferir o CEP). */
  | { status: "legacy" }
  | { status: "disabled" | "invalid_zip" | "out_of_area" }
  | {
      status: "ok";
      /** `zone`: zona por CEP/bairro (F-1a). `distance`: preço por distância para OUTRA cidade (F-1d, opção A). */
      source: "zone" | "distance";
      /** Nulo no preço por distância (não há zona cadastrada). */
      zoneId: string | null;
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
  source?: string;
  zoneId?: string | null;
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
  // Sem o rascunho da F-1d a resposta não traz `source`: é sempre zona, com `zoneId`.
  const source = q.source === "distance" ? "distance" : "zone";
  if (q.status === "ok" && q.zoneName !== undefined && (source === "distance" || q.zoneId)) {
    return {
      status: "ok",
      source,
      zoneId: source === "distance" ? null : (q.zoneId ?? null),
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
 * F-1a + F-1d — cache de CEP. O banco só confere bairro (zona) e cidade (preço por distância) com o que o SERVIDOR conhece do CEP,
 * nunca com o que o cliente digitou. Antes de cotar ou fechar, garante o cache: só consulta a fonte pública (BrasilAPI v2, sem chave,
 * tempo limite de 3 s) quando a loja usa bairro ou distância, o CEP não caiu em nenhuma faixa e o cache falta, passou de 90 dias ou
 * está sem coordenada há mais de um dia. Também garante o CEP da LOJA (origem da distância). Nunca lança: a falha da rede não derruba
 * o checkout; sem resposta da fonte o CEP simplesmente não casa por bairro nem por distância (fora da área, nunca um palpite).
 *
 * FONTE DAS COORDENADAS: BrasilAPI v2. LIMITE MEDIDO: a coordenada é a da CIDADE do CEP, não a do endereço.
 */
const SOURCE_TIMEOUT_MS = 3_000;

/** Consulta que falhou (CEP desconhecido, erro, tempo esgotado): não repete por 10 minutos, para não martelar a fonte. Limitado em tamanho. */
const failedLookups = new Map<string, number>();
const FAILED_TTL_MS = 10 * 60 * 1000;
const FAILED_MAX = 500;

function recentlyFailed(cep: string): boolean {
  const until = failedLookups.get(cep);
  if (until === undefined) return false;
  if (until <= Date.now()) {
    failedLookups.delete(cep);
    return false;
  }
  return true;
}

function rememberFailure(cep: string): void {
  if (failedLookups.size >= FAILED_MAX) failedLookups.delete(failedLookups.keys().next().value as string);
  failedLookups.set(cep, Date.now() + FAILED_TTL_MS);
}

type AdminClient = ReturnType<typeof createSupabaseServiceRoleClient>;

async function fetchIntoCache(admin: AdminClient, cep: string, withCoordinates: boolean): Promise<void> {
  if (recentlyFailed(cep)) return;
  const found = await lookupCep(cep, { timeoutMs: SOURCE_TIMEOUT_MS });
  if (!found) {
    rememberFailure(cep);
    return;
  }
  const row: Record<string, unknown> = { cep, state: found.state, city: found.city, neighborhood: found.neighborhood || null, fetched_at: new Date().toISOString() };
  if (withCoordinates) {
    row.latitude = found.point?.lat ?? null;
    row.longitude = found.point?.lng ?? null;
  }
  await admin.from("cep_lookup_cache").upsert(row);
}

export async function ensureCepLookup(tenantId: string, zip: string): Promise<void> {
  try {
    const admin = createSupabaseServiceRoleClient();
    // Sem o rascunho da F-1d (função ausente) o cache continua como na F-1a, sem colunas de coordenada.
    const origin = await admin.rpc("own_delivery_origin_zip_needed", { p_tenant_id: tenantId });
    const distanceDraft = !origin.error || !isMissingFunction(origin.error);
    const originZip = !origin.error && typeof origin.data === "string" ? origin.data : null;

    const { data, error } = await admin.rpc("own_delivery_cep_lookup_needed", { p_tenant_id: tenantId, p_zip: zip });
    const destinationNeeded = !error && data === true;

    await Promise.all([
      destinationNeeded ? fetchIntoCache(admin, zip, distanceDraft) : Promise.resolve(),
      originZip && !(destinationNeeded && originZip === zip) ? fetchIntoCache(admin, originZip, true) : Promise.resolve(),
    ]);
  } catch {
    // Melhor esforço: a cotação segue sem o cache.
  }
}
