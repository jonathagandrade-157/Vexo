import { describe, expect, it } from "vitest";

import { LISTING_PAGE_SIZE, likePattern, listingHref, normalizeListingParams, pageCountOf, searchNormalize, pageRange, paginationItems, parsePage, singlePage } from "@/features/storefront/listing-page";
import { productCountLabel } from "@/features/storefront/listing-sort";

describe("paginação da lista da vitrine (JON-222 visual 4, item D)", () => {
  it("24 por página e intervalo de linhas da página", () => {
    expect(LISTING_PAGE_SIZE).toBe(24);
    expect(pageRange(1)).toEqual([0, 23]);
    expect(pageRange(3)).toEqual([48, 71]);
  });

  it("número de páginas pelo total real, com pelo menos uma", () => {
    expect(pageCountOf(0)).toBe(1);
    expect(pageCountOf(24)).toBe(1);
    expect(pageCountOf(25)).toBe(2);
    expect(pageCountOf(1204)).toBe(51);
    expect(singlePage(7)).toEqual({ total: 7, page: 1, pageCount: 1 });
  });

  it("?pagina= inválida vira 1", () => {
    for (const value of [undefined, "", "0", "-2", "abc", "2.5", "1e3", "9999999"]) expect(parsePage(value), String(value)).toBe(1);
    expect(parsePage("2")).toBe(2);
    expect(parsePage("51")).toBe(51);
  });

  it("links mantêm categoria, busca e ordem; página 1 e ordem padrão saem da URL", () => {
    expect(listingHref("loja", { pagina: 1 })).toBe("/loja/loja#produtos");
    expect(listingHref("loja", { pagina: 2, ordem: "recentes" })).toBe("/loja/loja?pagina=2#produtos");
    expect(listingHref("loja", { categoria: "cuidados", q: " sérum ", ordem: "menor-preco", pagina: 3 })).toBe(
      "/loja/loja?categoria=cuidados&q=s%C3%A9rum&ordem=menor-preco&pagina=3#produtos",
    );
  });

  it("lista inteira (todos=1) segue nos links, mas sai quando há categoria ou busca", () => {
    expect(listingHref("loja", { todos: true, pagina: 2 })).toBe("/loja/loja?todos=1&pagina=2#produtos");
    expect(listingHref("loja", { todos: true, categoria: "x" })).toBe("/loja/loja?categoria=x#produtos");
  });

  it("números visíveis: primeira, vizinhas e última, com salto", () => {
    expect(paginationItems(1, 1)).toEqual([1]);
    expect(paginationItems(1, 3)).toEqual([1, 2, 3]);
    expect(paginationItems(1, 51)).toEqual([1, 2, "gap", 51]);
    expect(paginationItems(25, 51)).toEqual([1, "gap", 24, 25, 26, "gap", 51]);
    expect(paginationItems(51, 51)).toEqual([1, "gap", 50, 51]);
    expect(paginationItems(3, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("busca: % _ e \\ são texto, não curinga", () => {
    expect(likePattern("sérum")).toBe("%sérum%");
    expect(likePattern("50%_off\\x")).toBe("%50\\%\\_off\\\\x%");
  });

  it("total com separador de milhar", () => {
    expect(productCountLabel(1)).toBe("1 produto");
    expect(productCountLabel(1204)).toBe("1.204 produtos");
  });
});

describe("parâmetros repetidos na URL", () => {
  it("fica o primeiro valor de cada chave; nada de array chegando à página", () => {
    expect(
      normalizeListingParams({ q: ["vaso", "prato"], categoria: ["a", "b"], ordem: ["nome", "menor-preco"], pagina: ["2", "9"], todos: ["1", "0"], outro: "x" }),
    ).toEqual({ q: "vaso", categoria: "a", ordem: "nome", pagina: "2", todos: "1" });
    expect(normalizeListingParams({ q: "vaso" })).toEqual({ q: "vaso" });
    expect(normalizeListingParams({ q: [], pagina: undefined })).toEqual({});
  });
});

describe("busca sem acento nem caixa", () => {
  it("normaliza como a coluna search_name do banco", () => {
    expect(searchNormalize("CERÂMICA")).toBe("ceramica");
    expect(searchNormalize("Tênis")).toBe("tenis");
    // Acento digitado separado (NFD), comum em texto colado do macOS.
    expect(searchNormalize("Cera\u0302mica")).toBe("ceramica");
    expect(searchNormalize("Ação Ñandú Ÿ ø")).toBe("acao nandu y o");
    expect(searchNormalize("ceramica")).toBe("ceramica");
    expect(searchNormalize("50% off_")).toBe("50% off_");
  });
});
