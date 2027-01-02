import { describe, expect, it } from "vitest";

import {
  describeSalesTeamError,
  formatDocument,
  formatPercentBps,
  formatPhone,
  normalizeCustomerPhone,
  normalizeDocument,
  normalizeEmail,
  parseCommissionPercent,
  pickupCodeValid,
  validPeriod,
} from "@/features/sales-team/sales-team-schema";

describe("clientes: normalização", () => {
  it("telefone vira E.164 brasileiro; vazio é sem telefone; inválido é recusado", () => {
    expect(normalizeCustomerPhone("(11) 98888-7777")).toBe("+5511988887777");
    expect(normalizeCustomerPhone("+55 21 3333-4444")).toBe("+552133334444");
    expect(normalizeCustomerPhone("  ")).toBeNull();
    expect(normalizeCustomerPhone("123")).toBeUndefined();
    expect(normalizeCustomerPhone("(00) 98888-7777")).toBeUndefined();
    expect(formatPhone("+5511988887777")).toBe("(11) 98888-7777");
  });

  it("CPF e CNPJ conferem o dígito verificador", () => {
    expect(normalizeDocument("123.456.789-09")).toBe("12345678909");
    expect(normalizeDocument("123.456.789-00")).toBeUndefined();
    expect(normalizeDocument("111.111.111-11")).toBeUndefined();
    expect(normalizeDocument("11.222.333/0001-81")).toBe("11222333000181");
    expect(normalizeDocument("11.222.333/0001-80")).toBeUndefined();
    expect(normalizeDocument("")).toBeNull();
    expect(formatDocument("12345678909")).toBe("123.456.789-09");
    expect(formatDocument("11222333000181")).toBe("11.222.333/0001-81");
  });

  it("e-mail em minúsculas e sem espaços", () => {
    expect(normalizeEmail(" Carla@Exemplo.COM ")).toBe("carla@exemplo.com");
    expect(normalizeEmail("sem-arroba")).toBeUndefined();
    expect(normalizeEmail("")).toBeNull();
  });
});

describe("comissão, retirada e período", () => {
  it("percentual de comissão entre 0% e 50%", () => {
    expect(parseCommissionPercent("5")).toBe(500);
    expect(parseCommissionPercent("7,5")).toBe(750);
    expect(parseCommissionPercent("0")).toBe(0);
    expect(parseCommissionPercent("51")).toBeNull();
    expect(parseCommissionPercent("-1")).toBeNull();
    expect(parseCommissionPercent("abc")).toBeNull();
    expect(formatPercentBps(750)).toBe("7,5%");
    expect(formatPercentBps(null)).toBe("—");
  });

  it("código de retirada tem 6 dígitos", () => {
    expect(pickupCodeValid("012345")).toBe(true);
    expect(pickupCodeValid(" 012345 ")).toBe(true);
    expect(pickupCodeValid("12345")).toBe(false);
    expect(pickupCodeValid("12a456")).toBe(false);
  });

  it("período padrão é o mês corrente; intervalos inválidos voltam ao padrão", () => {
    expect(validPeriod(undefined, undefined, "2026-12-22")).toEqual({ from: "2026-12-01", to: "2026-12-22" });
    expect(validPeriod("2026-11-01", "2026-11-30", "2026-12-22")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(validPeriod("2026-12-10", "2026-12-01", "2026-12-22")).toEqual({ from: "2026-12-01", to: "2026-12-22" });
    expect(validPeriod("2024-01-01", "2026-12-22", "2026-12-22")).toEqual({ from: "2026-12-01", to: "2026-12-22" });
  });

  it("mensagens do banco viram texto para o lojista, sem detalhe técnico", () => {
    expect(describeSalesTeamError("quote prices changed")).toMatch(/preços mudaram/);
    expect(describeSalesTeamError("no access to this branch")).toBe("Você não atua nesta filial.");
    expect(describeSalesTeamError("wrong pickup code")).toBe("Código de retirada incorreto.");
    expect(describeSalesTeamError("pickup is waiting for the transfer")).toMatch(/ainda não chegou/);
    expect(describeSalesTeamError('relation "x" does not exist')).toBe("Não foi possível concluir a operação. Tente novamente.");
  });
});
