import { describe, expect, it } from "vitest";

import {
  DEFAULT_SCHEDULE_LIMITS,
  addDays,
  brasiliaNow,
  buildDayOptions,
  slotKey,
  validateScheduleChoice,
  validateScheduleConfig,
  type DeliveryScheduleConfig,
} from "@/features/shipping/delivery-schedule";

// 2027-01-04 é segunda-feira. 13:00Z = 10:00 em Brasília.
const NOW = new Date("2027-01-04T13:00:00Z");
const cfg = (over: Partial<DeliveryScheduleConfig> = {}): DeliveryScheduleConfig => ({
  enabled: true,
  leadHours: 2,
  maxDaysAhead: 7,
  weekdays: [1, 2, 3, 4, 5, 6],
  slots: [
    { id: "manha", start: "09:00", end: "12:00", capacity: 2 },
    { id: "tarde", start: "13:00", end: "18:00", capacity: null },
  ],
  ...over,
});

function nth<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`sem item ${index}`);
  return item;
}

describe("relógio de Brasília", () => {
  it("UTC−3, inclusive na virada do dia", () => {
    expect(brasiliaNow(new Date("2027-01-04T13:00:00Z"))).toEqual({ date: "2027-01-04", minutes: 600, weekday: 1 });
    expect(brasiliaNow(new Date("2027-01-04T02:30:00Z"))).toEqual({ date: "2027-01-03", minutes: 23 * 60 + 30, weekday: 0 });
  });
  it("addDays atravessa mês e ano", () => expect(addDays("2026-12-31", 2)).toBe("2027-01-02"));
});

describe("buildDayOptions", () => {
  it("desligado: nenhum dia", () => expect(buildDayOptions(cfg({ enabled: false }), NOW)).toEqual([]));
  it("hoje: manhã já passou; tarde exige antecedência? 10:00 + 2 h = 12:00 ≤ 13:00: livre", () => {
    const today = nth(buildDayOptions(cfg(), NOW), 0);
    expect(today.date).toBe("2027-01-04");
    expect(today.label).toBe("Hoje, 04/01");
    expect(today.slots.map((s) => [s.id, s.status])).toEqual([["manha", "too_soon"], ["tarde", "available"]]);
    expect(nth(today.slots, 0).reason).toBe("Precisa de 2 h de antecedência");
  });
  it("faixa que já terminou é 'passou'", () => {
    const late = new Date("2027-01-04T19:00:00Z"); // 16:00 em Brasília
    const today = nth(buildDayOptions(cfg(), late), 0);
    expect(nth(today.slots, 0)).toMatchObject({ status: "past", reason: "Este horário já passou" });
    expect(nth(today.slots, 1)).toMatchObject({ status: "too_soon" });
  });
  it("dia fora da semana atendida não aparece (domingo)", () => {
    const dates = buildDayOptions(cfg(), NOW).map((d) => d.date);
    expect(dates).not.toContain("2027-01-10");
    expect(dates).toContain("2027-01-09");
  });
  it("janela: hoje até maxDaysAhead dias à frente", () => {
    const days = buildDayOptions(cfg({ weekdays: [0, 1, 2, 3, 4, 5, 6], maxDaysAhead: 3 }), NOW);
    expect(days.map((d) => d.date)).toEqual(["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"]);
    expect(nth(days, 1).label).toBe("Amanhã, 05/01");
    expect(nth(days, 2).label).toBe("quarta, 06/01");
  });
  it("lotada quando os pedidos já atingiram o limite; sem limite nunca lota", () => {
    const taken = { [slotKey("2027-01-05", "manha")]: 2, [slotKey("2027-01-05", "tarde")]: 999 };
    const tomorrow = nth(buildDayOptions(cfg(), NOW, taken), 1);
    expect(nth(tomorrow.slots, 0)).toMatchObject({ status: "full", reason: "Horário lotado" });
    expect(nth(tomorrow.slots, 1).status).toBe("available");
    expect(nth(nth(buildDayOptions(cfg(), NOW, { [slotKey("2027-01-05", "manha")]: 1 }), 1).slots, 0).status).toBe("available");
  });
  it("antecedência zero: só recusa o que já começou", () => {
    const today = nth(buildDayOptions(cfg({ leadHours: 0 }), new Date("2027-01-04T13:30:00Z")), 0); // 10:30
    expect(nth(today.slots, 0)).toMatchObject({ status: "too_soon", reason: "Este horário já começou" });
  });
});

describe("validateScheduleChoice (mesma conta do banco)", () => {
  const ok = (date: string, slot: string, taken = {}) => validateScheduleChoice(cfg(), NOW, taken, date, slot);
  it("escolha boa", () => expect(ok("2027-01-05", "tarde")).toMatchObject({ ok: true }));
  it("recusas com o motivo", () => {
    expect(validateScheduleChoice(cfg({ enabled: false }), NOW, {}, "2027-01-05", "tarde")).toEqual({ ok: false, code: "not_enabled" });
    expect(ok("2027-1-5", "tarde")).toEqual({ ok: false, code: "bad_date" });
    expect(ok("2027-02-30", "tarde")).toEqual({ ok: false, code: "bad_date" });
    expect(ok("2027-01-03", "tarde")).toEqual({ ok: false, code: "out_of_window" });
    expect(ok("2027-01-12", "tarde")).toEqual({ ok: false, code: "out_of_window" });
    expect(ok("2027-01-10", "tarde")).toEqual({ ok: false, code: "day_not_served" });
    expect(ok("2027-01-05", "noite")).toEqual({ ok: false, code: "unknown_slot" });
    expect(ok("2027-01-04", "manha")).toEqual({ ok: false, code: "too_soon" });
    expect(ok("2027-01-05", "manha", { [slotKey("2027-01-05", "manha")]: 2 })).toEqual({ ok: false, code: "full" });
  });
  it("o limite exato: 1 vaga sobrando ainda vale", () => expect(ok("2027-01-05", "manha", { [slotKey("2027-01-05", "manha")]: 1 })).toMatchObject({ ok: true }));
});

describe("validateScheduleConfig", () => {
  it("configuração boa", () => expect(validateScheduleConfig(cfg())).toEqual([]));
  it("sem faixa, dias ou com limites estourados", () => {
    expect(validateScheduleConfig(cfg({ slots: [] }))).toContain("slots_required");
    expect(validateScheduleConfig(cfg({ weekdays: [] }))).toContain("weekdays_required");
    expect(validateScheduleConfig(cfg({ weekdays: [1, 1, 9] }))).toContain("weekdays_invalid");
    expect(validateScheduleConfig(cfg({ leadHours: 73 }))).toContain("lead_invalid");
    expect(validateScheduleConfig(cfg({ maxDaysAhead: 0 }))).toContain("days_ahead_invalid");
    expect(validateScheduleConfig(cfg({ maxDaysAhead: 31 }))).toContain("days_ahead_invalid");
    expect(validateScheduleConfig(cfg({ maxDaysAhead: 31 }), { ...DEFAULT_SCHEDULE_LIMITS, maxDaysAhead: 60 })).toEqual([]);
  });
  it("faixas: formato, ordem, sobreposição, id, capacidade", () => {
    const slot = (id: string, start: string, end: string, capacity: number | null = null) => ({ id, start, end, capacity });
    expect(validateScheduleConfig(cfg({ slots: [slot("a", "9:00", "12:00")] }))).toContain("slot_time_invalid");
    expect(validateScheduleConfig(cfg({ slots: [slot("a", "12:00", "12:00")] }))).toContain("slot_order_invalid");
    expect(validateScheduleConfig(cfg({ slots: [slot("a", "09:00", "12:00"), slot("b", "11:59", "15:00")] }))).toContain("slot_overlap");
    expect(validateScheduleConfig(cfg({ slots: [slot("a", "09:00", "12:00"), slot("b", "12:00", "15:00")] }))).toEqual([]);
    expect(validateScheduleConfig(cfg({ slots: [slot("a", "09:00", "10:00"), slot("a", "11:00", "12:00")] }))).toContain("slot_id_duplicate");
    expect(validateScheduleConfig(cfg({ slots: [slot("A b", "09:00", "10:00")] }))).toContain("slot_id_invalid");
    expect(validateScheduleConfig(cfg({ slots: [slot("a", "09:00", "10:00", 0)] }))).toContain("capacity_invalid");
    expect(validateScheduleConfig(cfg({ slots: [slot("a", "09:00", "10:00", 201)] }))).toContain("capacity_invalid");
    expect(validateScheduleConfig(cfg({ slots: Array.from({ length: 9 }, (_, i) => slot(`s${i}`, `${String(i + 6).padStart(2, "0")}:00`, `${String(i + 6).padStart(2, "0")}:30`)) }))).toContain("too_many_slots");
  });
});
