import { readableTextOn } from "@/lib/color/store-theme";

/**
 * F-marca — a marca do painel do lojista é a DA LOJA (logo enviado em
 * Aparência, ou um monograma com as iniciais), nunca a da Only Seller.
 * Lógica pura: o desenho está em `components/painel/store-brand.tsx`.
 */
export interface StoreBrand {
  name: string;
  slug: string;
  /** URL pública do logo enviado pelo lojista; `null` = usa o monograma. */
  logoUrl: string | null;
  /** Cor principal da loja (`#RRGGBB`); `null` = cor neutra. */
  primaryColor: string | null;
}

/** Até duas iniciais: primeira letra das duas primeiras palavras com letra ou número; uma palavra só usa as duas primeiras letras. */
export function storeInitials(name: string): string {
  const words = name.trim().split(/\s+/).map((word) => word.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? Array.from(words[0]!).slice(0, 2) : [Array.from(words[0]!)[0]!, Array.from(words[1]!)[0]!];
  return letters.join("").toLocaleUpperCase("pt-BR");
}

const NEUTRAL = { background: "var(--surface-raised)", color: "var(--fg)" } as const;

/** Fundo e texto do monograma: a cor primária da loja com o texto de maior contraste, ou o neutro do tema. */
export function monogramColors(primaryColor: string | null): { background: string; color: string } {
  if (!primaryColor || !/^#[0-9A-Fa-f]{6}$/.test(primaryColor)) return { ...NEUTRAL };
  return { background: primaryColor, color: readableTextOn(primaryColor) };
}

/** Nome acessível do atalho do topo do menu. */
export function storeHomeLabel(name: string): string {
  return `${name}, início do painel`;
}

/** Vitrine da loja: `/loja/{slug}`. */
export function storefrontHref(slug: string): string {
  return `/loja/${encodeURIComponent(slug)}`;
}
