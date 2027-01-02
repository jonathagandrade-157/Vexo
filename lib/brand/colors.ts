/**
 * Cores da marca VEXO para onde não há CSS: ícone do app, imagem de
 * compartilhamento, manifest e e-mails. Os mesmos valores estão nos tokens
 * de app/globals.css (`action`/`accent` do tema claro e escuro); trocar a
 * cor é trocar aqui e lá — tests/unit/brand-palette.test.ts confere que os
 * dois batem e que nenhum roxo antigo volta.
 *
 * Logo, ícone, imagem de compartilhamento e e-mail ficam em tinta e branco;
 * o acento só aparece em link.
 */
export const BRAND_COLORS = {
  /** Tinta: botão principal e fundo do ícone (tema claro). */
  ink: "#111214",
  onInk: "#FFFFFF",
  /** Fundo escuro (tema escuro e imagem de compartilhamento). */
  night: "#0B0B0C",
  /** Texto claro sobre o fundo escuro. */
  paper: "#F4F4F5",
  /** Texto de apoio sobre o fundo escuro. */
  mutedOnNight: "#A3A4AB",
  /** Linha fina sobre o fundo escuro. */
  lineOnNight: "#2A2A2E",
  /** Acento (link) no tema claro e no escuro. */
  accent: "#1457D9",
  accentOnNight: "#7FB0FF",
} as const;
