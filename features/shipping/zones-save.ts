import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { DeliveryZone } from "./own-delivery-zones";
import { draftFromZone, zonesFromDrafts, zonesToRpcPayload, type DraftZone } from "./zones-draft";
import type { ZonesActionState } from "./zones-state";

/**
 * F-1a — único caminho de gravação das zonas: o RPC `save_own_delivery_zones`, chamado com a SESSÃO de quem está salvando
 * (lojista ou MASTER). Assim o banco sabe quem é, confere a permissão, exige o motivo do MASTER e grava a auditoria com o
 * ator certo — sem service role no meio.
 */

const RPC_MESSAGES: { match: RegExp; message: string }[] = [
  { match: /zones overlap by zip range/i, message: "Duas zonas ativas têm faixas de CEP que se sobrepõem. Ajuste as faixas." },
  { match: /zones overlap by neighborhood/i, message: "Duas zonas ativas têm o mesmo bairro. Deixe cada bairro em uma zona só." },
  { match: /reason required/i, message: "Informe o motivo da alteração (mínimo de 5 caracteres)." },
  { match: /feature disabled/i, message: "A entrega própria por região não está disponível no plano desta loja." },
  { match: /invalid zones/i, message: "A lista de zonas é inválida. Confira os campos." },
];

interface RawZone {
  id: string;
  name: string;
  price: number | string;
  estimatedDays: number | null;
  minOrder: number | string | null;
  freeAbove: number | string | null;
  zipRanges: { from: number; to: number }[];
  neighborhoods: string[];
  city: string | null;
  state: string | null;
  active: boolean;
}

const n = (v: number | string | null) => (v === null ? null : Number(v));

export function zoneFromRow(z: RawZone): DeliveryZone {
  return {
    id: z.id,
    name: z.name,
    price: Number(z.price),
    estimatedDays: z.estimatedDays,
    minOrder: n(z.minOrder),
    freeAbove: n(z.freeAbove),
    zipRanges: z.zipRanges ?? [],
    neighborhoods: z.neighborhoods ?? [],
    city: z.city,
    state: z.state,
    active: z.active,
  };
}

export async function saveZonesWithSession(supabase: SupabaseClient, tenantId: string, drafts: DraftZone[], reason: string | null): Promise<ZonesActionState> {
  const { zones, issues } = zonesFromDrafts(drafts);
  if (issues.length > 0) {
    return { status: "error", message: "Corrija os campos destacados.", issues: issues.map((i) => ({ zoneIndex: i.zoneIndex, message: i.message })) };
  }

  const { data, error } = await supabase.rpc("save_own_delivery_zones", { p_tenant_id: tenantId, p_zones: zonesToRpcPayload(zones), p_reason: reason });
  if (error) {
    if (error.code === "42501") return { status: "error", message: "Você não tem permissão para alterar as zonas de entrega desta loja." };
    const known = RPC_MESSAGES.find((m) => m.match.test(error.message ?? ""));
    return { status: "error", message: known?.message ?? "Não foi possível salvar as zonas agora. Tente novamente." };
  }

  const saved = ((data as { zones?: RawZone[] } | null)?.zones ?? []).map((z) => draftFromZone(zoneFromRow(z)));
  return { status: "success", message: "Zonas de entrega salvas.", saved };
}

/** Lê as zonas gravadas (RLS: só quem é da loja ou da plataforma vê). */
export async function readZones(supabase: SupabaseClient, tenantId: string): Promise<{ available: boolean; zones: DeliveryZone[]; adjustedByPlatformAt: string | null; featureEnabled: boolean }> {
  const { data, error } = await supabase
    .from("own_delivery_zones")
    .select("id, name, price, estimated_days, min_order, free_above, zip_ranges, neighborhoods, city, state, active")
    .eq("tenant_id", tenantId)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  // Tabela ausente = o rascunho SQL ainda não foi aplicado: o editor não aparece (vale o preço fixo de antes).
  if (error) return { available: false, zones: [], adjustedByPlatformAt: null, featureEnabled: false };

  const [{ data: enabled }, { data: adjusted }] = await Promise.all([
    supabase.rpc("own_delivery_zones_enabled", { p_tenant_id: tenantId }),
    supabase.rpc("own_delivery_platform_adjustment", { p_tenant_id: tenantId }),
  ]);
  return {
    available: true,
    featureEnabled: enabled === true,
    adjustedByPlatformAt: typeof adjusted === "string" ? adjusted : null,
    zones: (data ?? []).map((z) =>
      zoneFromRow({
        id: z.id,
        name: z.name,
        price: z.price,
        estimatedDays: z.estimated_days,
        minOrder: z.min_order,
        freeAbove: z.free_above,
        zipRanges: z.zip_ranges as { from: number; to: number }[],
        neighborhoods: z.neighborhoods as string[],
        city: z.city,
        state: z.state,
        active: z.active,
      }),
    ),
  };
}
