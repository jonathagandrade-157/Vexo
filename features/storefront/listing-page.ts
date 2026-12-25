/**
 * JON-222 visual 4 (item D) — paginação da lista da vitrine no servidor.
 * Busca, categoria e ordem valem para o catálogo inteiro antes do corte de
 * 24; os links de página são links comuns (funcionam sem JavaScript) e
 * mantêm os filtros. Trocar um filtro não leva `pagina`, então volta à 1.
 */
import type { SortOrder } from "./listing-sort";

export const LISTING_PAGE_SIZE = 24;

export interface ListingPageInfo {
  /** Total real de produtos que atendem aos filtros (não só os da página). */
  total: number;
  page: number;
  pageCount: number;
}

/** `?pagina=` válido (inteiro ≥ 1); qualquer outra coisa é a página 1. */
export function parsePage(value: string | undefined): number {
  if (!value || !/^\d{1,6}$/.test(value)) return 1;
  const page = Number(value);
  return page >= 1 ? page : 1;
}

export function pageCountOf(total: number): number {
  return Math.max(1, Math.ceil(total / LISTING_PAGE_SIZE));
}

/** Intervalo inclusivo de linhas da página (formato do `.range()` do PostgREST). */
export function pageRange(page: number): [number, number] {
  const from = (page - 1) * LISTING_PAGE_SIZE;
  return [from, from + LISTING_PAGE_SIZE - 1];
}

/** Página única com tudo o que veio (prévia do painel, que não pagina). */
export function singlePage(count: number): ListingPageInfo {
  return { total: count, page: 1, pageCount: 1 };
}

/** Termo de busca para `ilike`: `%`, `_` e `\` valem como texto, não como curinga. */
// Mesmas listas de public.search_normalize (migration 20261225120000): mudar uma exige mudar a outra.
const ACCENTED = "áàâãäåāéèêëēíìîïīóòôõöøōúùûüūçñýÿÁÀÂÃÄÅĀÉÈÊËĒÍÌÎÏĪÓÒÔÕÖØŌÚÙÛÜŪÇÑÝŸ";
const PLAIN = "aaaaaaaeeeeeiiiiiooooooouuuuucnyyaaaaaaaeeeeeiiiiiooooooouuuuucnyy";
const PLAIN_OF = new Map([...ACCENTED].map((letter, index) => [letter, PLAIN[index]!]));

/** Minúsculas e sem acento, igual à coluna products.search_name: "CERÂMICA" → "ceramica". */
export function searchNormalize(term: string): string {
  // NFC primeiro: "a" + acento combinado (texto colado do macOS, alguns teclados) vira "â" e cai na tabela.
  return [...term.normalize("NFC")].map((letter) => PLAIN_OF.get(letter) ?? letter).join("").toLowerCase();
}

export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export function listingHref(
  storeSlug: string,
  filters: { categoria?: string; q?: string; ordem?: SortOrder; pagina?: number; todos?: boolean },
): string {
  const params = new URLSearchParams();
  if (filters.categoria) params.set("categoria", filters.categoria);
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  if (filters.todos && !filters.categoria && !filters.q?.trim()) params.set("todos", "1");
  if (filters.ordem && filters.ordem !== "recentes") params.set("ordem", filters.ordem);
  if (filters.pagina && filters.pagina > 1) params.set("pagina", String(filters.pagina));
  const query = params.toString();
  return `/loja/${storeSlug}${query ? `?${query}` : ""}#produtos`;
}

/** Números exibidos: primeira, vizinhas da atual e última, com "…" nos saltos. */
export function paginationItems(page: number, pageCount: number): (number | "gap")[] {
  const wanted = new Set([1, pageCount, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pageCount));
  const sorted = [...wanted].sort((a, b) => a - b);
  const items: (number | "gap")[] = [];
  for (const [i, n] of sorted.entries()) {
    if (i > 0 && n - sorted[i - 1]! > 1) items.push("gap");
    items.push(n);
  }
  return items;
}

export interface ListingParams {
  categoria?: string;
  q?: string;
  ordem?: string;
  pagina?: string;
  todos?: string;
}

const LISTING_PARAM_KEYS = ["categoria", "q", "ordem", "pagina", "todos"] as const;

/**
 * Parâmetros da vitrine normalizados na entrada: `?q=a&q=b` chega como
 * array, e `.trim()` num array derrubava a página. Fica o primeiro valor de
 * cada chave; o que não é texto é ignorado.
 */
export function normalizeListingParams(raw: Record<string, string | string[] | undefined>): ListingParams {
  const params: ListingParams = {};
  for (const key of LISTING_PARAM_KEYS) {
    const value = raw[key];
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === "string") params[key] = first;
  }
  return params;
}
