import { describe, expect, it } from "vitest";

import {
  computeHealth,
  countBands,
  healthBand,
  healthBandFromSlug,
  HEALTH_SIGNALS,
  HEALTH_WEIGHTS,
  sortByHealth,
  type HealthInput,
} from "@/features/master/health";

/** Loja saudável de referência: vende, cresce, sem problema. Cada teste muda só o que quer provar. */
const base: HealthInput = {
  ageDays: 200,
  salesCurrentCents: 200_000,
  salesPreviousCents: 150_000,
  daysSinceLastOrder: 1,
  ordersKnown: true,
  overdueOrders: 0,
  activeProducts: 40,
  channelError: false,
  failedBilling: false,
  onboardingComplete: true,
};

describe("K4 — nota de saúde da loja", () => {
  it("os pesos somam 100", () => {
    expect(HEALTH_SIGNALS.reduce((sum, key) => sum + HEALTH_WEIGHTS[key], 0)).toBe(100);
  });

  it("loja saudável de referência: 100, Saudável, sem motivo", () => {
    const result = computeHealth(base);
    expect(result.score).toBe(100);
    expect(result.band).toBe("healthy");
    expect(result.mainReason).toBeNull();
    expect(result.missing).toEqual([]);
  });

  describe("loja nova (carência)", () => {
    it("cadastrada há 2 dias, sem pedido e sem produto: só perde os produtos, e ainda é Saudável", () => {
      const result = computeHealth({
        ...base,
        ageDays: 2,
        salesCurrentCents: 0,
        salesPreviousCents: 0,
        daysSinceLastOrder: null,
        activeProducts: 0,
        onboardingComplete: false,
      });
      // 100 − 15 (nenhum produto ativo); vendas, recência e cadastro têm carência.
      expect(result.score).toBe(85);
      expect(result.band).toBe("healthy");
      expect(result.mainReason).toBe("nenhum produto ativo");
    });

    it("com 10 dias (fora da carência do cadastro) e onboarding aberto perde 5; recência ainda é 3 dias → 0", () => {
      const result = computeHealth({ ...base, ageDays: 10, salesCurrentCents: 0, salesPreviousCents: 0, daysSinceLastOrder: null, onboardingComplete: false });
      // recência: 10 dias sem pedido → (10−7)/23 × 20 = 2,6; vendas: loja com menos de 30 dias → 0; cadastro: −5.
      expect(result.score).toBe(Math.round(100 - 20 * (3 / 23) - 5));
    });
  });

  describe("loja sem dado nenhum (madura e vazia)", () => {
    it("100 dias de casa, nenhum pedido, nenhum produto, cadastro aberto: Em risco com o pior motivo primeiro", () => {
      const result = computeHealth({
        ageDays: 100,
        salesCurrentCents: 0,
        salesPreviousCents: 0,
        daysSinceLastOrder: null,
        ordersKnown: true,
        overdueOrders: 0,
        activeProducts: 0,
        channelError: false,
        failedBilling: false,
        onboardingComplete: false,
      });
      // vendas −25, recência −20 (60+ dias), produtos −15, cadastro −5 → 35.
      expect(result.score).toBe(35);
      expect(result.band).toBe("risk");
      expect(result.mainReason).toBe("sem pedidos online nos últimos 60 dias");
    });

    it("sem nenhum sinal com dado a nota não é cheia: fica no limite de Atenção e diz tudo o que faltou", () => {
      const result = computeHealth({
        ageDays: 100,
        salesCurrentCents: null,
        salesPreviousCents: null,
        daysSinceLastOrder: null,
        ordersKnown: false,
        overdueOrders: null,
        activeProducts: null,
        channelError: null,
        failedBilling: null,
        onboardingComplete: null,
      });
      expect(result.score).toBe(50);
      expect(result.band).toBe("attention");
      expect(result.missing).toHaveLength(HEALTH_SIGNALS.length);
      expect(result.mainReason).toBeNull();
    });

    it("sinal sem dado sai da conta e a nota é reescalada (não esconde o problema dos outros)", () => {
      const result = computeHealth({ ...base, ordersKnown: false, salesCurrentCents: null, salesPreviousCents: null, activeProducts: 0 });
      // Sobram 55 de peso (100 − 25 − 20); perdeu 15 → 100 − 100×15/55 = 72,7 → 73.
      expect(result.score).toBe(73);
      expect(result.missing).toEqual(["sales_trend", "recency"]);
    });
  });

  describe("loja grande em queda", () => {
    const falling: HealthInput = { ...base, salesCurrentCents: 4_000_000, salesPreviousCents: 10_000_000, daysSinceLastOrder: 12, overdueOrders: 7, channelError: true, failedBilling: true };

    it("queda de 60% + 12 dias sem pedido + 7 atrasados + canal com erro + cobrança falhada = Em risco", () => {
      const result = computeHealth(falling);
      // vendas: queda ≥ 50% → −25; recência: (12−7)/23×20 = 4,35; atrasados: −15 (teto 5); canal −10; cobrança −10.
      expect(result.score).toBe(Math.round(100 - 25 - 20 * (5 / 23) - 15 - 10 - 10));
      expect(result.band).toBe("risk");
      expect(result.mainReason).toBe("pedidos online caíram 60% contra os 30 dias anteriores");
    });

    it("queda de 25% perde metade do peso das vendas (12,5) e o motivo traz o percentual inteiro", () => {
      const result = computeHealth({ ...base, salesCurrentCents: 75, salesPreviousCents: 100 });
      expect(result.score).toBe(88); // 100 − 12,5 = 87,5 → 88
      expect(result.mainReason).toBe("pedidos online caíram 25% contra os 30 dias anteriores");
    });

    it("alta de vendas nunca tira nota", () => {
      expect(computeHealth({ ...base, salesCurrentCents: 1_000_000, salesPreviousCents: 100 }).score).toBe(100);
    });

    it("período anterior zerado e atual com venda: sem divisão por zero, sem perda", () => {
      expect(computeHealth({ ...base, salesCurrentCents: 5_000, salesPreviousCents: 0 }).score).toBe(100);
    });
  });

  describe("cada sinal isolado", () => {
    it("recência: 7 dias = 0; 30 dias = 20 inteiros; 45 dias não passa de 20", () => {
      expect(computeHealth({ ...base, daysSinceLastOrder: 7 }).score).toBe(100);
      expect(computeHealth({ ...base, daysSinceLastOrder: 30 }).score).toBe(80);
      expect(computeHealth({ ...base, daysSinceLastOrder: 45 }).score).toBe(80);
      expect(computeHealth({ ...base, daysSinceLastOrder: 21 }).mainReason).toBe("sem pedido online há 21 dias");
    });

    it("recência com loja antiga sem pedido na janela diz 'mais de 60 dias', não o tempo de casa", () => {
      const result = computeHealth({ ...base, ageDays: 400, daysSinceLastOrder: null, salesCurrentCents: 0, salesPreviousCents: 5 });
      expect(result.signals.find((s) => s.signal === "recency")?.reason).toBe("sem pedido online há mais de 60 dias");
    });

    it("pedidos atrasados: 1 = −3; 5 ou mais = −15", () => {
      expect(computeHealth({ ...base, overdueOrders: 1 }).score).toBe(97);
      expect(computeHealth({ ...base, overdueOrders: 5 }).score).toBe(85);
      expect(computeHealth({ ...base, overdueOrders: 50 }).score).toBe(85);
      expect(computeHealth({ ...base, overdueOrders: 2 }).mainReason).toBe("2 pedidos atrasados sem envio");
      expect(computeHealth({ ...base, overdueOrders: 1 }).mainReason).toBe("1 pedido atrasado sem envio");
    });

    it("produtos ativos: 0 = −15; 1–2 = −8; 3–4 = −4; 5+ = 0", () => {
      expect(computeHealth({ ...base, activeProducts: 0 }).score).toBe(85);
      expect(computeHealth({ ...base, activeProducts: 2 }).score).toBe(92);
      expect(computeHealth({ ...base, activeProducts: 4 }).score).toBe(96);
      expect(computeHealth({ ...base, activeProducts: 5 }).score).toBe(100);
      expect(computeHealth({ ...base, activeProducts: 1 }).mainReason).toBe("só 1 produto ativo");
    });

    it("canal com erro −10 e cobrança falhada −10", () => {
      expect(computeHealth({ ...base, channelError: true }).score).toBe(90);
      expect(computeHealth({ ...base, failedBilling: true }).score).toBe(90);
      expect(computeHealth({ ...base, channelError: true, failedBilling: true }).score).toBe(80);
    });

    it("cadastro incompleto só pesa depois de 7 dias", () => {
      expect(computeHealth({ ...base, ageDays: 6, onboardingComplete: false }).score).toBe(100);
      expect(computeHealth({ ...base, ageDays: 7, onboardingComplete: false }).score).toBe(95);
    });

    it("nunca passa de 0 a 100 e é sempre inteiro", () => {
      const worst = computeHealth({
        ageDays: 900,
        salesCurrentCents: 0,
        salesPreviousCents: 9_000_000,
        daysSinceLastOrder: 400,
        ordersKnown: true,
        overdueOrders: 99,
        activeProducts: 0,
        channelError: true,
        failedBilling: true,
        onboardingComplete: false,
      });
      expect(worst.score).toBe(0);
      expect(Number.isInteger(worst.score)).toBe(true);
    });
  });

  describe("faixas e ordenação", () => {
    it("75 é Saudável, 74 é Atenção, 50 é Atenção, 49 é Em risco", () => {
      expect(healthBand(75)).toBe("healthy");
      expect(healthBand(74)).toBe("attention");
      expect(healthBand(50)).toBe("attention");
      expect(healthBand(49)).toBe("risk");
      expect(healthBand(0)).toBe("risk");
      expect(healthBand(100)).toBe("healthy");
    });

    it("slug da URL: só os três valores conhecidos", () => {
      expect(healthBandFromSlug("saudavel")).toBe("healthy");
      expect(healthBandFromSlug("atencao")).toBe("attention");
      expect(healthBandFromSlug("risco")).toBe("risk");
      expect(healthBandFromSlug("qualquer")).toBeNull();
      expect(healthBandFromSlug(undefined)).toBeNull();
    });

    it("lista de risco: menor nota primeiro, empate pelo nome", () => {
      const rows = [
        { score: 40, name: "Zeta" },
        { score: 10, name: "Beta" },
        { score: 40, name: "Alfa" },
      ];
      expect(sortByHealth(rows).map((r) => r.name)).toEqual(["Beta", "Alfa", "Zeta"]);
    });

    it("distribuição por faixa", () => {
      expect(countBands([100, 80, 75, 74, 50, 49, 0])).toEqual({ healthy: 3, attention: 2, risk: 2 });
      expect(countBands([])).toEqual({ healthy: 0, attention: 0, risk: 0 });
    });
  });
});
