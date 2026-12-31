import type { Config } from "tailwindcss";

const colorVar = (name: string) => `rgb(var(--color-${name}) / <alpha-value>)`;

/**
 * Tokens do Only Seller (JON-265). Os valores vivem em `app/globals.css`
 * (claro e escuro) e a especificação em `docs/design/only-seller-design.md`.
 *
 * - Nomes semânticos novos: app, panel, raised, field, sidebar, line, fg,
 *   fg-muted, accent, accent-hover, on-accent, accent-fg, focus, success,
 *   critical, neutral, warning (cada um de status com `-bg`).
 * - Os nomes antigos (Material 3 do Stitch: primary, surface-container-*,
 *   on-surface, tone-*...) continuam existindo como apelidos que apontam
 *   para a paleta nova; as telas ainda não migradas seguem funcionando.
 * - Não ajuste valores para uma tela só: mude o token.
 */
const config: Config = {
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./features/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        surface: colorVar("surface"),
        "surface-dim": colorVar("surface-dim"),
        "surface-bright": colorVar("surface-bright"),
        "surface-container-lowest": colorVar("surface-container-lowest"),
        "surface-container-low": colorVar("surface-container-low"),
        "surface-container": colorVar("surface-container"),
        "surface-container-high": colorVar("surface-container-high"),
        "surface-container-highest": colorVar("surface-container-highest"),
        "on-surface": colorVar("on-surface"),
        "on-surface-variant": colorVar("on-surface-variant"),
        "inverse-surface": colorVar("inverse-surface"),
        "inverse-on-surface": colorVar("inverse-on-surface"),
        outline: colorVar("outline"),
        "outline-variant": colorVar("outline-variant"),
        "surface-tint": colorVar("surface-tint"),
        // Selos (status/origem): par texto/fundo por tom, claro e escuro em app/globals.css.
        ...Object.fromEntries(
          ["warning", "info", "success", "violet", "danger", "brand"].flatMap((tone) => [
            [`tone-${tone}`, colorVar(`tone-${tone}`)],
            [`tone-${tone}-container`, colorVar(`tone-${tone}-container`)],
          ]),
        ),
        app: colorVar("app"),
        panel: colorVar("panel"),
        raised: colorVar("raised"),
        field: colorVar("field"),
        sidebar: colorVar("sidebar"),
        line: colorVar("line"),
        fg: colorVar("fg"),
        "fg-muted": colorVar("fg-muted"),
        accent: colorVar("accent"),
        "accent-hover": colorVar("accent-hover"),
        "on-accent": colorVar("on-accent"),
        "accent-fg": colorVar("accent-fg"),
        focus: colorVar("focus"),
        "nav-active-bg": colorVar("nav-active-bg"),
        "brand-red": colorVar("brand-red"),
        "brand-red-deep": colorVar("brand-red-deep"),
        "brand-ink": colorVar("brand-ink"),
        "brand-ink-raised": colorVar("brand-ink-raised"),
        "brand-ink-line": colorVar("brand-ink-line"),
        "brand-ink-fg": colorVar("brand-ink-fg"),
        "brand-ink-muted": colorVar("brand-ink-muted"),
        "brand-paper": colorVar("brand-paper"),
        "brand-paper-fg": colorVar("brand-paper-fg"),
        "brand-paper-muted": colorVar("brand-paper-muted"),
        "brand-paper-line": colorVar("brand-paper-line"),
        "brand-paper-soft": colorVar("brand-paper-soft"),
        "nav-active-fg": colorVar("nav-active-fg"),
        ...Object.fromEntries(
          ["success", "critical", "neutral", "warning"].flatMap((status) => [
            [status, colorVar(status)],
            [`${status}-bg`, colorVar(`${status}-bg`)],
          ]),
        ),
        primary: colorVar("primary"),
        "on-primary": colorVar("on-primary"),
        "primary-container": colorVar("primary-container"),
        "on-primary-container": colorVar("on-primary-container"),
        "inverse-primary": colorVar("inverse-primary"),
        secondary: colorVar("secondary"),
        "on-secondary": colorVar("on-secondary"),
        "secondary-container": colorVar("secondary-container"),
        "on-secondary-container": colorVar("on-secondary-container"),
        tertiary: colorVar("tertiary"),
        "on-tertiary": colorVar("on-tertiary"),
        "tertiary-container": colorVar("tertiary-container"),
        "on-tertiary-container": colorVar("on-tertiary-container"),
        error: colorVar("error"),
        "on-error": colorVar("on-error"),
        "error-container": colorVar("error-container"),
        "on-error-container": colorVar("on-error-container"),
        "primary-fixed": colorVar("primary-fixed"),
        "primary-fixed-dim": colorVar("primary-fixed-dim"),
        "on-primary-fixed": colorVar("on-primary-fixed"),
        "on-primary-fixed-variant": colorVar("on-primary-fixed-variant"),
        "secondary-fixed": colorVar("secondary-fixed"),
        "secondary-fixed-dim": colorVar("secondary-fixed-dim"),
        "on-secondary-fixed": colorVar("on-secondary-fixed"),
        "on-secondary-fixed-variant": colorVar("on-secondary-fixed-variant"),
        "tertiary-fixed": colorVar("tertiary-fixed"),
        "tertiary-fixed-dim": colorVar("tertiary-fixed-dim"),
        "on-tertiary-fixed": colorVar("on-tertiary-fixed"),
        "on-tertiary-fixed-variant": colorVar("on-tertiary-fixed-variant"),
        background: colorVar("background"),
        "on-background": colorVar("on-background"),
        "surface-variant": colorVar("surface-variant"),
      },
      // O vermelho da marca como TEXTO não passa de 4,5:1 no escuro; `text-primary` usa a variante de texto
      // (rosa claro no escuro, vermelho profundo no claro). Fundo e borda continuam no vermelho da marca.
      textColor: {
        primary: colorVar("primary-text"),
      },
      fontFamily: {
        display: ["var(--font-geist-sans)", "system-ui", "sans-serif"],
        body: ["var(--font-geist-sans)", "system-ui", "sans-serif"],
        label: ["var(--font-geist-sans)", "system-ui", "sans-serif"],
        // Geist Mono só para SKU, código e números de tabela.
        mono: ["var(--font-geist-mono)", "ui-monospace", "monospace"],
      },
      // Escala base (vitrine, site e login ficam como estavam). O painel aplica a escala do Only Seller por
      // cima, em `app/globals.css` (`:root:has([data-panel])`): título de página 29/730, módulo 18/730,
      // texto 14, rótulo 12/600.
      fontSize: {
        "display-lg": ["48px", { lineHeight: "56px", letterSpacing: "-0.02em", fontWeight: "700" }],
        "display-lg-mobile": ["36px", { lineHeight: "44px", letterSpacing: "-0.02em", fontWeight: "700" }],
        "headline-md": ["30px", { lineHeight: "38px", letterSpacing: "-0.01em", fontWeight: "600" }],
        "headline-sm": ["24px", { lineHeight: "32px", fontWeight: "600" }],
        "body-lg": ["18px", { lineHeight: "28px", fontWeight: "400" }],
        "body-md": ["16px", { lineHeight: "24px", fontWeight: "400" }],
        "body-sm": ["14px", { lineHeight: "20px", fontWeight: "400" }],
        "label-md": ["13px", { lineHeight: "16px", letterSpacing: "0.02em", fontWeight: "500" }],
        "label-sm": ["11px", { lineHeight: "14px", letterSpacing: "0.05em", fontWeight: "500" }],
      },
      borderRadius: {
        sm: "0.125rem",
        DEFAULT: "0.25rem",
        md: "0.375rem",
        lg: "0.5rem",
        xl: "0.75rem",
        full: "9999px",
        // Raios do Only Seller: campo 8, botão 9, painel 12, diálogo 18 (pílula só para status).
        field: "8px",
        button: "9px",
        panel: "12px",
        dialog: "18px",
      },
      spacing: {
        gutter: "24px",
        "margin-mobile": "16px",
        "margin-desktop": "32px",
      },
      maxWidth: {
        "container-max": "1440px",
      },
    },
  },
};

export default config;
