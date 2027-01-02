import { describe, expect, it } from "vitest";

import {
  type DeliveryZone,
  formatZipRange,
  matchZone,
  normalizeText,
  normalizeZip,
  parseNeighborhoods,
  parseZipRange,
  parseZipRanges,
  quoteZone,
  validateZones,
} from "@/features/shipping/own-delivery-zones";

const zone = (over: Partial<DeliveryZone> = {}): DeliveryZone => ({
  name: "Centro",
  price: 8,
  estimatedDays: 1,
  minOrder: null,
  freeAbove: null,
  zipRanges: [{ from: 1000000, to: 1999999 }],
  neighborhoods: [],
  city: null,
  state: null,
  active: true,
  ...over,
});

describe("CEP e texto", () => {
  it("normaliza o CEP: aceita máscara e espaços, recusa o que não tem 8 dígitos", () => {
    expect(normalizeZip("01310-100")).toBe("01310100");
    expect(normalizeZip(" 01310100 ")).toBe("01310100");
    expect(normalizeZip("1310100")).toBeNull();
    expect(normalizeZip("013101000")).toBeNull();
    expect(normalizeZip("abc")).toBeNull();
    expect(normalizeZip(null)).toBeNull();
  });

  it("normaliza bairro e cidade: sem acento, minúsculas, espaços colapsados", () => {
    expect(normalizeText("  São   João  ")).toBe("sao joao");
    expect(normalizeText("Jardim Ângela")).toBe("jardim angela");
    expect(normalizeText(null)).toBe("");
  });

  it("lê faixas em vários formatos e recusa o que não é faixa", () => {
    expect(parseZipRange("01000-000 a 01999-999")).toEqual({ from: 1000000, to: 1999999 });
    expect(parseZipRange("01000000-01999999")).toEqual({ from: 1000000, to: 1999999 });
    expect(parseZipRange("01000-000 até 01999-999")).toEqual({ from: 1000000, to: 1999999 });
    expect(parseZipRange("01310-100")).toEqual({ from: 1310100, to: 1310100 });
    expect(parseZipRange("01999-999 a 01000-000")).toBeNull();
    expect(parseZipRange("01000-000 a 01500-000 a 01999-999")).toBeNull();
    expect(parseZipRange("entrega no centro 01000-000")).toBeNull();
    expect(parseZipRange("1000-000")).toBeNull();
    expect(parseZipRange("")).toBeNull();
  });

  it("lê várias linhas e separa as inválidas; bairros sem repetir", () => {
    const { ranges, invalid } = parseZipRanges("01000-000 a 01999-999\n\n02000-000;lixo\n");
    expect(ranges).toEqual([{ from: 1000000, to: 1999999 }, { from: 2000000, to: 2000000 }]);
    expect(invalid).toEqual(["lixo"]);
    expect(parseNeighborhoods("Centro\nJardim Ângela; centro\n  ")).toEqual(["centro", "jardim angela"]);
  });

  it("escreve a faixa de volta", () => {
    expect(formatZipRange({ from: 1000000, to: 1999999 })).toBe("01000-000 a 01999-999");
    expect(formatZipRange({ from: 1310100, to: 1310100 })).toBe("01310-100");
  });
});

describe("validateZones", () => {
  it("lista válida não tem problema", () => {
    expect(validateZones([zone(), zone({ name: "Norte", zipRanges: [{ from: 2000000, to: 2999999 }] })])).toEqual([]);
  });

  it("recusa zona sem nome, preço ruim, prazo ruim, mínimo e frete grátis ruins", () => {
    const codes = validateZones([zone({ name: " ", price: -1, estimatedDays: 99, minOrder: 0, freeAbove: -5 })]).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["name_required", "price_invalid", "days_invalid", "min_order_invalid", "free_above_invalid"]));
  });

  it("recusa preço com mais de duas casas e acima do teto", () => {
    expect(validateZones([zone({ price: 8.005 })]).map((i) => i.code)).toContain("price_invalid");
    expect(validateZones([zone({ price: 100000 })]).map((i) => i.code)).toContain("price_invalid");
    expect(validateZones([zone({ price: 0 })])).toEqual([]);
  });

  it("exige área: faixa ou bairro", () => {
    expect(validateZones([zone({ zipRanges: [] })]).map((i) => i.code)).toEqual(["area_required"]);
  });

  it("bairro exige cidade e UF", () => {
    const base = zone({ zipRanges: [], neighborhoods: ["centro"] });
    expect(validateZones([base]).map((i) => i.code)).toEqual(["neighborhood_needs_city"]);
    expect(validateZones([{ ...base, city: "Campinas", state: "SP" }])).toEqual([]);
    expect(validateZones([{ ...base, city: "Campinas", state: "São Paulo" }]).map((i) => i.code)).toEqual(["neighborhood_needs_city"]);
  });

  it("faixa invertida ou fora de 8 dígitos é inválida", () => {
    expect(validateZones([zone({ zipRanges: [{ from: 5, to: 1 }] })]).map((i) => i.code)).toContain("range_invalid");
    expect(validateZones([zone({ zipRanges: [{ from: 0, to: 100000000 }] })]).map((i) => i.code)).toContain("range_invalid");
  });

  it("sobreposição entre zonas ativas: limite tocado conta, faixa vizinha não", () => {
    const a = zone({ name: "A", zipRanges: [{ from: 1000000, to: 1999999 }] });
    const touching = zone({ name: "B", zipRanges: [{ from: 1999999, to: 2500000 }] });
    const adjacent = zone({ name: "C", zipRanges: [{ from: 2000000, to: 2500000 }] });
    expect(validateZones([a, touching])).toEqual([expect.objectContaining({ zoneIndex: 1, code: "zip_overlap" })]);
    expect(validateZones([a, adjacent])).toEqual([]);
  });

  it("zona desativada não entra na conta de sobreposição", () => {
    const a = zone({ name: "A" });
    const b = zone({ name: "B", active: false });
    expect(validateZones([a, b])).toEqual([]);
  });

  it("mesmo bairro na mesma cidade em duas zonas é sobreposição; em outra cidade, não", () => {
    const sp = (name: string, city: string) => zone({ name, zipRanges: [], neighborhoods: ["centro"], city, state: "SP" });
    expect(validateZones([sp("A", "Campinas"), sp("B", "Campinas")]).map((i) => i.code)).toEqual(["neighborhood_overlap"]);
    expect(validateZones([sp("A", "Campinas"), sp("B", "Sumaré")])).toEqual([]);
    expect(validateZones([sp("A", "São Paulo"), sp("B", "SAO PAULO")]).map((i) => i.code)).toEqual(["neighborhood_overlap"]);
  });

  it("limita a quantidade de zonas", () => {
    const many = Array.from({ length: 21 }, (_, i) => zone({ name: `Z${i}`, zipRanges: [{ from: i * 100, to: i * 100 + 50 }] }));
    expect(validateZones(many).map((i) => i.code)).toContain("too_many_zones");
  });
});

describe("matchZone", () => {
  const centro = zone({ name: "Centro", zipRanges: [{ from: 1000000, to: 1999999 }] });
  const bairros = zone({ name: "Bairros", zipRanges: [], neighborhoods: ["jardim angela"], city: "São Paulo", state: "SP", price: 12 });
  const zones = [centro, bairros];

  it("acha pela faixa, com limites inclusivos", () => {
    expect(matchZone(zones, { zip: "01000-000" })?.name).toBe("Centro");
    expect(matchZone(zones, { zip: "01999999" })?.name).toBe("Centro");
    expect(matchZone(zones, { zip: "02000-000" })).toBeNull();
    expect(matchZone(zones, { zip: "00999999" })).toBeNull();
  });

  it("CEP inválido nunca casa", () => {
    expect(matchZone(zones, { zip: "123" })).toBeNull();
    expect(matchZone(zones, { zip: "" })).toBeNull();
  });

  it("acha pelo bairro só quando o servidor conhece cidade, UF e bairro do CEP", () => {
    const loc = { zip: "04900-000", city: "São Paulo", state: "SP", neighborhood: "Jardim Ângela" };
    expect(matchZone(zones, loc)?.name).toBe("Bairros");
    expect(matchZone(zones, { zip: "04900-000" })).toBeNull();
    expect(matchZone(zones, { ...loc, neighborhood: null })).toBeNull();
    expect(matchZone(zones, { ...loc, city: "Osasco" })).toBeNull();
    expect(matchZone(zones, { ...loc, state: "RJ" })).toBeNull();
  });

  it("zona desativada não atende", () => {
    expect(matchZone([{ ...centro, active: false }], { zip: "01310-100" })).toBeNull();
  });

  it("a faixa de CEP tem preferência sobre o bairro", () => {
    const both = [bairros, { ...centro, price: 5 }];
    expect(matchZone(both, { zip: "01310-100", city: "São Paulo", state: "SP", neighborhood: "Jardim Ângela" })?.price).toBe(5);
  });
});

describe("quoteZone", () => {
  it("cobra o preço da zona sem frete grátis", () => {
    expect(quoteZone(zone({ price: 8 }), 100)).toEqual({ price: 8, free: false, missingForFree: null, minOrder: null, belowMinimum: false });
  });

  it("frete grátis no limite exato e acima; abaixo mostra quanto falta", () => {
    const z = zone({ price: 8, freeAbove: 150 });
    expect(quoteZone(z, 150)).toMatchObject({ price: 0, free: true, missingForFree: null });
    expect(quoteZone(z, 200)).toMatchObject({ price: 0, free: true });
    expect(quoteZone(z, 149.99)).toMatchObject({ price: 8, free: false, missingForFree: 0.01 });
    expect(quoteZone(z, 100.1)).toMatchObject({ missingForFree: 49.9 });
  });

  it("pedido mínimo: abaixo dele a zona não vende; no valor exato vende", () => {
    const z = zone({ minOrder: 50 });
    expect(quoteZone(z, 49.99).belowMinimum).toBe(true);
    expect(quoteZone(z, 50).belowMinimum).toBe(false);
    expect(quoteZone(z, 50).minOrder).toBe(50);
  });
});
