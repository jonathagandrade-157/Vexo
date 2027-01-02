import { describe, expect, it } from "vitest";

import { describePurchaseError, parseMoneyToCents, parsePaymentTerms, receiveSchema, supplierSchema } from "@/features/purchases/purchase-schema";

describe("compras: dinheiro e condição de pagamento", () => {
  it("converte valores em reais para centavos sem erro de ponto flutuante", () => {
    expect(parseMoneyToCents("12,50")).toBe(1250);
    expect(parseMoneyToCents("1.234,56")).toBe(123456);
    expect(parseMoneyToCents("R$ 0,10")).toBe(10);
    expect(parseMoneyToCents("19.99")).toBe(1999);
    expect(parseMoneyToCents("3,333")).toBeNull();
    expect(parseMoneyToCents("-1")).toBeNull();
    expect(parseMoneyToCents("")).toBeNull();
  });

  it("lê prazos 30/60/90 e recusa entradas inválidas", () => {
    expect(parsePaymentTerms("30/60/90")).toEqual([30, 60, 90]);
    expect(parsePaymentTerms("0")).toEqual([0]);
    expect(parsePaymentTerms("")).toEqual([0]);
    expect(parsePaymentTerms("30, 45")).toEqual([30, 45]);
    expect(parsePaymentTerms("400")).toBeNull();
    expect(parsePaymentTerms("trinta")).toBeNull();
  });

  it("recebimento ignora linhas zeradas e exige ao menos uma quantidade", () => {
    const base = { orderId: "00000000-0000-4000-8000-000000000001", idempotencyKey: "chave-1234" };
    const item = "00000000-0000-4000-8000-000000000002";
    expect(receiveSchema.safeParse({ ...base, lines: [{ itemId: item, received: 0, rejected: 0 }] }).success).toBe(false);
    const ok = receiveSchema.parse({ ...base, lines: [{ itemId: item, received: 18, rejected: 0 }, { itemId: item, received: 0, rejected: 0 }] });
    expect(ok.lines).toHaveLength(1);
  });

  it("fornecedor: CPF/CNPJ com 11 ou 14 dígitos", () => {
    expect(supplierSchema.safeParse({ name: "A", document: "12.345.678/0001-90" }).success).toBe(true);
    expect(supplierSchema.safeParse({ name: "A", document: "123" }).success).toBe(false);
  });

  it("traduz erros do banco sem expor detalhes", () => {
    expect(describePurchaseError("quantity above what is still pending")).toMatch(/falta receber/);
    expect(describePurchaseError("qualquer outra coisa")).toBe("Não foi possível concluir. Tente de novo.");
  });
});
