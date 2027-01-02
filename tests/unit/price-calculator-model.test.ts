import { describe, expect, it } from "vitest";

import {
  DEFAULT_MINIMUM_MARGIN_BPS,
  MAX_SAVED_QUOTES,
  deleteQuote,
  initialChannel,
  isChannelIncomplete,
  loadMinimumBps,
  loadQuotes,
  parseChannel,
  parseCosts,
  parseMoneyField,
  parsePercentField,
  referenceBands,
  saveMinimumBps,
  saveQuote,
  type ChannelInput,
  type SavedQuote,
} from "@/features/margin/price-calculator-model";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    data,
  };
}

const formatDate = (iso: string) => iso.slice(0, 10);

describe("campos de texto → números", () => {
  it("dinheiro: vazio é 0, vírgula e ponto, negativo e lixo são recusados", () => {
    expect(parseMoneyField("")).toBe(0);
    expect(parseMoneyField("12,50")).toBe(1250);
    expect(parseMoneyField("R$ 1.234,56")).toBe(123456);
    expect(parseMoneyField("-1")).toBeNull();
    expect(parseMoneyField("abc")).toBeNull();
  });

  it("percentual: vazio é 0, 14,5% vira 1450, fora de 0–100 é recusado", () => {
    expect(parsePercentField("")).toBe(0);
    expect(parsePercentField("14,5%")).toBe(1450);
    expect(parsePercentField("101")).toBeNull();
    expect(parsePercentField("x")).toBeNull();
  });

  it("parseCosts acusa o primeiro campo inválido", () => {
    expect(parseCosts({ cost: "40", packaging: "2", other: "", tax: "4", ads: "" })).toEqual({
      ok: true,
      value: { costCents: 4000, packagingCents: 200, otherCents: 0, taxBps: 400, adsBps: 0 },
    });
    expect(parseCosts({ cost: "40", packaging: "2", other: "", tax: "400", ads: "" })).toEqual({ ok: false, field: "tax" });
    expect(parseCosts({ cost: "-3", packaging: "", other: "", tax: "", ads: "" })).toEqual({ ok: false, field: "cost" });
  });
});

describe("canal → configuração da conta", () => {
  const base: ChannelInput = { key: "shopee", label: "Shopee", commission: "14", fixedFee: "", shipping: "", bands: [], source: "reference", note: "" };

  it("faixas ficam em ordem e cada uma termina onde a próxima começa; campo vazio herda do canal", () => {
    const result = parseChannel({
      ...base,
      bands: [
        { from: "80", commission: "14", fixedFee: "16", shipping: "" },
        { from: "0", commission: "20", fixedFee: "4,50", shipping: "" },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.params).toEqual({ commissionBps: 1400, fixedFeeCents: 0, shippingCents: 0 });
    expect(result.value.bands).toEqual([
      { fromCents: 0, toCents: 8000, commissionBps: 2000, fixedFeeCents: 450, shippingCents: undefined },
      { fromCents: 8000, toCents: null, commissionBps: 1400, fixedFeeCents: 1600, shippingCents: undefined },
    ]);
  });

  it("faixa repetida ou valor inválido é recusado", () => {
    expect(parseChannel({ ...base, bands: [{ from: "10", commission: "", fixedFee: "", shipping: "" }, { from: "10", commission: "", fixedFee: "", shipping: "" }] })).toEqual({ ok: false, field: "bands" });
    expect(parseChannel({ ...base, bands: [{ from: "x", commission: "", fixedFee: "", shipping: "" }] })).toEqual({ ok: false, field: "bands" });
    expect(parseChannel({ ...base, commission: "abc" })).toEqual({ ok: false, field: "commission" });
  });

  it("a predefinição da Shopee é editável e tem 4 faixas; a do Mercado Livre só tem a divisa de R$ 79, sem valores", () => {
    expect(referenceBands("shopee")).toHaveLength(4);
    const ml = referenceBands("mercadolivre");
    expect(ml.map((b) => b.from)).toEqual(["0", "79"]);
    expect(ml.every((b) => !b.commission && !b.fixedFee && !b.shipping)).toBe(true);
    expect(referenceBands("site")).toEqual([]);
  });
});

describe("canal inicial", () => {
  const rule = { channel: "mercadolivre" as const, commissionBps: 1400, fixedFeeCents: 500, shippingCostCents: 600, validFrom: "2026-11-05T00:00:00Z" };

  it("com regra em Margem, usa a regra e não carrega faixas de referência", () => {
    const channel = initialChannel("mercadolivre", "Mercado Livre", rule, formatDate);
    expect(channel).toMatchObject({ source: "rule", commission: "14", fixedFee: "5,00", shipping: "6,00", bands: [] });
    expect(channel.note).toContain("2026-11-05");
  });

  it("marketplace sem regra começa na referência; site e balcão sem regra começam vazios", () => {
    expect(initialChannel("shopee", "Shopee", null, formatDate)).toMatchObject({ source: "reference", commission: "14" });
    expect(initialChannel("mercadolivre", "Mercado Livre", null, formatDate)).toMatchObject({ source: "reference", commission: "" });
    expect(initialChannel("site", "Site", null, formatDate)).toMatchObject({ source: "empty", bands: [] });
  });

  it("Mercado Livre sem regra e sem nenhum valor é 'incompleto'; com comissão deixa de ser; site nunca é", () => {
    const ml = initialChannel("mercadolivre", "Mercado Livre", null, formatDate);
    expect(isChannelIncomplete(ml)).toBe(true);
    expect(isChannelIncomplete({ ...ml, commission: "12" })).toBe(false);
    expect(isChannelIncomplete(initialChannel("site", "Site", null, formatDate))).toBe(false);
    expect(isChannelIncomplete(initialChannel("shopee", "Shopee", null, formatDate))).toBe(false);
  });
});

describe("cotações e margem mínima no navegador", () => {
  const quote = (id: string): SavedQuote => ({
    id,
    savedAt: "2027-01-02T10:00:00.000Z",
    label: `Cotação ${id}`,
    costs: { cost: "40", packaging: "2", other: "", tax: "4", ads: "" },
    mode: "margin",
    price: "",
    margin: "20",
    rounding: "90",
    channel: "mercadolivre",
    summary: { priceCents: 8590, profitCents: 1800, marginBps: 2095 },
  });

  it("guarda no topo, sem repetir, e mantém só as últimas 10", () => {
    const storage = memoryStorage();
    for (let i = 1; i <= 12; i += 1) saveQuote(storage, "t1", quote(String(i)));
    const list = loadQuotes(storage, "t1");
    expect(list).toHaveLength(MAX_SAVED_QUOTES);
    expect(list[0]?.id).toBe("12");
    expect(list.at(-1)?.id).toBe("3");
    saveQuote(storage, "t1", quote("5"));
    expect(loadQuotes(storage, "t1").filter((q) => q.id === "5")).toHaveLength(1);
    expect(loadQuotes(storage, "t1")[0]?.id).toBe("5");
  });

  it("cada loja tem a sua lista", () => {
    const storage = memoryStorage();
    saveQuote(storage, "loja-a", quote("1"));
    expect(loadQuotes(storage, "loja-b")).toEqual([]);
  });

  it("apaga uma cotação", () => {
    const storage = memoryStorage();
    saveQuote(storage, "t1", quote("1"));
    saveQuote(storage, "t1", quote("2"));
    expect(deleteQuote(storage, "t1", "1").map((q) => q.id)).toEqual(["2"]);
  });

  it("JSON quebrado, lixo e armazenamento indisponível viram lista vazia, sem erro", () => {
    expect(loadQuotes(memoryStorage({ "os:calc:quotes:t1": "{nao é json" }), "t1")).toEqual([]);
    expect(loadQuotes(memoryStorage({ "os:calc:quotes:t1": JSON.stringify([{ id: 1 }, "x", null]) }), "t1")).toEqual([]);
    expect(loadQuotes(null, "t1")).toEqual([]);
    const throwing = { getItem: () => { throw new Error("bloqueado"); } };
    expect(loadQuotes(throwing, "t1")).toEqual([]);
  });

  it("margem mínima: padrão 10%, guarda e valida", () => {
    const storage = memoryStorage();
    expect(loadMinimumBps(storage, "t1")).toBe(DEFAULT_MINIMUM_MARGIN_BPS);
    saveMinimumBps(storage, "t1", 1500);
    expect(loadMinimumBps(storage, "t1")).toBe(1500);
    expect(loadMinimumBps(memoryStorage({ "os:calc:minimum:t1": "99999" }), "t1")).toBe(DEFAULT_MINIMUM_MARGIN_BPS);
    expect(loadMinimumBps(memoryStorage({ "os:calc:minimum:t1": "abc" }), "t1")).toBe(DEFAULT_MINIMUM_MARGIN_BPS);
    expect(loadMinimumBps(null, "t1")).toBe(DEFAULT_MINIMUM_MARGIN_BPS);
  });
});
