import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { FALLBACK_DISTANCE_LIMITS, configFromDraft, draftFromPayload, type DistancePayload, type DraftDistance } from "./distance-draft";
import type { PlatformDistanceLimits, RoundingStep } from "./distance-pricing";
import type { DistanceActionState } from "./distance-state";

/**
 * F-1d — único caminho de gravação do preço por distância: o RPC `save_own_delivery_distance`, chamado com a SESSÃO de quem salva
 * (lojista ou MASTER). O banco confere a permissão, os tetos da plataforma, o motivo do MASTER e grava a auditoria (sem dado de cliente).
 */

const RPC_MESSAGES: { match: RegExp; message: string }[] = [
  { match: /reason required/i, message: "Informe o motivo da alteração (mínimo de 5 caracteres)." },
  { match: /feature disabled/i, message: "O preço por distância não está disponível no plano desta loja." },
  { match: /store address required/i, message: "Cadastre o endereço da loja (CEP, cidade e UF) em Configurações antes de ligar o preço por distância." },
  { match: /radius above limit/i, message: "O raio máximo passa do limite da plataforma." },
  { match: /route factor/i, message: "O fator de rota está fora da faixa permitida pela plataforma." },
  { match: /invalid distance/i, message: "A configuração do preço por distância é inválida. Confira os campos." },
];

interface RawConfig {
  enabled: boolean;
  baseKm: number | string;
  basePrice: number | string;
  perKmPrice: number | string;
  maxRadiusKm: number | string;
  routeFactor: number | string;
  rounding: number;
  minPrice: number | string | null;
  maxPrice: number | string | null;
  estimatedDays: number | null;
}

const n = (v: number | string | null | undefined) => (v === null || v === undefined ? null : Number(v));

export function payloadFromRaw(raw: RawConfig): DistancePayload {
  return {
    enabled: raw.enabled,
    baseKm: Number(raw.baseKm),
    basePrice: Number(raw.basePrice),
    perKmPrice: Number(raw.perKmPrice),
    maxRadiusKm: Number(raw.maxRadiusKm),
    routeFactor: Number(raw.routeFactor),
    rounding: (raw.rounding === 50 || raw.rounding === 100 ? raw.rounding : 0) as RoundingStep,
    minPrice: n(raw.minPrice),
    maxPrice: n(raw.maxPrice),
    estimatedDays: raw.estimatedDays ?? null,
  };
}

export async function saveDistanceWithSession(supabase: SupabaseClient, tenantId: string, draft: DraftDistance, reason: string | null): Promise<DistanceActionState> {
  const limits = (await readDistanceLimits(supabase)) ?? FALLBACK_DISTANCE_LIMITS;
  const { payload, issues } = configFromDraft(draft, limits);
  if (!payload) return { status: "error", message: "Corrija os campos destacados.", issues };

  const { data, error } = await supabase.rpc("save_own_delivery_distance", { p_tenant_id: tenantId, p_config: payload, p_reason: reason });
  if (error) {
    if (error.code === "42501") return { status: "error", message: "Você não tem permissão para alterar o preço por distância desta loja." };
    const known = RPC_MESSAGES.find((m) => m.match.test(error.message ?? ""));
    return { status: "error", message: known?.message ?? "Não foi possível salvar o preço por distância agora. Tente novamente." };
  }
  const saved = (data as { config?: RawConfig } | null)?.config;
  return { status: "success", message: "Preço por distância salvo.", saved: saved ? draftFromPayload(payloadFromRaw(saved)) : draft };
}

/** Tetos da plataforma (legíveis por qualquer pessoa logada). `null` quando a tabela não existe (rascunho SQL ainda não aplicado). */
export async function readDistanceLimits(supabase: SupabaseClient): Promise<PlatformDistanceLimits | null> {
  const { data, error } = await supabase
    .from("own_delivery_distance_limits")
    .select("max_radius_km, min_route_factor, max_route_factor, default_route_factor")
    .eq("id", true)
    .maybeSingle();
  if (error || !data) return null;
  return {
    maxRadiusKm: Number(data.max_radius_km),
    minRouteFactor: Number(data.min_route_factor),
    maxRouteFactor: Number(data.max_route_factor),
    defaultRouteFactor: Number(data.default_route_factor),
  };
}

export interface DistanceInfo {
  /** Rascunho SQL aplicado? */
  available: boolean;
  featureEnabled: boolean;
  config: DistancePayload | null;
  adjustedByPlatformAt: string | null;
  limits: PlatformDistanceLimits;
  /** A loja tem CEP, cidade e UF cadastrados? Sem isso o preço por distância não liga. */
  storeAddressOk: boolean;
}

export async function readDistance(supabase: SupabaseClient, tenantId: string): Promise<DistanceInfo> {
  const { data, error } = await supabase
    .from("own_delivery_distance")
    .select("enabled, base_km, base_price, per_km_price, max_radius_km, route_factor, rounding, min_price, max_price, estimated_days")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) return { available: false, featureEnabled: false, config: null, adjustedByPlatformAt: null, limits: FALLBACK_DISTANCE_LIMITS, storeAddressOk: false };

  const [{ data: enabled }, { data: adjusted }, limits, { data: tenant }] = await Promise.all([
    supabase.rpc("own_delivery_distance_enabled", { p_tenant_id: tenantId }),
    supabase.rpc("own_delivery_distance_adjustment", { p_tenant_id: tenantId }),
    readDistanceLimits(supabase),
    supabase.from("tenants").select("address_zip, address_city, address_state").eq("id", tenantId).maybeSingle(),
  ]);
  return {
    available: true,
    featureEnabled: enabled === true,
    adjustedByPlatformAt: typeof adjusted === "string" ? adjusted : null,
    limits: limits ?? FALLBACK_DISTANCE_LIMITS,
    storeAddressOk: Boolean(tenant?.address_zip && tenant?.address_city && tenant?.address_state),
    config: data
      ? payloadFromRaw({
          enabled: data.enabled,
          baseKm: data.base_km,
          basePrice: data.base_price,
          perKmPrice: data.per_km_price,
          maxRadiusKm: data.max_radius_km,
          routeFactor: data.route_factor,
          rounding: data.rounding,
          minPrice: data.min_price,
          maxPrice: data.max_price,
          estimatedDays: data.estimated_days,
        })
      : null,
  };
}
