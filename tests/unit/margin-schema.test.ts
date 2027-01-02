import { describe, expect, it } from "vitest";

import { describeMarginError, formatBps, isMarginChannel, marginPercent, parseNonNegativeCents, parsePercentToBps, validPeriod } from "@/features/margin/margin-schema";

describe("margem: conversões", () => {
  it("percentual em pontos-base", () => {
    expect(parsePercentToBps("14")).toBe(1400);
    expect(parsePercentToBps("14,5")).toBe(1450);
    expect(parsePercentToBps("16.25%")).toBe(1625);
    expect(parsePercentToBps("0")).toBe(0);
    expect(parsePercentToBps("100")).toBe(10000);
    expect(parsePercentToBps("101")).toBeNull();
    expect(parsePercentToBps("-1")).toBeNull();
    expect(parsePercentToBps("abc")).toBeNull();
    expect(parsePercentToBps("14,555")).toBeNull();
    expect(formatBps(1450)).toBe("14,5%");
  });

  it("valores em reais não negativos; vazio é zero", () => {
    expect(parseNonNegativeCents("6,00")).toBe(600);
    expect(parseNonNegativeCents("R$ 1.234,56")).toBe(123456);
    expect(parseNonNegativeCents("")).toBe(0);
    expect(parseNonNegativeCents("-3,00")).toBeNull();
    expect(parseNonNegativeCents("seis")).toBeNull();
  });

  it("margem percentual sobre a receita", () => {
    expect(marginPercent(3500, 10000)).toBe("35,0%");
    expect(marginPercent(-700, 5000)).toBe("-14,0%");
    expect(marginPercent(10, 0)).toBeNull();
  });

  it("período válido até 12 meses; inválido volta ao mês corrente", () => {
    expect(validPeriod("2026-12-01", "2026-12-22", "2026-12-22")).toEqual({ from: "2026-12-01", to: "2026-12-22" });
    expect(validPeriod("2026-12-22", "2026-12-01", "2026-12-22")).toEqual({ from: "2026-12-01", to: "2026-12-22" });
    expect(validPeriod("2024-01-01", "2026-12-22", "2026-12-22")).toEqual({ from: "2026-12-01", to: "2026-12-22" });
    expect(validPeriod("x", undefined, "2026-12-22")).toEqual({ from: "2026-12-01", to: "2026-12-22" });
  });

  it("canais e mensagens", () => {
    expect(isMarginChannel("mercadolivre")).toBe(true);
    expect(isMarginChannel("ifood")).toBe(false);
    expect(describeMarginError("insufficient permission for margin")).toBe("Você não tem permissão para esta ação.");
    expect(describeMarginError("syntax error")).toBe("Não foi possível concluir. Tente de novo.");
  });
});
