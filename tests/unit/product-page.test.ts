import { describe, expect, it } from "vitest";

import { pickRelatedProducts, productBreadcrumb, promotionSavings } from "@/features/storefront/product-page";
import { soldOutValueIds, unavailableValueIds } from "@/features/storefront/variant-selection";

describe("valor economizado", () => {
  it("só com promoção real, menor que o preço cheio", () => {
    expect(promotionSavings(120, 90)).toEqual({ amount: 30, percent: 25 });
    expect(promotionSavings(189, 159)).toEqual({ amount: 30, percent: 16 });
    expect(promotionSavings(120, null)).toBeNull();
    expect(promotionSavings(120, 120)).toBeNull();
    expect(promotionSavings(120, 130)).toBeNull();
    expect(promotionSavings(0, 0)).toBeNull();
  });

  it("arredonda centavos sem erro de ponto flutuante", () => {
    expect(promotionSavings(79.9, 59.93)).toEqual({ amount: 19.97, percent: 25 });
  });
});

describe("caminho do produto", () => {
  it("Início > Categoria > Produto, com a categoria levando à vitrine filtrada", () => {
    expect(productBreadcrumb("minha-loja", { name: "Tênis", category: { name: "Calçados & Cia", slug: "calcados-cia" } })).toEqual([
      { name: "Início", href: "/loja/minha-loja" },
      { name: "Calçados & Cia", href: "/loja/minha-loja?categoria=calcados-cia#produtos" },
      { name: "Tênis" },
    ]);
  });

  it("sem categoria, o caminho não inventa uma", () => {
    expect(productBreadcrumb("minha-loja", { name: "Tênis", category: null })).toEqual([{ name: "Início", href: "/loja/minha-loja" }, { name: "Tênis" }]);
  });
});

describe("opções esgotadas", () => {
  const options = [
    { id: "cor", values: [{ id: "preto" }, { id: "branco" }] },
    { id: "tam", values: [{ id: "p" }, { id: "m" }, { id: "g" }] },
  ];
  const v = (id: string, ids: string[], inStock: boolean) => ({ id, price: 100, promotionalPrice: null, optionValueIds: ids, inStock });
  const variants = [
    v("1", ["preto", "p"], true),
    v("2", ["preto", "m"], false),
    v("3", ["branco", "p"], false),
    v("4", ["branco", "m"], true),
    // "g" só existe em preto, sem estoque; branco + g nunca existiu.
    v("5", ["preto", "g"], false),
  ];

  it("sem seleção, esgotado é o valor sem nenhuma variante com estoque", () => {
    expect([...soldOutValueIds(options, variants, {})]).toEqual(["g"]);
  });

  it("depende do que já foi escolhido nas outras opções", () => {
    // M só tem estoque em branco: com preto escolhido, M fica esgotado.
    expect([...soldOutValueIds(options, variants, { cor: "preto" })].sort()).toEqual(["g", "m"]);
    // P só tem estoque em preto: com P escolhido, branco fica esgotado.
    expect([...soldOutValueIds(options, variants, { tam: "p" })].sort()).toEqual(["branco", "g"]);
  });

  it("combinação que nunca existiu não é chamada de esgotada", () => {
    // Com branco escolhido, "g" não tem variante: fica para a mensagem de combinação indisponível.
    expect(soldOutValueIds(options, variants, { cor: "branco" }).has("g")).toBe(false);
  });

  it("estoque não controlado nunca esgota", () => {
    expect(soldOutValueIds(options, [v("1", ["preto", "p"], true)], {}).size).toBe(0);
    expect(unavailableValueIds(options, [v("1", ["preto", "p"], true)]).size).toBe(0);
  });

  it("desativado só o valor esgotado em todas as combinações, sem olhar a seleção", () => {
    expect([...unavailableValueIds(options, variants)]).toEqual(["g"]);
  });
});

describe("matriz 2x2: o comprador sempre chega à combinação com estoque", () => {
  // Preto/P esgotado, Preto/M com estoque, Azul/P com estoque, Azul/M esgotado.
  const options = [
    { id: "cor", values: [{ id: "preto" }, { id: "azul" }] },
    { id: "tam", values: [{ id: "p" }, { id: "m" }] },
  ];
  const v = (id: string, ids: string[], inStock: boolean) => ({ id, price: 100, promotionalPrice: null, optionValueIds: ids, inStock });
  const variants = [v("1", ["preto", "p"], false), v("2", ["preto", "m"], true), v("3", ["azul", "p"], true), v("4", ["azul", "m"], false)];

  it("nenhum valor fica desativado: todos têm alguma combinação com estoque", () => {
    expect(unavailableValueIds(options, variants).size).toBe(0);
  });

  it("com Preto+M, Azul e P aparecem esgotados NESTA combinação (riscados, mas clicáveis)", () => {
    expect([...soldOutValueIds(options, variants, { cor: "preto", tam: "m" })].sort()).toEqual(["azul", "p"]);
  });

  it("de Preto+M: escolher Azul (Azul+M, sem estoque) e depois P chega a Azul+P, com estoque", () => {
    expect(soldOutValueIds(options, variants, { cor: "azul", tam: "m" }).has("p")).toBe(false);
    expect(soldOutValueIds(options, variants, { cor: "azul", tam: "p" }).size).toBe(2); // preto e m, só nesta combinação
    expect(variants.find((x) => x.optionValueIds.includes("azul") && x.optionValueIds.includes("p"))!.inStock).toBe(true);
  });

  it("todas as variantes de Azul sem estoque: aí sim Azul fica desativado", () => {
    const allOut = [v("1", ["preto", "p"], true), v("2", ["preto", "m"], true), v("3", ["azul", "p"], false), v("4", ["azul", "m"], false)];
    expect([...unavailableValueIds(options, allOut)]).toEqual(["azul"]);
  });
});

describe("produtos da mesma categoria", () => {
  const p = (id: string, inStock = true) => ({ id, inStock });
  it("tira o produto atual e os esgotados, no máximo 4", () => {
    expect(pickRelatedProducts([p("atual"), p("a"), p("b", false), p("c"), p("d"), p("e"), p("f")], "atual").map((x) => x.id)).toEqual(["a", "c", "d", "e"]);
  });
  it("vazio quando não sobra nenhum", () => {
    expect(pickRelatedProducts([p("atual"), p("b", false)], "atual")).toEqual([]);
  });
});
