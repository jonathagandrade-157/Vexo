import { describe, expect, it } from "vitest";

import { isFilteredListing, pickSuggestions, resultsHeading, RESULTS_SUGGESTIONS_LIMIT } from "@/features/storefront/results-view";

const categories = [{ id: "c1", name: "Canecas", slug: "canecas" }] as Parameters<typeof resultsHeading>[0]["categories"];

describe("visão de resultados", () => {
  it("só entra com busca ou categoria de verdade", () => {
    expect(isFilteredListing({})).toBe(false);
    expect(isFilteredListing({ q: "   " })).toBe(false);
    expect(isFilteredListing({ q: "bule" })).toBe(true);
    expect(isFilteredListing({ categoria: "canecas" })).toBe(true);
  });

  it("busca: título com o termo, mensagem de vazio e limpar volta ao início", () => {
    const h = resultsHeading({ storeSlug: "loja", categories, searchQuery: " bule " });
    expect(h.title).toBe('Resultados para "bule"');
    expect(h.emptyMessage).toBe('Nenhum produto encontrado para "bule".');
    expect(h.clearLinks).toEqual([{ label: "Limpar busca", href: "/loja/loja" }]);
  });

  it("categoria: título com o nome e link para ver todos", () => {
    const h = resultsHeading({ storeSlug: "loja", categories, activeCategorySlug: "canecas" });
    expect(h.title).toBe("Canecas");
    expect(h.clearLinks).toEqual([{ label: "Ver todos os produtos", href: "/loja/loja" }]);
  });

  it("busca dentro de categoria: limpar a busca mantém a categoria", () => {
    const h = resultsHeading({ storeSlug: "loja", categories, activeCategorySlug: "canecas", searchQuery: "azul" });
    expect(h.subtitle).toBe("em Canecas");
    expect(h.clearLinks[0]).toEqual({ label: "Limpar busca", href: "/loja/loja?categoria=canecas" });
    expect(h.clearLinks[1]).toEqual({ label: "Ver todos os produtos", href: "/loja/loja" });
  });

  it("categoria que não existe não inventa nome", () => {
    const h = resultsHeading({ storeSlug: "loja", categories, activeCategorySlug: "sumiu" });
    expect(h.title).toBe("Categoria");
    expect(h.emptyMessage).toBe("Categoria não encontrada.");
  });

  it("sugestões: só disponíveis, até o limite", () => {
    const p = (id: string, inStock: boolean) => ({ id, inStock }) as Parameters<typeof pickSuggestions>[0][number];
    const list = [p("a", false), p("b", true), p("c", true), p("d", true), p("e", true), p("f", true)];
    expect(pickSuggestions(list).map((x) => x.id)).toEqual(["b", "c", "d", "e"].slice(0, RESULTS_SUGGESTIONS_LIMIT));
  });
});

describe("lista inteira (?todos=1)", () => {
  it("é visão de resultados, com título próprio e volta ao início", () => {
    expect(isFilteredListing({ todos: "1" })).toBe(true);
    expect(isFilteredListing({ todos: "0" })).toBe(false);
    const heading = resultsHeading({ storeSlug: "loja", categories: [] });
    expect(heading.title).toBe("Todos os produtos");
    expect(heading.clearLinks).toEqual([{ label: "Voltar ao início", href: "/loja/loja" }]);
  });
});
