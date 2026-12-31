import { describe, expect, it } from "vitest";

import { buildCopyPlan, copyName, PRODUCT_NAME_MAX, remapOptionValueIds, type CopySource } from "@/features/products/duplicate-logic";

const base: CopySource = {
  product: { name: "Camiseta", description: "Algodão", price: 100, promotional_price: 90, category_id: "cat-1", weight: 0.4, height: 2, width: 30, length: 40 },
  options: [],
  variants: [],
  inventory: [{ variantId: null, lowStockThreshold: 3, averageCostCents: 4500 }],
};

describe("copyName", () => {
  it("1ª cópia, depois (cópia 2), (cópia 3)…", () => {
    expect(copyName("Camiseta", 1)).toBe("Camiseta (cópia)");
    expect(copyName("Camiseta", 2)).toBe("Camiseta (cópia 2)");
    expect(copyName("  Camiseta  ", 3)).toBe("Camiseta (cópia 3)");
  });
  it("nunca passa de 180 caracteres, cortando o nome e não o sufixo", () => {
    const long = "x".repeat(300);
    for (const attempt of [1, 2, 25]) {
      const name = copyName(long, attempt);
      expect(name.length).toBeLessThanOrEqual(PRODUCT_NAME_MAX);
      expect(name.endsWith(attempt === 1 ? "(cópia)" : `(cópia ${attempt})`)).toBe(true);
    }
  });
});

describe("buildCopyPlan — produto simples", () => {
  const plan = buildCopyPlan(base);

  it("leva descrição, categoria, preço, promocional, peso e medidas", () => {
    expect(plan.product).toMatchObject({ category_id: "cat-1", description: "Algodão", price: 100, promotional_price: 90, weight: 0.4, height: 2, width: 30, length: 40 });
  });
  it("nasce inativo (rascunho), sem SKU, sem código de barras e sem foto", () => {
    expect(plan.product).toMatchObject({ status: "inactive", sku: null, barcode: null, main_image: null });
  });
  it("estoque começa em 0 e o custo médio e o aviso de estoque baixo seguem a origem", () => {
    expect(plan.inventory).toEqual([{ sourceVariantId: null, stock_quantity: 0, low_stock_threshold: 3, average_cost_cents: 4500 }]);
  });
  it("sem linha de estoque na origem, a cópia ainda começa com uma linha em 0 e sem custo", () => {
    expect(buildCopyPlan({ ...base, inventory: [] }).inventory).toEqual([{ sourceVariantId: null, stock_quantity: 0, low_stock_threshold: null, average_cost_cents: null }]);
  });
  it("o plano não carrega nenhum campo que não deve ser copiado", () => {
    const keys = JSON.stringify(plan);
    for (const forbidden of ["stock_quantity\":12", "serial", "listing", "link"]) expect(keys).not.toContain(forbidden);
    expect(Object.keys(plan.product).sort()).toEqual(["barcode", "category_id", "description", "height", "length", "main_image", "price", "promotional_price", "sku", "status", "weight", "width"]);
  });
});

describe("buildCopyPlan — com opções e variações", () => {
  const source: CopySource = {
    ...base,
    options: [
      { id: "o2", name: "Tamanho", position: 1, values: [{ id: "v-m", value: "M", position: 1 }, { id: "v-p", value: "P", position: 0 }] },
      { id: "o1", name: "Cor", position: 0, values: [{ id: "v-az", value: "Azul", position: 0 }] },
    ],
    variants: [
      { id: "x1", price: 100, promotionalPrice: null, isActive: true, optionValueIds: ["v-az", "v-p"] },
      { id: "x2", price: 110, promotionalPrice: 99, isActive: false, optionValueIds: ["v-az", "v-m"] },
      { id: "velha", price: 100, promotionalPrice: null, isActive: true, optionValueIds: ["v-que-sumiu"] },
    ],
    inventory: [
      { variantId: "x1", lowStockThreshold: 2, averageCostCents: 3000 },
      { variantId: "x2", lowStockThreshold: null, averageCostCents: null },
    ],
  };
  const plan = buildCopyPlan(source);

  it("opções e valores seguem a ordem de posição", () => {
    expect(plan.options.map((o) => o.name)).toEqual(["Cor", "Tamanho"]);
    expect(plan.options[1]!.values.map((v) => v.value)).toEqual(["P", "M"]);
  });
  it("cada variação leva preço, promocional e se está ativa — sem SKU nem código de barras", () => {
    expect(plan.variants).toEqual([
      { sourceId: "x1", price: 100, promotional_price: null, is_active: true, sourceValueIds: ["v-az", "v-p"] },
      { sourceId: "x2", price: 110, promotional_price: 99, is_active: false, sourceValueIds: ["v-az", "v-m"] },
    ]);
    for (const variant of plan.variants) expect(Object.keys(variant)).not.toEqual(expect.arrayContaining(["sku", "barcode"]));
  });
  it("variação cuja combinação não existe mais nas opções não é copiada (e é contada)", () => {
    expect(plan.skippedVariantIds).toEqual(["velha"]);
  });
  it("com variações, o estoque é por variação (0 em cada) e não há linha do produto", () => {
    expect(plan.inventory).toEqual([
      { sourceVariantId: "x1", stock_quantity: 0, low_stock_threshold: 2, average_cost_cents: 3000 },
      { sourceVariantId: "x2", stock_quantity: 0, low_stock_threshold: null, average_cost_cents: null },
    ]);
  });
});

describe("remapOptionValueIds", () => {
  const map = new Map([["a", "n-3"], ["b", "n-1"], ["c", "n-2"]]);
  it("troca os ids e devolve na forma canônica (ordenada) que o banco exige", () => {
    expect(remapOptionValueIds(["a", "b"], map)).toEqual(["n-1", "n-3"]);
    expect(remapOptionValueIds(["c", "a", "b"], map)).toEqual(["n-1", "n-2", "n-3"]);
  });
  it("sem par para algum valor, devolve null (nunca grava uma variação pela metade)", () => {
    expect(remapOptionValueIds(["a", "zzz"], map)).toBeNull();
  });
});
