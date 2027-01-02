import { describe, expect, it } from "vitest";

import {
  bandNotice,
  compareChannels,
  computeBreakdown,
  marginLevel,
  paramsAt,
  priceForMargin,
  roundUpToEnding,
  type CalcCosts,
  type ChannelParams,
  type PriceBand,
} from "@/features/margin/price-calculator";

const COSTS: CalcCosts = { costCents: 4000, packagingCents: 200, otherCents: 0, taxBps: 400, adsBps: 0 };
const ML: ChannelParams = { commissionBps: 1400, fixedFeeCents: 500, shippingCents: 600 };
const NONE: ChannelParams = { commissionBps: 0, fixedFeeCents: 0, shippingCents: 0 };

describe("computeBreakdown (modo 'tenho o preço')", () => {
  it("bate com a conta feita à mão, centavo a centavo", () => {
    // preço 100,00: comissão 14,00 + imposto 4,00 + taxa 5,00 + frete 6,00 + custo 40,00 + embalagem 2,00 = 71,00 → sobra 29,00
    const b = computeBreakdown(10000, COSTS, ML);
    expect(b).toMatchObject({ commissionCents: 1400, taxCents: 400, adsCents: 0, fixedFeeCents: 500, shippingCents: 600, profitCents: 2900, marginBps: 2900 });
    expect(b.markup).toBe(2.5);
  });

  it("a cascata soma exatamente o lucro (arredondamento por item)", () => {
    for (const price of [999, 1234, 7899, 7900, 15001, 33333]) {
      const b = computeBreakdown(price, { ...COSTS, adsBps: 333 }, ML);
      const sum = b.costCents + b.packagingCents + b.otherCents + b.commissionCents + b.taxCents + b.adsCents + b.fixedFeeCents + b.shippingCents;
      expect(price - sum).toBe(b.profitCents);
    }
  });

  it("prejuízo dá lucro negativo; preço zero não divide", () => {
    expect(computeBreakdown(3000, COSTS, ML).profitCents).toBeLessThan(0);
    const zero = computeBreakdown(0, COSTS, ML);
    expect(zero.marginBps).toBeNull();
  });

  it("custo zero não tem markup", () => {
    expect(computeBreakdown(5000, { ...COSTS, costCents: 0 }, NONE).markup).toBeNull();
  });
});

describe("priceForMargin (modo 'quero esta margem')", () => {
  it("caso de referência: margem 20% no Mercado Livre", () => {
    // (4000 + 200 + 500 + 600) ÷ (1 − 0,14 − 0,04 − 0,20) = 5300 ÷ 0,62 = 8548,39 → 85,49
    const r = priceForMargin(COSTS, ML, 2000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.priceCents).toBeGreaterThanOrEqual(8548);
    expect(r.priceCents).toBeLessThanOrEqual(8550);
    expect(r.breakdown.marginBps).toBeGreaterThanOrEqual(2000);
  });

  it("propriedade: o preço sugerido, aplicado no outro modo, devolve a margem pedida (tolerância de 1 centavo)", () => {
    for (const target of [0, 500, 1000, 1500, 2000, 3000, 4000]) {
      for (const costCents of [1, 99, 1990, 5000, 123456]) {
        for (const params of [NONE, ML, { commissionBps: 2000, fixedFeeCents: 400, shippingCents: 0 }]) {
          const costs: CalcCosts = { ...COSTS, costCents };
          const r = priceForMargin(costs, params, target);
          if (!r.ok) continue;
          const back = computeBreakdown(r.priceCents, costs, params);
          // atinge a margem pedida...
          expect(back.profitCents * 10000).toBeGreaterThanOrEqual(target * back.priceCents);
          // ...e um centavo a menos já não atingiria (é o menor preço possível)
          const below = computeBreakdown(r.priceCents - 1, costs, params);
          expect(below.profitCents * 10000 >= target * below.priceCents).toBe(false);
        }
      }
    }
  });

  it("conta impossível: comissão + imposto + anúncios + margem ≥ 100%", () => {
    expect(priceForMargin(COSTS, { ...ML, commissionBps: 7000 }, 3000)).toEqual({ ok: false, reason: "impossible" });
    // exatamente 100% também não fecha (denominador zero)
    expect(priceForMargin({ ...COSTS, taxBps: 0 }, { ...ML, commissionBps: 7000 }, 3000)).toEqual({ ok: false, reason: "impossible" });
  });

  it("margem de 100% ou mais e valores inválidos são recusados", () => {
    expect(priceForMargin(COSTS, ML, 10000)).toEqual({ ok: false, reason: "invalid" });
    expect(priceForMargin(COSTS, ML, -1)).toEqual({ ok: false, reason: "invalid" });
    expect(priceForMargin({ ...COSTS, costCents: -1 }, ML, 1000)).toEqual({ ok: false, reason: "invalid" });
    expect(priceForMargin({ ...COSTS, costCents: 10.5 }, ML, 1000)).toEqual({ ok: false, reason: "invalid" });
  });

  it("sem nenhum custo não há preço a sugerir", () => {
    expect(priceForMargin({ costCents: 0, packagingCents: 0, otherCents: 0, taxBps: 0, adsBps: 0 }, NONE, 1000)).toEqual({ ok: false, reason: "no_cost" });
  });

  it("sem comissão nem taxas: margem 50% dobra o custo", () => {
    const r = priceForMargin({ costCents: 5000, packagingCents: 0, otherCents: 0, taxBps: 0, adsBps: 0 }, NONE, 5000);
    expect(r).toMatchObject({ ok: true, priceCents: 10000 });
  });
});

describe("arredondamento ,90 / ,99", () => {
  it("sobe para o próximo final, nunca desce", () => {
    expect(roundUpToEnding(8548, "90")).toBe(8590);
    expect(roundUpToEnding(8590, "90")).toBe(8590);
    expect(roundUpToEnding(8591, "90")).toBe(8690);
    expect(roundUpToEnding(8548, "99")).toBe(8599);
    expect(roundUpToEnding(8600, "99")).toBe(8699);
    expect(roundUpToEnding(8548, "none")).toBe(8548);
  });

  it("o preço arredondado continua atingindo a margem pedida", () => {
    for (const rounding of ["90", "99"] as const) {
      const r = priceForMargin(COSTS, ML, 2000, { rounding });
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.priceCents % 100).toBe(rounding === "90" ? 90 : 99);
      expect(r.breakdown.marginBps ?? 0).toBeGreaterThanOrEqual(2000);
    }
  });
});

describe("faixas de preço do canal", () => {
  // Modelo parecido com o de marketplace: abaixo de R$ 79 cobra taxa fixa; a partir de R$ 79 não cobra taxa fixa e paga frete.
  const BANDS: PriceBand[] = [
    { fromCents: 0, toCents: 7900, fixedFeeCents: 650, shippingCents: 0 },
    { fromCents: 7900, toCents: null, fixedFeeCents: 0, shippingCents: 1800 },
  ];
  const BASE: ChannelParams = { commissionBps: 1400, fixedFeeCents: 0, shippingCents: 0 };

  it("paramsAt escolhe a faixa que contém o preço (fim exclusivo)", () => {
    expect(paramsAt(BASE, BANDS, 7899)).toMatchObject({ fixedFeeCents: 650, shippingCents: 0 });
    expect(paramsAt(BASE, BANDS, 7900)).toMatchObject({ fixedFeeCents: 0, shippingCents: 1800 });
    expect(paramsAt(BASE, [], 7900)).toEqual(BASE);
  });

  it("faixa sem campo herda o valor do canal", () => {
    const bands: PriceBand[] = [{ fromCents: 5000, toCents: null, commissionBps: 2000 }];
    expect(paramsAt(BASE, bands, 6000)).toEqual({ commissionBps: 2000, fixedFeeCents: 0, shippingCents: 0 });
    expect(paramsAt(BASE, bands, 4999)).toEqual(BASE);
  });

  it("o preço sugerido usa a faixa em que ele cai, e a conta fecha com ela", () => {
    const costs: CalcCosts = { costCents: 3000, packagingCents: 0, otherCents: 0, taxBps: 0, adsBps: 0 };
    const r = priceForMargin(costs, BASE, 2000, { bands: BANDS });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const band = paramsAt(BASE, BANDS, r.priceCents);
    expect(r.breakdown.fixedFeeCents).toBe(band.fixedFeeCents);
    expect(r.breakdown.shippingCents).toBe(band.shippingCents);
    expect(r.breakdown.marginBps ?? 0).toBeGreaterThanOrEqual(2000);
  });

  it("escolhe o menor preço entre as regiões, sem ficar preso na primeira", () => {
    // Na faixa de baixo (< 79) a taxa fixa é alta e a margem só fecha acima de 79; o menor preço válido está na faixa de cima.
    const costs: CalcCosts = { costCents: 5500, packagingCents: 0, otherCents: 0, taxBps: 0, adsBps: 0 };
    const r = priceForMargin(costs, BASE, 1000, { bands: BANDS });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const all: number[] = [];
    for (let p = 1; p < 30000; p += 1) {
      const b = computeBreakdown(p, costs, BASE, BANDS);
      if (b.profitCents * 10000 >= 1000 * b.priceCents) all.push(p);
    }
    expect(r.priceCents).toBe(all[0]);
  });

  it("aviso de faixa: R$ 78,90 contra R$ 79,00 mostra os dois lados", () => {
    const costs: CalcCosts = { costCents: 3000, packagingCents: 0, otherCents: 0, taxBps: 0, adsBps: 0 };
    const notice = bandNotice(7890, costs, BASE, BANDS);
    expect(notice).not.toBeNull();
    expect(notice?.boundaryCents).toBe(7900);
    expect(notice?.side).toBe("below");
    expect(notice?.justBelow.priceCents).toBe(7899);
    expect(notice?.atBoundary.priceCents).toBe(7900);
    expect(notice?.justBelow.fixedFeeCents).toBe(650);
    expect(notice?.atBoundary.shippingCents).toBe(1800);
  });

  it("aviso de faixa: lado de cima e distante", () => {
    const costs: CalcCosts = { costCents: 3000, packagingCents: 0, otherCents: 0, taxBps: 0, adsBps: 0 };
    expect(bandNotice(7910, costs, BASE, BANDS)?.side).toBe("above");
    expect(bandNotice(20000, costs, BASE, BANDS)).toBeNull();
    expect(bandNotice(7890, costs, BASE, [])).toBeNull();
  });
});

describe("semáforo de margem", () => {
  it("vermelho no prejuízo, amarelo abaixo do mínimo, verde a partir do mínimo", () => {
    expect(marginLevel({ profitCents: -1, marginBps: -10 }, 1000)).toBe("loss");
    expect(marginLevel({ profitCents: 500, marginBps: 999 }, 1000)).toBe("low");
    expect(marginLevel({ profitCents: 500, marginBps: 1000 }, 1000)).toBe("good");
    expect(marginLevel({ profitCents: 0, marginBps: 0 }, 1000)).toBe("low");
    expect(marginLevel({ profitCents: 0, marginBps: null }, 0)).toBe("low");
  });
});

describe("compareChannels", () => {
  const channels = [
    { key: "site", label: "Site", params: NONE, bands: [] },
    { key: "mercadolivre", label: "Mercado Livre", params: ML, bands: [] },
    { key: "impossivel", label: "Impossível", params: { commissionBps: 9000, fixedFeeCents: 0, shippingCents: 0 }, bands: [] },
  ];

  it("com o preço dado calcula o lucro em cada canal", () => {
    const rows = compareChannels(COSTS, channels, { kind: "price", priceCents: 10000 });
    expect(rows).toHaveLength(3);
    const ml = rows.find((r) => r.key === "mercadolivre");
    expect(ml?.result.ok && ml.result.breakdown.profitCents).toBe(2900);
    const site = rows.find((r) => r.key === "site");
    expect(site?.result.ok && site.result.breakdown.profitCents).toBe(5400);
  });

  it("com a margem pedida sugere o preço por canal e marca o impossível", () => {
    const rows = compareChannels(COSTS, channels, { kind: "margin", marginBps: 2000, rounding: "90" });
    const site = rows.find((r) => r.key === "site");
    const ml = rows.find((r) => r.key === "mercadolivre");
    expect(site?.result.ok && ml?.result.ok).toBe(true);
    if (site?.result.ok && ml?.result.ok) expect(ml.result.priceCents).toBeGreaterThan(site.result.priceCents);
    expect(rows.find((r) => r.key === "impossivel")?.result).toEqual({ ok: false, reason: "impossible" });
  });

  it("preço inválido no modo preço", () => {
    const rows = compareChannels(COSTS, channels, { kind: "price", priceCents: 0 });
    expect(rows.every((r) => !r.result.ok)).toBe(true);
  });
});
