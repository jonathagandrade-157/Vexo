import { describe, expect, it } from "vitest";

import { DEFAULT_SCHEDULE_LIMITS, type DeliveryScheduleConfig } from "@/features/shipping/delivery-schedule";
import {
  FALLBACK_PLATFORM_DEFAULTS,
  configFromDraft,
  configToRpcPayload,
  draftFromConfig,
  draftFromDefaults,
  newSlotId,
  normalizeScheduleDraft,
  type DraftSchedule,
} from "@/features/shipping/schedule-draft";

const base: DraftSchedule = {
  enabled: true,
  leadHours: "2",
  maxDaysAhead: "7",
  weekdays: [6, 1, 3],
  slots: [
    { id: "manha", start: "09:00", end: "12:00", capacity: "5" },
    { id: "tarde", start: "13:00", end: "18:00", capacity: "" },
  ],
};

describe("configFromDraft", () => {
  it("converte o texto, ordena os dias e vazio vira sem limite", () => {
    const { config, issues } = configFromDraft(base);
    expect(issues).toEqual([]);
    expect(config).toEqual<DeliveryScheduleConfig>({
      enabled: true,
      leadHours: 2,
      maxDaysAhead: 7,
      weekdays: [1, 3, 6],
      slots: [
        { id: "manha", start: "09:00", end: "12:00", capacity: 5 },
        { id: "tarde", start: "13:00", end: "18:00", capacity: null },
      ],
    });
  });

  it("texto que não é número inteiro aponta o campo certo e não devolve configuração", () => {
    const a = configFromDraft({ ...base, leadHours: "2,5", maxDaysAhead: "abc" });
    expect(a.config).toBeNull();
    expect(a.issues.map((i) => i.message)).toEqual([expect.stringContaining("antecedência"), expect.stringContaining("dias")]);
    const b = configFromDraft({ ...base, slots: [{ id: "a", start: "09:00", end: "10:00", capacity: "dez" }] });
    expect(b.config).toBeNull();
    expect(b.issues).toEqual([{ slotIndex: 0, message: expect.stringContaining("limite de pedidos") }]);
  });

  it("aponta a faixa com horário inválido, e a configuração toda para o resto", () => {
    const r = configFromDraft({ ...base, slots: [base.slots[0]!, { id: "b", start: "18:00", end: "17:00", capacity: "" }], weekdays: [] });
    expect(r.config).toBeNull();
    expect(r.issues).toEqual(expect.arrayContaining([{ slotIndex: 1, message: expect.stringContaining("início") }, { slotIndex: null, message: expect.stringContaining("dia da semana") }]));
  });

  it("respeita os tetos da plataforma que vierem", () => {
    expect(configFromDraft({ ...base, maxDaysAhead: "31" }).config).toBeNull();
    expect(configFromDraft({ ...base, maxDaysAhead: "31" }, { ...DEFAULT_SCHEDULE_LIMITS, maxDaysAhead: 60 }).config).not.toBeNull();
  });
});

describe("rascunho ↔ configuração", () => {
  it("ida e volta preserva tudo, inclusive o id da faixa", () => {
    const { config } = configFromDraft(base);
    expect(draftFromConfig(config!)).toEqual({ ...base, weekdays: [1, 3, 6] });
  });
  it("o payload do RPC tem só o que o banco lê", () => {
    const payload = configToRpcPayload(configFromDraft(base).config!);
    expect(Object.keys(payload).sort()).toEqual(["enabled", "leadHours", "maxDaysAhead", "slots", "weekdays"]);
    expect(Object.keys(payload.slots[0]!).sort()).toEqual(["capacity", "end", "id", "start"]);
  });
  it("normaliza entrada torta (vinda do formulário) sem lançar", () => {
    expect(normalizeScheduleDraft(null)).toEqual({ enabled: false, leadHours: "", maxDaysAhead: "", weekdays: [], slots: [] });
    const d = normalizeScheduleDraft({ enabled: "sim", leadHours: 3, weekdays: [1, "x", 2], slots: [{ id: " a ", start: 9, capacity: 4 }, 7] });
    expect(d.enabled).toBe(false);
    expect(d.leadHours).toBe("3");
    expect(d.weekdays).toEqual([1, 2]);
    expect(d.slots).toEqual([{ id: "a", start: "9", end: "", capacity: "4" }, { id: "", start: "", end: "", capacity: "" }]);
  });
});

describe("padrões da plataforma e ids novos", () => {
  it("loja nova começa desligada com os padrões e as faixas sugeridas, cada uma com id próprio", () => {
    const d = draftFromDefaults(FALLBACK_PLATFORM_DEFAULTS, () => 0.123);
    expect(d.enabled).toBe(false);
    expect(d.leadHours).toBe("2");
    expect(d.slots.map((s) => [s.start, s.end])).toEqual([["09:00", "12:00"], ["13:00", "18:00"]]);
    expect(new Set(d.slots.map((s) => s.id)).size).toBe(2);
    expect(configFromDraft(d).issues).toEqual([]);
  });
  it("newSlotId nunca repete um id existente e respeita o formato aceito pelo banco", () => {
    const first = newSlotId([], () => 0.5);
    expect(first).toMatch(/^[a-z0-9][a-z0-9-]{0,23}$/);
    expect(newSlotId([first], () => 0.5)).not.toBe(first);
  });
});
