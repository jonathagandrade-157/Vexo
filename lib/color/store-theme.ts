import type { CSSProperties } from "react";

/**
 * Sprint 1 — Fase B2. Cores padrão quando o tenant não personalizou nada
 * (`primary_color`/`secondary_color` NULL) — únicas em todo o projeto:
 * o preview de `/painel/configuracoes/aparencia` (Fase A) e a storefront
 * pública (Fase B2) leem daqui, nunca cada um com seu próprio hardcode
 * (antes desta etapa, `appearance-form.tsx` tinha esses valores soltos —
 * movidos para cá para as duas pontas nunca divergirem).
 */
export const DEFAULT_STORE_PRIMARY_COLOR = "#7C3AED";
export const DEFAULT_STORE_SECONDARY_COLOR = "#3B82F6";

/**
 * Monta as CSS custom properties de identidade visual da loja
 * (`--store-primary`/`--store-secondary`) — nunca uma classe Tailwind
 * gerada dinamicamente (Tailwind compila em build time; cor por tenant só
 * é possível via variável CSS). Quem usa isto precisa aplicar o resultado
 * num elemento que ENVOLVA só a árvore da storefront pública
 * (`StorefrontShell`) — nunca em `:root`/no layout raiz do app, para
 * nunca vazar para `/painel`/`/master` nem para outra loja.
 */
export function buildStoreThemeStyle(primaryColor: string | null, secondaryColor: string | null): CSSProperties {
  const primary = primaryColor ?? DEFAULT_STORE_PRIMARY_COLOR;
  return {
    "--store-primary": primary,
    "--store-secondary": secondaryColor ?? DEFAULT_STORE_SECONDARY_COLOR,
    "--store-on-primary": readableTextOn(primary),
  } as CSSProperties;
}

const LIGHT_TEXT = "#FFFFFF";
const DARK_TEXT = "#111827";

function relativeLuminance(hex: string): number {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Razão de contraste WCAG entre duas cores `#RRGGBB`. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * JON-222 etapa 9 — cor do texto sobre a cor principal da loja. O lojista
 * escolhe qualquer cor (`primary_color` livre): branco fixo sumia num
 * amarelo ou verde-claro. Escolhe branco ou quase preto, o que der mais
 * contraste (`--store-on-primary`). Cor fora do formato cai no branco.
 */
export function readableTextOn(background: string): string {
  if (!/^#[0-9A-Fa-f]{6}$/.test(background)) return LIGHT_TEXT;
  return contrastRatio(background, LIGHT_TEXT) >= contrastRatio(background, DARK_TEXT) ? LIGHT_TEXT : DARK_TEXT;
}
