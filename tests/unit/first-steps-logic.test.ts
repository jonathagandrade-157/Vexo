import { describe, expect, it } from "vitest";

import { firstSteps, firstStepsView, type FirstStepsInput } from "@/features/painel/first-steps-logic";

/**
 * JON-247 — primeiros passos até a primeira venda, calculados de dado real. Cada
 * passo cumprido some; leitura que falhou nunca vira progresso; depois da
 * primeira venda a lista vira recibo e some na segunda.
 */
const NEW_STORE: FirstStepsInput = {
  hasOrders: false,
  hasSales: false,
  tenantStatus: "active",
  onboardingCompleted: true,
  storefrontBlocked: false,
  anyProduct: false,
  activeProducts: 0,
  activeWithoutStock: 0,
  salesTotal: 0,
};
const done = (input: FirstStepsInput) => firstSteps(input).filter((s) => s.done).map((s) => s.key);

describe("passos cumpridos", () => {
  it("loja vazia: nenhum passo cumprido e os quatro aparecem, o produto primeiro", () => {
    const view = firstStepsView(NEW_STORE);
    expect(view.kind).toBe("queue");
    if (view.kind !== "queue") return;
    expect(view.pending.map((s) => s.key)).toEqual(["product", "stock", "publish", "sale"]);
    expect(view.doneCount).toBe(0);
    expect(view.total).toBe(4);
  });

  it("cadastrou um produto: o passo some, e o estoque é o próximo", () => {
    const view = firstStepsView({ ...NEW_STORE, anyProduct: true });
    expect(view.kind === "queue" && view.pending.map((s) => s.key)).toEqual(["stock", "publish", "sale"]);
  });

  it("produto só em rascunho: estoque e publicar continuam pendentes", () => {
    expect(done({ ...NEW_STORE, anyProduct: true })).toEqual(["product"]);
  });

  it("produto ativo com saldo: produto, estoque e publicação cumpridos; falta só vender", () => {
    const input = { ...NEW_STORE, anyProduct: true, activeProducts: 2, activeWithoutStock: 0 };
    expect(done(input)).toEqual(["product", "stock", "publish"]);
    const view = firstStepsView(input);
    expect(view.kind === "queue" && view.pending.map((s) => s.key)).toEqual(["sale"]);
  });

  it("produto ativo, mas todos sem estoque: o passo do estoque continua", () => {
    expect(done({ ...NEW_STORE, anyProduct: true, activeProducts: 2, activeWithoutStock: 2 })).toEqual(["product", "publish"]);
  });

  it("loja não publicada de verdade (cobrança bloqueada ou onboarding incompleto) não conta como no ar", () => {
    const base = { ...NEW_STORE, anyProduct: true, activeProducts: 1, activeWithoutStock: 0 };
    expect(done({ ...base, storefrontBlocked: true })).not.toContain("publish");
    expect(done({ ...base, storefrontBlocked: null })).not.toContain("publish");
    expect(done({ ...base, onboardingCompleted: false })).not.toContain("publish");
  });

  it("leitura que falhou não vira progresso", () => {
    expect(done({ ...NEW_STORE, anyProduct: true, activeProducts: null, activeWithoutStock: null })).toEqual(["product"]);
  });
});

describe("quando a fila aparece", () => {
  it("não deu para saber se há pedido: não afirma nada (fica fora)", () => {
    expect(firstStepsView({ ...NEW_STORE, hasOrders: null }).kind).toBe("hidden");
  });

  it("loja suspensa ou excluída não recebe a fila", () => {
    expect(firstStepsView({ ...NEW_STORE, tenantStatus: "suspended" }).kind).toBe("hidden");
    expect(firstStepsView({ ...NEW_STORE, tenantStatus: "deleted" }).kind).toBe("hidden");
  });

  it("venda só no balcão também conta como a primeira venda", () => {
    expect(done({ ...NEW_STORE, hasSales: true })).toEqual(["product", "stock", "publish", "sale"]);
  });
});

describe("recibo da primeira venda", () => {
  const SOLD = { ...NEW_STORE, hasOrders: true, anyProduct: true, activeProducts: 1, activeWithoutStock: 0 };

  it("os quatro cumpridos e uma venda: vira recibo", () => {
    const view = firstStepsView({ ...SOLD, salesTotal: 1 });
    expect(view.kind).toBe("receipt");
    if (view.kind === "receipt") expect(view.steps.every((s) => s.done)).toBe(true);
  });

  it("segunda venda em diante: a lista some", () => {
    expect(firstStepsView({ ...SOLD, salesTotal: 2 }).kind).toBe("hidden");
  });

  it("contagem de vendas desconhecida: não mostra recibo", () => {
    expect(firstStepsView({ ...SOLD, salesTotal: null }).kind).toBe("hidden");
  });
});
