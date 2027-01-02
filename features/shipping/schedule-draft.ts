import {
  DEFAULT_SCHEDULE_LIMITS,
  SCHEDULE_ISSUE_TEXT,
  SUGGESTED_SLOTS,
  validateScheduleConfig,
  type DeliveryScheduleConfig,
  type DeliverySlot,
  type ScheduleLimits,
} from "./delivery-schedule";

/**
 * F-1b — modelo de TEXTO do editor de agendamento (o que a pessoa digita) e a conversão para a configuração validada.
 * O banco repete a validação e é quem manda; aqui é para apontar o erro no campo antes de enviar.
 */

export interface DraftSlot {
  id: string;
  start: string;
  end: string;
  /** Vazio = sem limite de pedidos. */
  capacity: string;
}

export interface DraftSchedule {
  enabled: boolean;
  leadHours: string;
  maxDaysAhead: string;
  weekdays: number[];
  slots: DraftSlot[];
}

export interface PlatformScheduleDefaults {
  limits: ScheduleLimits;
  defaultLeadHours: number;
  defaultMaxDaysAhead: number;
  defaultWeekdays: number[];
  suggestedSlots: { start: string; end: string }[];
}

export const FALLBACK_PLATFORM_DEFAULTS: PlatformScheduleDefaults = {
  limits: DEFAULT_SCHEDULE_LIMITS,
  defaultLeadHours: 2,
  defaultMaxDaysAhead: 7,
  defaultWeekdays: [1, 2, 3, 4, 5, 6],
  suggestedSlots: SUGGESTED_SLOTS,
};

/** Identificador novo de faixa (estável; o pedido guarda o horário que valia, então editar o horário não quebra pedido antigo). */
export function newSlotId(existing: string[], random: () => number = Math.random): string {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `f${Math.floor(random() * 36 ** 5).toString(36).padStart(5, "0")}`;
    if (!existing.includes(id)) return id;
  }
  return `f${existing.length}x`;
}

export function draftFromConfig(config: DeliveryScheduleConfig): DraftSchedule {
  return {
    enabled: config.enabled,
    leadHours: String(config.leadHours),
    maxDaysAhead: String(config.maxDaysAhead),
    weekdays: [...config.weekdays],
    slots: config.slots.map((s) => ({ id: s.id, start: s.start, end: s.end, capacity: s.capacity === null ? "" : String(s.capacity) })),
  };
}

/** Configuração inicial para quem ainda não tem nenhuma: os padrões da plataforma (o MASTER ajusta). */
export function draftFromDefaults(defaults: PlatformScheduleDefaults, random: () => number = Math.random): DraftSchedule {
  const ids: string[] = [];
  const slots = defaults.suggestedSlots.map((s) => {
    const id = newSlotId(ids, random);
    ids.push(id);
    return { id, start: s.start, end: s.end, capacity: "" };
  });
  return { enabled: false, leadHours: String(defaults.defaultLeadHours), maxDaysAhead: String(defaults.defaultMaxDaysAhead), weekdays: [...defaults.defaultWeekdays], slots };
}

export function normalizeScheduleDraft(input: unknown): DraftSchedule {
  const v = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const text = (x: unknown) => (typeof x === "string" ? x.trim() : typeof x === "number" ? String(x) : "");
  const slots = Array.isArray(v.slots) ? v.slots.slice(0, 40) : [];
  return {
    enabled: v.enabled === true,
    leadHours: text(v.leadHours),
    maxDaysAhead: text(v.maxDaysAhead),
    weekdays: Array.isArray(v.weekdays) ? v.weekdays.filter((d): d is number => typeof d === "number") : [],
    slots: slots.map((s) => {
      const o = (s && typeof s === "object" ? s : {}) as Record<string, unknown>;
      return { id: text(o.id), start: text(o.start), end: text(o.end), capacity: text(o.capacity) };
    }),
  };
}

export interface ScheduleDraftIssue {
  /** Posição da faixa na lista, ou `null` para a configuração toda. */
  slotIndex: number | null;
  message: string;
}

const WHOLE = /^\d{1,4}$/;

export function configFromDraft(draft: DraftSchedule, limits: ScheduleLimits = DEFAULT_SCHEDULE_LIMITS): { config: DeliveryScheduleConfig | null; issues: ScheduleDraftIssue[] } {
  const issues: ScheduleDraftIssue[] = [];
  const lead = WHOLE.test(draft.leadHours) ? Number(draft.leadHours) : Number.NaN;
  const days = WHOLE.test(draft.maxDaysAhead) ? Number(draft.maxDaysAhead) : Number.NaN;
  if (Number.isNaN(lead)) issues.push({ slotIndex: null, message: SCHEDULE_ISSUE_TEXT.lead_invalid });
  if (Number.isNaN(days)) issues.push({ slotIndex: null, message: SCHEDULE_ISSUE_TEXT.days_ahead_invalid });

  const slots: DeliverySlot[] = [];
  draft.slots.forEach((s, index) => {
    let capacity: number | null = null;
    if (s.capacity !== "") {
      if (!WHOLE.test(s.capacity)) {
        issues.push({ slotIndex: index, message: SCHEDULE_ISSUE_TEXT.capacity_invalid });
        return;
      }
      capacity = Number(s.capacity);
    }
    slots.push({ id: s.id, start: s.start, end: s.end, capacity });
  });
  if (slots.length !== draft.slots.length || Number.isNaN(lead) || Number.isNaN(days)) return { config: null, issues };

  const config: DeliveryScheduleConfig = { enabled: draft.enabled, leadHours: lead, maxDaysAhead: days, weekdays: [...draft.weekdays].sort((a, b) => a - b), slots };
  for (const code of validateScheduleConfig(config, limits)) {
    let slotIndex: number | null = null;
    if (code === "slot_time_invalid" || code === "slot_order_invalid" || code === "capacity_invalid") {
      slotIndex = slots.findIndex((s) => {
        const one = validateScheduleConfig({ ...config, slots: [s] }, limits);
        return one.includes(code);
      });
      if (slotIndex < 0) slotIndex = null;
    }
    issues.push({ slotIndex, message: SCHEDULE_ISSUE_TEXT[code] });
  }
  return { config: issues.length === 0 ? config : null, issues };
}

export function configToRpcPayload(config: DeliveryScheduleConfig) {
  return {
    enabled: config.enabled,
    leadHours: config.leadHours,
    maxDaysAhead: config.maxDaysAhead,
    weekdays: config.weekdays,
    slots: config.slots.map((s) => ({ id: s.id, start: s.start, end: s.end, capacity: s.capacity })),
  };
}
