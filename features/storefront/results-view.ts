import type { PublicCategory, PublicProductSummary } from "@/features/storefront/catalog";

/** JON-222 visual 4 — quantos produtos sugerir quando a busca ou a categoria não tem resultado. */
export const RESULTS_SUGGESTIONS_LIMIT = 4;
/** Busca alguns a mais porque os esgotados saem das sugestões. */
export const RESULTS_SUGGESTIONS_FETCH = 12;

export interface ResultsHeading {
  title: string;
  subtitle?: string;
  emptyMessage: string;
  clearLinks: { label: string; href: string }[];
}

/**
 * Filtro ativo = a página mostra a visão de resultados, não a página inicial do modelo.
 * `todos=1`: a lista inteira, paginada (a página inicial da Beleza mostra
 * coleções de até 8; é por aqui que se chega a todos os produtos).
 */
export function isFilteredListing(params: { categoria?: string; q?: string; todos?: string }): boolean {
  return Boolean(params.q?.trim()) || Boolean(params.categoria?.trim()) || params.todos === "1";
}

/**
 * Título, mensagem de vazio e links para limpar, a partir do que está ativo.
 * Busca dentro de categoria: "Limpar busca" mantém a categoria; "Ver todos os
 * produtos" volta à página inicial.
 */
export function resultsHeading({
  storeSlug,
  categories,
  activeCategorySlug,
  searchQuery,
}: {
  storeSlug: string;
  categories: PublicCategory[];
  activeCategorySlug?: string;
  searchQuery?: string;
}): ResultsHeading {
  const home = `/loja/${storeSlug}`;
  const query = searchQuery?.trim();
  const category = activeCategorySlug ? categories.find((c) => c.slug === activeCategorySlug) : undefined;
  const categoryName = category?.name ?? (activeCategorySlug ? "Categoria" : undefined);

  if (query) {
    const clearLinks = activeCategorySlug
      ? [
          { label: "Limpar busca", href: `${home}?categoria=${encodeURIComponent(activeCategorySlug)}` },
          { label: "Ver todos os produtos", href: home },
        ]
      : [{ label: "Limpar busca", href: home }];
    return {
      title: `Resultados para "${query}"`,
      subtitle: categoryName ? `em ${categoryName}` : undefined,
      emptyMessage: `Nenhum produto encontrado para "${query}"${categoryName ? ` em ${categoryName}` : ""}.`,
      clearLinks,
    };
  }

  if (!activeCategorySlug) {
    return {
      title: "Todos os produtos",
      emptyMessage: "Nenhum produto disponível no momento.",
      clearLinks: [{ label: "Voltar ao início", href: home }],
    };
  }

  return {
    title: categoryName ?? "Produtos",
    emptyMessage: category ? "Nenhum produto disponível nesta categoria no momento." : "Categoria não encontrada.",
    clearLinks: [{ label: "Ver todos os produtos", href: home }],
  };
}

/** Sugestões: só disponíveis, as mais recentes, até o limite. */
export function pickSuggestions(products: PublicProductSummary[]): PublicProductSummary[] {
  return products.filter((p) => p.inStock).slice(0, RESULTS_SUGGESTIONS_LIMIT);
}
