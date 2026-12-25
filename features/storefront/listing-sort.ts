/**
 * JON-222 ordem visual 3 (item 4) — ordenação e total da lista da vitrine.
 * Feita no servidor sobre a lista já filtrada (mesma abordagem do filtro de
 * categoria e da busca), pela querystring `?ordem=`, então funciona sem
 * JavaScript. Preço = o que o comprador paga (promocional quando houver).
 */
import { effectivePrice } from "@/features/cart/pricing";

export const SORT_ORDERS = ["recentes", "menor-preco", "maior-preco", "nome"] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

export const SORT_LABELS: Record<SortOrder, string> = {
  recentes: "Mais recentes",
  "menor-preco": "Menor preço",
  "maior-preco": "Maior preço",
  nome: "Nome (A a Z)",
};

export function parseSortOrder(value: string | undefined): SortOrder {
  return (SORT_ORDERS as readonly string[]).includes(value ?? "") ? (value as SortOrder) : "recentes";
}

/**
 * Ordem de referência (a lista da vitrine é ordenada no banco desde a visual 4,
 * item D; os testes de integração conferem que o banco segue esta regra).
 * Nova lista; "recentes" mantém a ordem da consulta (criação, mais novo primeiro). Empates mantêm a ordem original. */
export function sortProducts<T extends { name: string; price: number; promotional_price: number | null }>(products: readonly T[], order: SortOrder): T[] {
  const list = [...products];
  if (order === "menor-preco") return list.sort((a, b) => effectivePrice(a) - effectivePrice(b));
  if (order === "maior-preco") return list.sort((a, b) => effectivePrice(b) - effectivePrice(a));
  if (order === "nome") return list.sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }));
  return list;
}

const COUNT_FORMAT = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });

export function productCountLabel(count: number): string {
  return count === 1 ? "1 produto" : `${COUNT_FORMAT.format(count)} produtos`;
}
