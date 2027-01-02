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
export function buildStoreThemeStyle(
  primaryColor: string | null,
  secondaryColor: string | null,
  theme: StorefrontThemeMode = "light",
): CSSProperties {
  const primary = primaryColor ?? DEFAULT_STORE_PRIMARY_COLOR;
  return {
    "--store-primary": primary,
    "--store-secondary": secondaryColor ?? DEFAULT_STORE_SECONDARY_COLOR,
    // Só a cor que a loja escolheu; sem cor de apoio, transparente: os modelos que não usavam a secundária ficam iguais.
    "--store-secondary-accent": secondaryColor ?? "transparent",
    "--store-on-primary": readableTextOn(primary),
    "--store-primary-text": readableAccentOn(primary, THEME_BACKGROUNDS[theme]),
  } as CSSProperties;
}

/** Tema da loja pública: claro ou escuro (decidido pelo modelo da loja, features/storefront/store-identity.ts). */
export type StorefrontThemeMode = "light" | "dark";

/**
 * JON-222 ordem visual 1 — fundos em que a cor da loja aparece como TEXTO
 * (preço, link, ícone): o fundo das homes (branco / neutral-950) e as
 * superfícies dos tokens do tema (app/globals.css) usadas em produto,
 * carrinho, checkout e pedido.
 */
export const THEME_BACKGROUNDS: Record<StorefrontThemeMode, readonly string[]> = {
  light: ["#FFFFFF", "#F6F7F9", "#F9F9FB", "#F4F4F7", "#EBEBEF"],
  dark: ["#0A0A0A", "#0E0E11", "#131316", "#1B1B1E", "#1F1F22", "#2A2A2D"],
};

export const MIN_TEXT_CONTRAST = 4.5;

function mix(hex: string, target: number, amount: number): string {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16);
    return Math.round(c + (target - c) * amount)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(1)}${channel(3)}${channel(5)}`.toUpperCase();
}

/**
 * JON-222 ordem visual 1 — a cor da loja usada como texto sobre os fundos
 * do tema. O lojista escolhe qualquer cor: amarelo sobre branco dá 1,3:1.
 * Mantém a cor quando ela já passa de 4,5:1 em todos os fundos; senão
 * escurece (tema claro) ou clareia (tema escuro) o mínimo necessário, em
 * passos de 5%. É a variável `--store-primary-text`; `--store-primary`
 * continua sendo a cor exata, para fundos de botão (com
 * `--store-on-primary` por cima).
 */
export function readableAccentOn(color: string, backgrounds: readonly string[]): string {
  const base = /^#[0-9A-Fa-f]{6}$/.test(color) ? color.toUpperCase() : DEFAULT_STORE_PRIMARY_COLOR;
  const passes = (c: string) => backgrounds.every((bg) => contrastRatio(c, bg) >= MIN_TEXT_CONTRAST);
  if (passes(base)) return base;
  const darkBackgrounds = backgrounds.every((bg) => relativeLuminance(bg) < 0.18);
  const target = darkBackgrounds ? 255 : 0;
  for (let step = 1; step <= 20; step += 1) {
    const candidate = mix(base, target, step * 0.05);
    if (passes(candidate)) return candidate;
  }
  return darkBackgrounds ? "#FFFFFF" : "#000000";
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
