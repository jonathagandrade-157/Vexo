/**
 * F-1b — agendamento da entrega própria: o cliente escolhe o DIA e a FAIXA DE HORÁRIO no checkout.
 * Regras puras (sem banco, sem relógio): o banco repete as mesmas contas em `apply_shipping_to_order` (portão final) e o
 * e2e prova que as duas pontas concordam. Horário de Brasília fixo (UTC−3; o Brasil não tem horário de verão desde 2019).
 */

export interface DeliverySlot {
  /** Identificador estável da faixa (não muda ao editar o horário; o pedido guarda o horário que valia). */
  id: string;
  /** "HH:MM" (24 h). */
  start: string;
  end: string;
  /** Pedidos por faixa e por dia; `null` = sem limite. */
  capacity: number | null;
}

export interface DeliveryScheduleConfig {
  enabled: boolean;
  /** Antecedência mínima, em horas, entre agora e o INÍCIO da faixa. */
  leadHours: number;
  /** Até quantos dias à frente o cliente pode agendar (1 = só hoje e amanhã conta como 1 dia à frente). */
  maxDaysAhead: number;
  /** Dias da semana atendidos: 0 = domingo … 6 = sábado. */
  weekdays: number[];
  slots: DeliverySlot[];
}

/** Limites da plataforma: o lojista não passa deles (o MASTER ajusta). */
export interface ScheduleLimits {
  maxDaysAhead: number;
  maxSlots: number;
  maxCapacity: number;
  maxLeadHours: number;
}

export const DEFAULT_SCHEDULE_LIMITS: ScheduleLimits = { maxDaysAhead: 30, maxSlots: 8, maxCapacity: 200, maxLeadHours: 72 };

/** Padrão para loja nova (o MASTER ajusta o padrão da plataforma). */
export const SUGGESTED_SLOTS: { start: string; end: string }[] = [
  { start: "09:00", end: "12:00" },
  { start: "13:00", end: "18:00" },
];

export type SlotStatus = "available" | "full" | "past" | "too_soon";

export interface SlotOption {
  id: string;
  label: string;
  status: SlotStatus;
  /** Por que está desabilitada (texto para o cliente). */
  reason: string | null;
}

export interface DayOption {
  /** "YYYY-MM-DD" (data de Brasília). */
  date: string;
  weekday: number;
  label: string;
  slots: SlotOption[];
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_NAMES = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];

export const weekdayName = (weekday: number) => WEEKDAY_NAMES[weekday] ?? "";

export function minutesOf(time: string): number {
  const m = TIME.exec(time);
  return m ? Number(m[1]) * 60 + Number(m[2]) : Number.NaN;
}

export function slotLabel(slot: Pick<DeliverySlot, "start" | "end">): string {
  return `${slot.start} às ${slot.end}`;
}

/** Data e minutos desde a meia-noite, em Brasília, para um instante. */
export function brasiliaNow(now: Date): { date: string; minutes: number; weekday: number } {
  const shifted = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const date = shifted.toISOString().slice(0, 10);
  return { date, minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(), weekday: shifted.getUTCDay() };
}

/** "YYYY-MM-DD" que existe no calendário (recusa 30/02, que o JavaScript corrigiria sozinho). */
export function isRealDate(date: string): boolean {
  if (!DATE.test(date)) return false;
  const d = new Date(`${date}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / 86_400_000);
}

export const slotKey = (date: string, slotId: string) => `${date}|${slotId}`;

function statusOf(config: DeliveryScheduleConfig, slot: DeliverySlot, date: string, now: Date, taken: Record<string, number>): { status: SlotStatus; reason: string | null } {
  const n = brasiliaNow(now);
  const offset = daysBetween(n.date, date);
  const startMinutes = offset * 1440 + minutesOf(slot.start);
  const endMinutes = offset * 1440 + minutesOf(slot.end);
  if (endMinutes <= n.minutes) return { status: "past", reason: "Este horário já passou" };
  if (startMinutes < n.minutes + config.leadHours * 60) {
    return { status: "too_soon", reason: config.leadHours > 0 ? `Precisa de ${config.leadHours} h de antecedência` : "Este horário já começou" };
  }
  if (slot.capacity !== null && (taken[slotKey(date, slot.id)] ?? 0) >= slot.capacity) return { status: "full", reason: "Horário lotado" };
  return { status: "available", reason: null };
}

function dayLabel(date: string, today: string): string {
  const offset = daysBetween(today, date);
  const [, m, d] = date.split("-");
  const base = `${d}/${m}`;
  if (offset === 0) return `Hoje, ${base}`;
  if (offset === 1) return `Amanhã, ${base}`;
  return `${weekdayName(weekdayOf(date))}, ${base}`;
}

/** Dias atendidos (dentro da janela e nos dias da semana ligados), cada um com as faixas e o motivo das desabilitadas. */
export function buildDayOptions(config: DeliveryScheduleConfig, now: Date, taken: Record<string, number> = {}): DayOption[] {
  if (!config.enabled) return [];
  const today = brasiliaNow(now).date;
  const days: DayOption[] = [];
  for (let offset = 0; offset <= config.maxDaysAhead; offset += 1) {
    const date = addDays(today, offset);
    const weekday = weekdayOf(date);
    if (!config.weekdays.includes(weekday)) continue;
    days.push({
      date,
      weekday,
      label: dayLabel(date, today),
      slots: config.slots.map((slot) => ({ id: slot.id, label: slotLabel(slot), ...statusOf(config, slot, date, now, taken) })),
    });
  }
  return days;
}

export type ScheduleChoiceResult = { ok: true; slot: DeliverySlot } | { ok: false; code: "not_enabled" | "bad_date" | "day_not_served" | "out_of_window" | "unknown_slot" | SlotStatus };

/** A escolha do cliente vale? (mesma conta do banco). */
export function validateScheduleChoice(config: DeliveryScheduleConfig, now: Date, taken: Record<string, number>, date: string, slotId: string): ScheduleChoiceResult {
  if (!config.enabled) return { ok: false, code: "not_enabled" };
  if (!isRealDate(date)) return { ok: false, code: "bad_date" };
  const today = brasiliaNow(now).date;
  const offset = daysBetween(today, date);
  if (offset < 0 || offset > config.maxDaysAhead) return { ok: false, code: "out_of_window" };
  if (!config.weekdays.includes(weekdayOf(date))) return { ok: false, code: "day_not_served" };
  const slot = config.slots.find((s) => s.id === slotId);
  if (!slot) return { ok: false, code: "unknown_slot" };
  const { status } = statusOf(config, slot, date, now, taken);
  return status === "available" ? { ok: true, slot } : { ok: false, code: status };
}

export type ScheduleIssue =
  | "slots_required"
  | "too_many_slots"
  | "slot_time_invalid"
  | "slot_order_invalid"
  | "slot_overlap"
  | "slot_id_invalid"
  | "slot_id_duplicate"
  | "capacity_invalid"
  | "lead_invalid"
  | "days_ahead_invalid"
  | "weekdays_required"
  | "weekdays_invalid";

export function validateScheduleConfig(config: DeliveryScheduleConfig, limits: ScheduleLimits = DEFAULT_SCHEDULE_LIMITS): ScheduleIssue[] {
  const issues = new Set<ScheduleIssue>();
  if (config.slots.length === 0) issues.add("slots_required");
  if (config.slots.length > limits.maxSlots) issues.add("too_many_slots");
  if (!Number.isInteger(config.leadHours) || config.leadHours < 0 || config.leadHours > limits.maxLeadHours) issues.add("lead_invalid");
  if (!Number.isInteger(config.maxDaysAhead) || config.maxDaysAhead < 1 || config.maxDaysAhead > limits.maxDaysAhead) issues.add("days_ahead_invalid");
  if (config.weekdays.length === 0) issues.add("weekdays_required");
  if (config.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6) || new Set(config.weekdays).size !== config.weekdays.length) issues.add("weekdays_invalid");

  const ids = new Set<string>();
  for (const slot of config.slots) {
    if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(slot.id)) issues.add("slot_id_invalid");
    if (ids.has(slot.id)) issues.add("slot_id_duplicate");
    ids.add(slot.id);
    if (!TIME.test(slot.start) || !TIME.test(slot.end)) issues.add("slot_time_invalid");
    else if (minutesOf(slot.start) >= minutesOf(slot.end)) issues.add("slot_order_invalid");
    if (slot.capacity !== null && (!Number.isInteger(slot.capacity) || slot.capacity < 1 || slot.capacity > limits.maxCapacity)) issues.add("capacity_invalid");
  }
  const valid = config.slots.filter((s) => TIME.test(s.start) && TIME.test(s.end) && minutesOf(s.start) < minutesOf(s.end));
  for (let i = 0; i < valid.length; i += 1) {
    for (let j = i + 1; j < valid.length; j += 1) {
      if (minutesOf(valid[i].start) < minutesOf(valid[j].end) && minutesOf(valid[j].start) < minutesOf(valid[i].end)) issues.add("slot_overlap");
    }
  }
  return [...issues];
}

export const SCHEDULE_ISSUE_TEXT: Record<ScheduleIssue, string> = {
  slots_required: "Cadastre ao menos uma faixa de horário.",
  too_many_slots: "Há faixas demais (veja o limite da plataforma).",
  slot_time_invalid: "Use horários no formato HH:MM (por exemplo 09:00).",
  slot_order_invalid: "O início da faixa precisa ser antes do fim.",
  slot_overlap: "Duas faixas de horário se sobrepõem.",
  slot_id_invalid: "Identificador de faixa inválido.",
  slot_id_duplicate: "Identificador de faixa repetido.",
  capacity_invalid: "O limite de pedidos por faixa deve ser um número inteiro maior que zero (ou vazio para sem limite).",
  lead_invalid: "A antecedência mínima deve ser um número inteiro de horas dentro do limite da plataforma.",
  days_ahead_invalid: "Os dias de antecedência máxima devem ficar entre 1 e o limite da plataforma.",
  weekdays_required: "Marque ao menos um dia da semana.",
  weekdays_invalid: "Dias da semana inválidos.",
};

/** Mensagem ao cliente quando o servidor recusa a escolha. */
export const SCHEDULE_REFUSAL_TEXT: Record<string, string> = {
  not_enabled: "Esta loja não agenda entregas.",
  required: "Escolha o dia e o horário da entrega.",
  bad_date: "Escolha um dia válido para a entrega.",
  day_not_served: "A loja não entrega neste dia da semana. Escolha outro dia.",
  out_of_window: "Este dia está fora do período de agendamento. Escolha outro dia.",
  unknown_slot: "Este horário não está mais disponível. Escolha outro.",
  past: "Este horário já passou. Escolha outro.",
  too_soon: "Este horário já está perto demais para a loja atender. Escolha outro.",
  full: "Este horário lotou. Escolha outro.",
};
