import { describe, expect, it } from "vitest";

import { draftFromZone, EMPTY_DRAFT_ZONE, parseMoneyText, zonesFromDrafts, zonesToRpcPayload, type DraftZone } from "@/features/shipping/zones-draft";

const ok = (over: Partial<DraftZone> = {}): DraftZone => ({ ...EMPTY_DRAFT_ZONE, name: "Centro", price: "8,50", zipRanges: "01000-000 a 01999-999", ...over });

describe("parseMoneyText", () => {
  it.each([["8,50", 8.5], ["8.5", 8.5], ["1.250,00", 1250], [" R$ 8 ", 8], ["0", 0], ["", null]])("%j → %j", (raw, expected) => expect(parseMoneyText(raw)).toBe(expected));
  it.each(["abc", "-3", "8,5,0", "1e3"])("%j não é dinheiro", (raw) => expect(parseMoneyText(raw)).toBeNaN());
});

describe("zonesFromDrafts", () => {
  it("zona simples por faixa de CEP", () => {
    const { zones, issues } = zonesFromDrafts([ok({ estimatedDays: "1", minOrder: "50", freeAbove: "200" })]);
    expect(issues).toEqual([]);
    expect(zones[0]).toMatchObject({ name: "Centro", price: 8.5, estimatedDays: 1, minOrder: 50, freeAbove: 200, zipRanges: [{ from: 1000000, to: 1999999 }], active: true });
  });

  it("preço vazio é erro (nunca vira frete grátis por engano); '0' é grátis de propósito", () => {
    expect(zonesFromDrafts([ok({ price: "" })]).issues.map((i) => i.code)).toContain("price_invalid");
    expect(zonesFromDrafts([ok({ price: "0" })]).issues).toEqual([]);
  });

  it("faixa ilegível vira aviso com o texto que a pessoa digitou", () => {
    const { issues } = zonesFromDrafts([ok({ zipRanges: "01000-000 a 01999-999\nabc" })]);
    expect(issues).toEqual([expect.objectContaining({ zoneIndex: 0, code: "range_invalid", message: expect.stringContaining('"abc"') })]);
  });

  it("bairro exige cidade e UF; com eles, normaliza e tira repetidos", () => {
    expect(zonesFromDrafts([ok({ zipRanges: "", neighborhoods: "Vila Mariana" })]).issues.map((i) => i.code)).toContain("neighborhood_needs_city");
    const { zones, issues } = zonesFromDrafts([ok({ zipRanges: "", neighborhoods: "Vila Mariana\nvila  mariana\nÁgua Branca", city: "São Paulo", state: "sp" })]);
    expect(issues).toEqual([]);
    expect(zones[0]).toMatchObject({ neighborhoods: ["vila mariana", "agua branca"], city: "São Paulo", state: "SP" });
  });

  it("sobreposição entre zonas ativas aponta a segunda; zona desativada não conta", () => {
    const a = ok();
    const b = ok({ name: "Sul", zipRanges: "01500-000 a 02500-000" });
    expect(zonesFromDrafts([a, b]).issues).toEqual([expect.objectContaining({ zoneIndex: 1, code: "zip_overlap" })]);
    expect(zonesFromDrafts([a, { ...b, active: false }]).issues).toEqual([]);
  });

  it("prazo e mínimo inválidos", () => {
    expect(zonesFromDrafts([ok({ estimatedDays: "1,5" })]).issues.map((i) => i.code)).toContain("days_invalid");
    expect(zonesFromDrafts([ok({ minOrder: "0" })]).issues.map((i) => i.code)).toContain("min_order_invalid");
  });
});

describe("ida e volta", () => {
  it("zona gravada → texto → zona, sem perder nada", () => {
    const { zones } = zonesFromDrafts([ok({ id: "z1", estimatedDays: "0", freeAbove: "199,90", zipRanges: "01000-000 a 01999-999\n02000-000" })]);
    const again = zonesFromDrafts([draftFromZone(zones[0]!)]).zones[0]!;
    expect(again).toEqual(zones[0]);
    expect(zonesToRpcPayload(zones)[0]).toMatchObject({ id: "z1", estimatedDays: 0, freeAbove: 199.9, zipRanges: [{ from: 1000000, to: 1999999 }, { from: 2000000, to: 2000000 }] });
  });
});
