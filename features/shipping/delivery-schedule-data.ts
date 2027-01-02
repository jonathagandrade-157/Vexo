import "server-only";

import { createSupabasePublicClient } from "@/lib/supabase/server";

import { addDays, brasiliaNow, slotKey, type DeliveryScheduleConfig } from "./delivery-schedule";

/**
 * F-1b — o que o checkout da vitrine precisa para mostrar dia e faixa. Vem de `own_delivery_schedule_public` (anon): as faixas
 * SEM o limite exato e quais dia+faixa já lotaram. Sem o rascunho SQL (função ausente) ou com a loja sem agendar: `null` — o
 * checkout segue como antes, sem pedir dia e horário.
 *
 * O limite exato não sai do banco para o navegador: cada faixa vem com `capacity: 1` e as lotadas com `taken = 1`, o que basta
 * para as mesmas contas de `buildDayOptions` (lotada = `taken >= capacity`).
 */
export interface StorefrontSchedule {
  config: DeliveryScheduleConfig;
  taken: Record<string, number>;
  /** Instante do servidor (ISO) para a primeira pintura igual no servidor e no navegador. */
  serverNow: string;
}

interface PublicSchedule {
  enabled?: boolean;
  leadHours?: number;
  maxDaysAhead?: number;
  weekdays?: number[];
  slots?: { id: string; start: string; end: string }[];
  full?: string[];
}

export async function loadStorefrontSchedule(tenantId: string, now: Date = new Date()): Promise<StorefrontSchedule | null> {
  const today = brasiliaNow(now).date;
  const { data, error } = await createSupabasePublicClient().rpc("own_delivery_schedule_public", {
    p_tenant_id: tenantId,
    p_from: today,
    p_to: addDays(today, 90),
  });
  if (error || !data) return null;
  const raw = data as PublicSchedule;
  if (raw.enabled !== true || !raw.slots?.length || typeof raw.leadHours !== "number" || typeof raw.maxDaysAhead !== "number") return null;

  const taken: Record<string, number> = {};
  for (const key of raw.full ?? []) {
    const [date, slotId] = key.split("|");
    if (date && slotId) taken[slotKey(date, slotId)] = 1;
  }
  return {
    config: {
      enabled: true,
      leadHours: raw.leadHours,
      maxDaysAhead: raw.maxDaysAhead,
      weekdays: raw.weekdays ?? [],
      slots: raw.slots.map((s) => ({ id: s.id, start: s.start, end: s.end, capacity: 1 })),
    },
    taken,
    serverNow: now.toISOString(),
  };
}
