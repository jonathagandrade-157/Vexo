import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { DEFAULT_SCHEDULE_LIMITS, type DeliveryScheduleConfig } from "./delivery-schedule";
import {
  FALLBACK_PLATFORM_DEFAULTS,
  configFromDraft,
  configToRpcPayload,
  draftFromConfig,
  type DraftSchedule,
  type PlatformScheduleDefaults,
} from "./schedule-draft";
import type { ScheduleActionState } from "./schedule-state";

/**
 * F-1b — único caminho de gravação do agendamento: o RPC `save_own_delivery_schedule`, chamado com a SESSÃO de quem salva
 * (lojista ou MASTER). O banco confere a permissão, os tetos da plataforma, o motivo do MASTER e grava a auditoria.
 */

const RPC_MESSAGES: { match: RegExp; message: string }[] = [
  { match: /reason required/i, message: "Informe o motivo da alteração (mínimo de 5 caracteres)." },
  { match: /feature disabled/i, message: "O agendamento da entrega própria não está disponível no plano desta loja." },
  { match: /invalid schedule: (days ahead)/i, message: "O número de dias à frente passa do limite da plataforma." },
  { match: /invalid schedule: lead/i, message: "A antecedência mínima passa do limite da plataforma." },
  { match: /invalid schedule: slot count/i, message: "O número de faixas de horário está fora do limite da plataforma." },
  { match: /invalid schedule: capacity/i, message: "O limite de pedidos por faixa passa do máximo da plataforma." },
  { match: /invalid schedule: slots overlap/i, message: "Duas faixas de horário se sobrepõem." },
  { match: /invalid schedule/i, message: "A configuração do agendamento é inválida. Confira os campos." },
];

interface RawConfig {
  enabled: boolean;
  leadHours: number;
  maxDaysAhead: number;
  weekdays: number[];
  slots: { id: string; start: string; end: string; capacity: number | null }[];
}

export function configFromRow(raw: RawConfig): DeliveryScheduleConfig {
  return { enabled: raw.enabled, leadHours: raw.leadHours, maxDaysAhead: raw.maxDaysAhead, weekdays: raw.weekdays ?? [], slots: (raw.slots ?? []).map((s) => ({ ...s, capacity: s.capacity ?? null })) };
}

export async function saveScheduleWithSession(supabase: SupabaseClient, tenantId: string, draft: DraftSchedule, reason: string | null): Promise<ScheduleActionState> {
  const platform = await readPlatformDefaults(supabase);
  const { config, issues } = configFromDraft(draft, platform.limits);
  if (!config) return { status: "error", message: "Corrija os campos destacados.", issues };

  const { data, error } = await supabase.rpc("save_own_delivery_schedule", { p_tenant_id: tenantId, p_config: configToRpcPayload(config), p_reason: reason });
  if (error) {
    if (error.code === "42501") return { status: "error", message: "Você não tem permissão para alterar o agendamento desta loja." };
    const known = RPC_MESSAGES.find((m) => m.match.test(error.message ?? ""));
    return { status: "error", message: known?.message ?? "Não foi possível salvar o agendamento agora. Tente novamente." };
  }
  const saved = (data as { config?: RawConfig } | null)?.config;
  return { status: "success", message: "Agendamento salvo.", saved: saved ? draftFromConfig(configFromRow(saved)) : draft };
}

export interface ScheduleInfo {
  /** Rascunho SQL aplicado? (linha única da plataforma legível.) */
  available: boolean;
  featureEnabled: boolean;
  config: DeliveryScheduleConfig | null;
  adjustedByPlatformAt: string | null;
  platform: PlatformScheduleDefaults;
}

/** Padrões e tetos da plataforma (legíveis por qualquer pessoa logada). Sem o rascunho aplicado: os mesmos valores de fábrica. */
export async function readPlatformDefaults(supabase: SupabaseClient): Promise<PlatformScheduleDefaults> {
  return (await readPlatformLimits(supabase)) ?? FALLBACK_PLATFORM_DEFAULTS;
}

/** Como `readPlatformDefaults`, mas `null` quando a tabela não existe (rascunho SQL ainda não aplicado) — a tela do master usa para avisar. */
export async function readPlatformLimits(supabase: SupabaseClient): Promise<PlatformScheduleDefaults | null> {
  const { data, error } = await supabase
    .from("own_delivery_platform_limits")
    .select("max_days_ahead, max_slots, max_capacity, max_lead_hours, default_lead_hours, default_max_days_ahead, default_weekdays, suggested_slots")
    .eq("id", true)
    .maybeSingle();
  if (error || !data) return null;
  return {
    limits: { maxDaysAhead: data.max_days_ahead, maxSlots: data.max_slots, maxCapacity: data.max_capacity, maxLeadHours: data.max_lead_hours },
    defaultLeadHours: data.default_lead_hours,
    defaultMaxDaysAhead: data.default_max_days_ahead,
    defaultWeekdays: data.default_weekdays ?? [],
    suggestedSlots: (data.suggested_slots as { start: string; end: string }[]) ?? [],
  };
}

/** Lê a configuração gravada da loja (RLS: só quem é da loja ou da plataforma vê). Tabela ausente = rascunho ainda não aplicado. */
export async function readSchedule(supabase: SupabaseClient, tenantId: string): Promise<ScheduleInfo> {
  const { data, error } = await supabase
    .from("own_delivery_schedule")
    .select("enabled, lead_hours, max_days_ahead, weekdays, slots")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) return { available: false, featureEnabled: false, config: null, adjustedByPlatformAt: null, platform: FALLBACK_PLATFORM_DEFAULTS };

  const [{ data: enabled }, { data: adjusted }, platform] = await Promise.all([
    supabase.rpc("own_delivery_scheduling_enabled", { p_tenant_id: tenantId }),
    supabase.rpc("own_delivery_schedule_adjustment", { p_tenant_id: tenantId }),
    readPlatformDefaults(supabase),
  ]);
  return {
    available: true,
    featureEnabled: enabled === true,
    adjustedByPlatformAt: typeof adjusted === "string" ? adjusted : null,
    platform,
    config: data
      ? configFromRow({ enabled: data.enabled, leadHours: data.lead_hours, maxDaysAhead: data.max_days_ahead, weekdays: data.weekdays ?? [], slots: (data.slots as RawConfig["slots"]) ?? [] })
      : null,
  };
}

export { DEFAULT_SCHEDULE_LIMITS };
