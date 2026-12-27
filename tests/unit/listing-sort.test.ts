import { describe, expect, it } from "vitest";

import { parseSortOrder, productCountLabel, sortProducts } from "@/features/storefront/listing-sort";

const products = [
  { name: "caneca", price: 50, promotional_price: null },
  { name: "Água", price: 100, promotional_price: 20 },
  { name: "bolsa", price: 80, promotional_price: null },
  { name: "Ábaco", price: 80, promotional_price: null },
];

describe("ordenação da lista da vitrine", () => {
  it("valor desconhecido ou ausente cai em mais recentes", () => {
    expect(parseSortOrder(undefined)).toBe("recentes");
    expect(parseSortOrder("qualquer")).toBe("recentes");
    expect(parseSortOrder("menor-preco")).toBe("menor-preco");
  });

  it("recentes mantém a ordem da consulta e não altera a lista original", () => {
    const sorted = sortProducts(products, "recentes");
    expect(sorted).toEqual(products);
    expect(sorted).not.toBe(products);
  });

  it("preço usa o valor cobrado (promocional) e empate mantém a ordem original", () => {
    expect(sortProducts(products, "menor-preco").map((p) => p.name)).toEqual(["Água", "caneca", "bolsa", "Ábaco"]);
    expect(sortProducts(products, "maior-preco").map((p) => p.name)).toEqual(["bolsa", "Ábaco", "caneca", "Água"]);
    expect(products[0]!.name).toBe("caneca");
  });

  it("nome em ordem do português, sem diferenciar maiúscula nem acento", () => {
    expect(sortProducts(products, "nome").map((p) => p.name)).toEqual(["Ábaco", "Água", "bolsa", "caneca"]);
  });

  it("total no singular e no plural", () => {
    expect(productCountLabel(1)).toBe("1 produto");
    expect(productCountLabel(0)).toBe("0 produtos");
    expect(productCountLabel(12)).toBe("12 produtos");
  });
});
