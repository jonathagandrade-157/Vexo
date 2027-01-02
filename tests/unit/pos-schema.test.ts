import { describe, expect, it } from "vitest";

import {
  addToCart,
  cartTotalCents,
  changeCents,
  describeCashDifference,
  describePosError,
  finalizeSaleSchema,
  mapSessionSummary,
  parseMoneyToCents,
  type PosCartLine,
} from "@/features/pos/schema";

const shirtM: Omit<PosCartLine, "quantity"> = {
  productId: "11111111-1111-4111-8111-111111111111",
  variantId: "22222222-2222-4222-8222-222222222222",
  productName: "Camiseta básica",
  variantLabel: "Preta / M",
  sku: "CAM-PRETA-M",
  unitPriceCents: 5000,
  stockQuantity: 10,
};

describe("PDV — valores em dinheiro", () => {
  it.each([
    ["100", 10000],
    ["100,5", 10050],
    ["100,50", 10050],
    ["80.00", 8000],
    ["1.234,56", 123456],
    ["R$ 20,00", 2000],
    ["0", 0],
  ])("interpreta %s como %i centavos", (input, cents) => {
    expect(parseMoneyToCents(input)).toBe(cents);
  });

  it.each(["", "abc", "-10", "10,999", "1.2.3", "10,", "1e3"])("recusa %j", (input) => {
    expect(parseMoneyToCents(input)).toBeNull();
  });

  it("cenário do caixa: venda de R$ 80 recebendo R$ 100 dá troco de R$ 20", () => {
    expect(changeCents(8000, parseMoneyToCents("100"))).toBe(2000);
    expect(changeCents(8000, 7999)).toBeNull();
    expect(changeCents(8000, null)).toBeNull();
    expect(changeCents(8000, 8000)).toBe(0);
  });

  it("descreve a diferença do fechamento", () => {
    expect(describeCashDifference(0)).toBe("Sem diferença");
    expect(describeCashDifference(-500)).toMatch(/^Falta de R\$\s5,00$/);
    expect(describeCashDifference(250)).toMatch(/^Sobra de R\$\s2,50$/);
  });
});

describe("PDV — itens da venda", () => {
  it("soma na linha existente da mesma variante e calcula o total", () => {
    let lines: PosCartLine[] = [];
    lines = addToCart(lines, shirtM, 1).lines;
    lines = addToCart(lines, shirtM, 2).lines;
    lines = addToCart(lines, { ...shirtM, variantId: "33333333-3333-4333-8333-333333333333", variantLabel: "Preta / G" }, 1).lines;
    expect(lines).toHaveLength(2);
    expect(lines[0]!.quantity).toBe(3);
    expect(cartTotalCents(lines)).toBe(20000);
  });

  it("limita ao saldo conhecido e avisa", () => {
    const first = addToCart([], { ...shirtM, stockQuantity: 2 }, 5);
    expect(first.lines[0]!.quantity).toBe(2);
    expect(first.warning).toMatch(/limitada ao saldo/);
    const again = addToCart(first.lines, { ...shirtM, stockQuantity: 2 }, 1);
    expect(again.lines[0]!.quantity).toBe(2);
    expect(again.warning).toMatch(/acima do saldo/);
    const empty = addToCart([], { ...shirtM, stockQuantity: 0 }, 1);
    expect(empty.lines).toHaveLength(0);
    expect(empty.warning).toMatch(/sem saldo/i);
  });

  it("estoque não controlado não limita a quantidade (até o máximo por item)", () => {
    const result = addToCart([], { ...shirtM, stockQuantity: null }, 50);
    expect(result.lines[0]!.quantity).toBe(50);
    expect(result.warning).toBeUndefined();
  });
});

describe("PDV — validação da finalização", () => {
  const base = {
    cashSessionId: "44444444-4444-4444-8444-444444444444",
    idempotencyKey: "55555555-5555-4555-8555-555555555555",
    items: [{ productId: shirtM.productId, variantId: shirtM.variantId, quantity: 1 }],
    paymentMethod: "cash" as const,
    receivedAmountCents: 10000,
    expectedTotalCents: 8000,
  };

  it("aceita dinheiro que cobre o total e Pix sem valor recebido", () => {
    expect(finalizeSaleSchema.safeParse(base).success).toBe(true);
    expect(finalizeSaleSchema.safeParse({ ...base, paymentMethod: "pix", receivedAmountCents: null }).success).toBe(true);
  });

  it("recusa dinheiro insuficiente, quantidade fracionada, venda vazia e chave inválida", () => {
    const short = finalizeSaleSchema.safeParse({ ...base, receivedAmountCents: 7000 });
    expect(short.success).toBe(false);
    expect(short.error?.issues[0]?.message).toBe("O valor recebido é menor que o total.");
    expect(finalizeSaleSchema.safeParse({ ...base, items: [{ ...base.items[0]!, quantity: 1.5 }] }).success).toBe(false);
    expect(finalizeSaleSchema.safeParse({ ...base, items: [] }).success).toBe(false);
    expect(finalizeSaleSchema.safeParse({ ...base, idempotencyKey: "abc" }).success).toBe(false);
    expect(finalizeSaleSchema.safeParse({ ...base, paymentMethod: "boleto" }).success).toBe(false);
  });
});

describe("PDV — mensagens e resumo", () => {
  it("traduz os erros estáveis das funções pos_*", () => {
    expect(describePosError("insufficient stock for product Camiseta básica")).toBe("Estoque insuficiente para Camiseta básica. Ajuste a quantidade.");
    expect(describePosError("cash session is closed")).toMatch(/caixa está fechado/);
    expect(describePosError("a cash session is already open for this store")).toMatch(/já existe um caixa aberto/i);
    expect(describePosError("sale total changed, review the sale before charging")).toMatch(/preço de algum item mudou/);
    expect(describePosError("insufficient permission to operate the point of sale")).toMatch(/permissão/);
    expect(describePosError(undefined)).toMatch(/Tente novamente/);
    expect(describePosError("duplicate key value violates unique constraint")).toMatch(/Tente novamente/);
  });

  it("converte o resumo do banco para centavos", () => {
    const summary = mapSessionSummary({
      id: "s",
      status: "closed",
      openedAt: "2026-12-22T10:00:00Z",
      openedByName: "Ana",
      closedAt: "2026-12-22T18:00:00Z",
      closedByName: "Ana",
      openingAmount: "100.00",
      cashSalesTotal: 80,
      expectedCash: "180.00",
      pixTotal: "50.00",
      cardTotal: 0,
      salesTotal: "130.00",
      saleCount: 2,
      countedCash: "175.00",
      cashDifference: "-5.00",
      closingNote: null,
    });
    expect(summary).toMatchObject({ openingCents: 10000, expectedCashCents: 18000, pixCents: 5000, cardCents: 0, countedCashCents: 17500, differenceCents: -500 });
  });
});
