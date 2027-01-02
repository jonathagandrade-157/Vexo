import { describe, expect, it } from "vitest";

import { DISTANCE_SCOPE_NOTE, configFromDraft, draftFromDefaults, draftFromPayload, normalizeDistanceDraft, parseDecimal, type DraftDistance } from "@/features/shipping/distance-draft";
import { DEFAULT_PLATFORM_LIMITS } from "@/features/shipping/distance-pricing";

const draft = (over: Partial<DraftDistance> = {}): DraftDistance => ({ ...draftFromDefaults(), enabled: true, basePrice: "8,50", perKmPrice: "1,50", ...over });

describe("parseDecimal", () => {
  it.each([
    ["8,50", 8.5],
    ["8.5", 8.5],
    ["  12 ", 12],
    ["0", 0],
    ["1,3", 1.3],
  ])("%s → %s", (text, n) => expect(parseDecimal(text)).toBe(n));
  it.each(["", "abc", "1.234,56", "8,555", "-1", "1e3", "8,", ",5", "12 34", "9999999"])("recusa %j", (text) => expect(parseDecimal(text)).toBeNaN());
  it("casas decimais configuráveis (prazo é inteiro)", () => {
    expect(parseDecimal("3", 0)).toBe(3);
    expect(parseDecimal("3,5", 0)).toBeNaN();
  });
});

describe("configFromDraft", () => {
  it("converte o texto do formulário na configuração do banco", () => {
    const { payload, issues } = configFromDraft(draft({ minPrice: "10", maxPrice: "40,00", rounding: "100", estimatedDays: "2" }));
    expect(issues).toEqual([]);
    expect(payload).toEqual({ enabled: true, baseKm: 5, basePrice: 8.5, perKmPrice: 1.5, maxRadiusKm: 30, routeFactor: 1.3, rounding: 100, minPrice: 10, maxPrice: 40, estimatedDays: 2 });
  });

  it("campos opcionais em branco viram nulo", () => {
    expect(configFromDraft(draft()).payload).toMatchObject({ minPrice: null, maxPrice: null, estimatedDays: null });
  });

  it("aponta o campo de cada erro, em português, sem gravar nada", () => {
    const { payload, issues } = configFromDraft(draft({ basePrice: "", perKmPrice: "x", maxRadiusKm: "80", routeFactor: "0,5", minPrice: "50", maxPrice: "10", estimatedDays: "40" }));
    expect(payload).toBeNull();
    const fields = issues.map((i) => i.field);
    expect(fields).toEqual(expect.arrayContaining(["basePrice", "perKmPrice", "maxRadiusKm", "routeFactor", "minPrice", "estimatedDays"]));
    expect(issues.find((i) => i.field === "maxRadiusKm")?.message).toContain("50 km");
    expect(issues.find((i) => i.field === "routeFactor")?.message).toMatch(/entre 1 e 2,5/);
    for (const i of issues) expect(i.message).toMatch(/[a-záéíóú]/i);
  });

  it("respeita os tetos da plataforma que vierem (teto menor recusa o que antes valia)", () => {
    expect(configFromDraft(draft({ maxRadiusKm: "30" }), { ...DEFAULT_PLATFORM_LIMITS, maxRadiusKm: 20 }).payload).toBeNull();
    expect(configFromDraft(draft({ routeFactor: "2,2" }), { ...DEFAULT_PLATFORM_LIMITS, maxRouteFactor: 2 }).payload).toBeNull();
  });

  it("opcional escrito errado dá um aviso só (não duplica)", () => {
    const { issues } = configFromDraft(draft({ minPrice: "abc" }));
    expect(issues.filter((i) => i.field === "minPrice")).toHaveLength(1);
  });

  it("km base maior que o raio é recusado", () => {
    expect(configFromDraft(draft({ baseKm: "40", maxRadiusKm: "30" })).issues.map((i) => i.field)).toContain("baseKm");
  });
});

describe("rascunho ↔ configuração", () => {
  it("ida e volta mantém os valores (vírgula decimal)", () => {
    const { payload } = configFromDraft(draft({ minPrice: "9,9", routeFactor: "1,35" }));
    expect(payload).not.toBeNull();
    const again = draftFromPayload(payload!);
    expect(again).toMatchObject({ basePrice: "8,5", perKmPrice: "1,5", routeFactor: "1,35", minPrice: "9,9", maxPrice: "", estimatedDays: "" });
    expect(configFromDraft(again).payload).toEqual(payload);
  });

  it("loja nova: desligado, com o padrão da plataforma (raio até 30 km, ou o teto se menor)", () => {
    expect(draftFromDefaults()).toMatchObject({ enabled: false, maxRadiusKm: "30", routeFactor: "1,3", rounding: "0" });
    expect(draftFromDefaults({ ...DEFAULT_PLATFORM_LIMITS, maxRadiusKm: 12 }).maxRadiusKm).toBe("12");
  });
});

describe("normalizeDistanceDraft (o que chega do navegador é suspeito)", () => {
  it("ignora campos desconhecidos e tipos errados; corta textos longos", () => {
    const n = normalizeDistanceDraft({ enabled: "true", baseKm: 5, basePrice: "8".repeat(100), rounding: "7", extra: "x", minPrice: "1" });
    expect(n.enabled).toBe(false);
    expect(n.baseKm).toBe("");
    expect(n.basePrice).toHaveLength(20);
    expect(n.rounding).toBe("0");
    expect(n.minPrice).toBe("1");
    expect("extra" in n).toBe(false);
  });
  it("lixo inteiro vira rascunho vazio", () => {
    expect(normalizeDistanceDraft(null).enabled).toBe(false);
    expect(normalizeDistanceDraft("x").basePrice).toBe("");
  });
});

it("o texto de escopo é o decidido (sem prometer precisão)", () => {
  expect(DISTANCE_SCOPE_NOTE).toBe("O preço por km vale para outras cidades. Dentro da sua cidade, use zonas por bairro ou CEP.");
});
