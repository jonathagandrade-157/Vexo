/**
 * J-1 (JON-266, parte J) — paletas de destaque (acento) do painel do lojista e do master.
 *
 * Muda SÓ a cor de destaque (botão principal, item ativo do menu, foco, links); fundo e texto continuam branco e
 * preto neutros. Cada paleta gera, para os dois temas, as variáveis `--color-accent*`; o resto do CSS (apelidos
 * `primary*`, `tone-brand*`) aponta para elas em `app/globals.css`. Trocar de paleta é só trocar variáveis CSS:
 * sem folha nova, sem JS no caminho crítico.
 *
 * Contraste (WCAG) é calculado, nunca suposto: o preenchimento do botão passa de 3:1 sobre o fundo, o texto sobre
 * ele passa de 4,5:1, o texto de destaque passa de 4,5:1 e o foco de 3:1 sobre TODAS as superfícies do tema. A cor
 * escolhida pelo lojista (`tenants.primary_color`) é ajustada em luminosidade até passar; quando precisa mudar, a
 * paleta diz isso em `adjusted` para a tela avisar.
 *
 * Módulo puro e sem imports (o script `scripts/design/generate-accent-css.mjs` o carrega direto no Node).
 */

export type ThemeName = "light" | "dark";
type Rgb = readonly [number, number, number];
type Hsl = readonly [number, number, number];

export const ACCENT_PRESET_IDS = ["red", "blue", "green", "orange", "graphite", "pink"] as const;
export type AccentPresetId = (typeof ACCENT_PRESET_IDS)[number];
/** "store" = "Usar as cores da minha loja" (só no painel do lojista). */
export type AccentChoice = AccentPresetId | "store";
export const DEFAULT_ACCENT: AccentPresetId = "red";

export interface AccentThemeColors {
  /** Fundo do botão principal e das marcas de destaque. */
  accent: string;
  accentHover: string;
  /** Texto sobre `accent`. */
  onAccent: string;
  /** Texto de destaque (links, ação) sobre as superfícies do tema. */
  accentFg: string;
  focus: string;
  /** Fundo do item ativo do menu e dos cartões escolhidos. */
  navActiveBg: string;
  /** Texto do item ativo, sobre `navActiveBg`. */
  navActiveFg: string;
}

/** Tons que não mudam com o tema (apelidos `primary-fixed*` do Material). */
export interface AccentFixedColors {
  fixed: string;
  fixedDim: string;
  onFixed: string;
  onFixedVariant: string;
}

export interface AccentPalette {
  light: AccentThemeColors;
  dark: AccentThemeColors;
  fixed: AccentFixedColors;
  /** A cor de partida precisou mudar de luminosidade para passar no contraste. */
  adjusted: boolean;
}

export const ACCENT_PRESET_COPY: Record<AccentPresetId, { name: string; description: string }> = {
  red: { name: "Vermelho Only Seller", description: "A cor padrão." },
  blue: { name: "Azul", description: "Calmo e direto." },
  green: { name: "Verde", description: "Fresco e discreto." },
  orange: { name: "Laranja", description: "Quente e animado." },
  graphite: { name: "Grafite", description: "Preto no claro, branco no escuro." },
  pink: { name: "Rosa", description: "Vivo e moderno." },
};

/** Cor de partida de cada paleta, por tema. O vermelho padrão tem os valores fixos já validados (abaixo). */
const PRESET_BASES: Record<Exclude<AccentPresetId, "red">, { light: string; dark: string }> = {
  blue: { light: "#2563EB", dark: "#2563EB" },
  green: { light: "#15803D", dark: "#15803D" },
  orange: { light: "#C2410C", dark: "#C2410C" },
  graphite: { light: "#171717", dark: "#FAFAFA" },
  pink: { light: "#DB2777", dark: "#DB2777" },
};

/** Vermelho Only Seller: exatamente o que o produto já usava (contraste validado na JON-265). */
const RED_PALETTE: AccentPalette = {
  light: {
    accent: "#DF2E22",
    accentHover: "#C22A1D",
    onAccent: "#FFFFFF",
    accentFg: "#C22A1D",
    focus: "#C22A1D",
    navActiveBg: "#FDECEA",
    navActiveFg: "#B42318",
  },
  dark: {
    accent: "#DF2E22",
    accentHover: "#C22A1D",
    onAccent: "#FFFFFF",
    accentFg: "#FFC1C2",
    focus: "#FF9799",
    navActiveBg: "#30181B",
    navActiveFg: "#FFC1C2",
  },
  fixed: { fixed: "#FBE9E7", fixedDim: "#FFC1C2", onFixed: "#381A1E", onFixedVariant: "#8F1D14" },
  adjusted: false,
};

/**
 * Superfícies em que o texto de destaque e o foco aparecem (fundo, painel e contêineres dos neutros puros de
 * `app/globals.css`). O texto passa de 4,5:1 e o foco de 3:1 em TODAS.
 */
export const ACCENT_SURFACES: Record<ThemeName, readonly string[]> = {
  light: ["#FFFFFF", "#FAFAFA", "#F5F5F5", "#EEEEEE"],
  dark: ["#000000", "#0A0A0A", "#171717", "#262626"],
};
/** O preenchimento do botão precisa se destacar (3:1) do fundo da página e do painel. */
const FILL_BACKGROUNDS: Record<ThemeName, readonly string[]> = {
  light: ["#FFFFFF", "#FAFAFA"],
  dark: ["#000000", "#0A0A0A"],
};
export const MIN_TEXT_RATIO = 4.5;
export const MIN_UI_RATIO = 3;

const WHITE = "#FFFFFF";
const NEAR_BLACK = "#0A0A0A";

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9A-Fa-f]{6}$/.test(value);
}

function hexToRgb(hex: string): Rgb {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
}

/** `#RRGGBB` → "r g b" (o formato das variáveis `--color-*` do Tailwind). */
export function hexToTriplet(hex: string): string {
  return hexToRgb(hex).join(" ");
}

function rgbToHsl([r, g, b]: Rgb): Hsl {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb([h, s, l]: Hsl): Rgb {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const hn = h / 360;
  return [hue(hn + 1 / 3) * 255, hue(hn) * 255, hue(hn - 1 / 3) * 255];
}

const toHsl = (hex: string): Hsl => rgbToHsl(hexToRgb(hex));
const fromHsl = (hsl: Hsl): string => rgbToHex(hslToRgb(hsl));
const withLightness = ([h, s]: Hsl, l: number): Hsl => [h, s, Math.max(0, Math.min(1, l))];

function relativeLuminance(hex: string): number {
  const channel = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Razão de contraste WCAG entre duas cores `#RRGGBB`. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const passesAll = (color: string, backgrounds: readonly string[], ratio: number) => backgrounds.every((bg) => contrast(color, bg) >= ratio);

/**
 * Anda de 1 em 1% de luminosidade a partir da cor de partida, na direção dada (−1 escurece, +1 clareia), até o
 * teste passar. Mantém matiz e saturação. Sempre termina: no extremo (preto ou branco) os testes passam.
 */
function adjustLightness(start: Hsl, direction: 1 | -1, passes: (hex: string) => boolean): string {
  for (let step = 0; step <= 100; step += 1) {
    const candidate = fromHsl(withLightness(start, start[2] + (direction * step) / 100));
    if (passes(candidate)) return candidate;
  }
  return direction === 1 ? WHITE : "#000000";
}

/** Texto sobre um preenchimento: branco ou quase preto (o que tiver mais contraste); só no meio-termo, onde nenhum dos dois chega a 4,5:1, vai a preto puro. */
function readableOn(fill: string): string {
  const candidate = contrast(fill, WHITE) >= contrast(fill, NEAR_BLACK) ? WHITE : NEAR_BLACK;
  if (contrast(fill, candidate) >= MIN_TEXT_RATIO) return candidate;
  return contrast(fill, WHITE) >= contrast(fill, "#000000") ? WHITE : "#000000";
}

function deriveTheme(base: string, theme: ThemeName): { colors: AccentThemeColors; changed: boolean } {
  const hsl = toHsl(base);
  const away: 1 | -1 = theme === "light" ? -1 : 1; // para longe do fundo: escurece no claro, clareia no escuro
  const surfaces = ACCENT_SURFACES[theme];

  // O preenchimento se destaca (3:1) do fundo neutro E do fundo com toque leve (J-3): o toque é uma mistura da própria cor.
  const accent = adjustLightness(hsl, away, (c) => passesAll(c, [...FILL_BACKGROUNDS[theme], ...tintedBackgroundsFor(c, theme)], MIN_UI_RATIO));
  const onAccent = readableOn(accent);

  // Hover: um pouco mais escuro com texto branco, mais claro com texto escuro, sem perder 4,5:1 do texto.
  const accentHsl = toHsl(accent);
  const hoverDirection: 1 | -1 = onAccent === WHITE ? -1 : 1;
  let accentHover = accent;
  for (const delta of [7, 5, 3, 0]) {
    const candidate = fromHsl(withLightness(accentHsl, accentHsl[2] + (hoverDirection * delta) / 100));
    if (contrast(onAccent, candidate) >= MIN_TEXT_RATIO) {
      accentHover = candidate;
      break;
    }
  }

  const accentFg = adjustLightness(hsl, away, (c) => passesAll(c, surfaces, MIN_TEXT_RATIO));
  const focus = adjustLightness(hsl, away, (c) => passesAll(c, surfaces, MIN_UI_RATIO));

  const [h, s] = hsl;
  const navActiveBg = theme === "light" ? fromHsl([h, Math.min(1, s * 0.85), 0.95]) : fromHsl([h, s * 0.5, 0.12]);
  const navActiveFg = adjustLightness(hsl, away, (c) => contrast(c, navActiveBg) >= MIN_TEXT_RATIO);

  return {
    colors: { accent, accentHover, onAccent, accentFg, focus, navActiveBg, navActiveFg },
    changed: accent !== base.toUpperCase(),
  };
}

function deriveFixed(base: string): AccentFixedColors {
  const hsl = toHsl(base);
  const [h, s] = hsl;
  const fixed = fromHsl([h, Math.min(1, s * 0.85), 0.95]);
  const fixedDim = fromHsl([h, Math.min(1, s), 0.88]);
  const onFixed = fromHsl([h, s * 0.5, 0.17]);
  const onFixedVariant = adjustLightness([h, s, 0.3], -1, (c) => contrast(c, fixed) >= MIN_TEXT_RATIO);
  return { fixed, fixedDim, onFixed, onFixedVariant };
}

/**
 * Paleta completa (claro + escuro) a partir de uma cor (e, opcionalmente, outra para o escuro). Ajusta a
 * luminosidade até passar no contraste; `adjusted` diz se a cor de partida mudou.
 */
export function deriveAccentPalette(lightBase: string, darkBase: string = lightBase): AccentPalette {
  const light = deriveTheme(lightBase.toUpperCase(), "light");
  const dark = deriveTheme(darkBase.toUpperCase(), "dark");
  return { light: light.colors, dark: dark.colors, fixed: deriveFixed(lightBase), adjusted: light.changed || dark.changed };
}

const presetCache = new Map<AccentPresetId, AccentPalette>();

export function presetPalette(id: AccentPresetId): AccentPalette {
  if (id === "red") return RED_PALETTE;
  const cached = presetCache.get(id);
  if (cached) return cached;
  const bases = PRESET_BASES[id];
  const palette = deriveAccentPalette(bases.light, bases.dark);
  presetCache.set(id, palette);
  return palette;
}

export function isAccentPresetId(value: unknown): value is AccentPresetId {
  return typeof value === "string" && (ACCENT_PRESET_IDS as readonly string[]).includes(value);
}

/**
 * Valor guardado (cookie/localStorage) → escolha válida. Desconhecido, vazio ou adulterado vira o padrão (o da
 * plataforma, quando o MASTER definiu um; senão o vermelho); "store"
 * só vale quando a loja tem uma cor principal válida e a área aceita "minha loja" (painel do lojista).
 */
export function parseAccentChoice(
  value: string | null | undefined,
  options: { storeColor?: string | null; allowStore: boolean; fallback?: AccentPresetId },
): AccentChoice {
  if (isAccentPresetId(value)) return value;
  if (value === "store" && options.allowStore && isHexColor(options.storeColor)) return "store";
  return isAccentPresetId(options.fallback) ? options.fallback : DEFAULT_ACCENT;
}

/** Chaves da configuração da plataforma (`platform_settings`): a paleta padrão de cada área. */
export const PLATFORM_ACCENT_KEYS: Record<AccentArea, "default_accent_painel" | "default_accent_master"> = {
  painel: "default_accent_painel",
  master: "default_accent_master",
};

export function paletteForChoice(choice: AccentChoice, storeColor: string | null | undefined): AccentPalette {
  if (choice === "store" && isHexColor(storeColor)) return deriveAccentPalette(storeColor);
  return presetPalette(choice === "store" ? DEFAULT_ACCENT : choice);
}

/** Área da preferência: o painel do lojista e o master guardam escolhas separadas (uma nunca afeta a outra). */
export type AccentArea = "painel" | "master";

/** Só caracteres seguros no nome do cookie/chave: o id da pessoa é um uuid, mas nada de fora entra sem filtro. */
export function accentStorageKey(area: AccentArea, userId: string): string {
  return `os_accent_${area === "master" ? "m" : "p"}_${userId.replace(/[^a-zA-Z0-9-]/g, "")}`;
}

function themeDeclarations(colors: AccentThemeColors): string {
  return [
    `--color-accent:${hexToTriplet(colors.accent)}`,
    `--color-accent-hover:${hexToTriplet(colors.accentHover)}`,
    `--color-on-accent:${hexToTriplet(colors.onAccent)}`,
    `--color-accent-fg:${hexToTriplet(colors.accentFg)}`,
    `--color-focus:${hexToTriplet(colors.focus)}`,
    `--color-nav-active-bg:${hexToTriplet(colors.navActiveBg)}`,
    `--color-nav-active-fg:${hexToTriplet(colors.navActiveFg)}`,
  ].join(";");
}

function fixedDeclarations(fixed: AccentFixedColors): string {
  return [
    `--color-accent-fixed:${hexToTriplet(fixed.fixed)}`,
    `--color-accent-fixed-dim:${hexToTriplet(fixed.fixedDim)}`,
    `--color-accent-on-fixed:${hexToTriplet(fixed.onFixed)}`,
    `--color-accent-on-fixed-variant:${hexToTriplet(fixed.onFixedVariant)}`,
  ].join(";");
}

/**
 * J-3 — fundo com "toque leve" da cor de destaque (opção do painel do lojista e do master; a vitrine fica fora).
 *
 * Só o FUNDO da página e as superfícies de segundo nível (`--bg`, `--color-app/background/surface/surface-dim`,
 * `surface-container-low/-container`) recebem uma fração da cor de destaque da paleta ativa: ~3,5% no claro e 6% no escuro
 * (no escuro o preto puro precisa de um pouco mais para o toque aparecer). Os CARDS (`--color-panel`,
 * `surface-container-lowest`, `--surface`) continuam brancos / #0A0A0A, então tabelas e números seguem com o mesmo contraste.
 * A borda recebe um ajuste mínimo. É uma mistura calculada da paleta, nunca uma cor nova escolhida à mão; o contraste (AA)
 * de todos os textos sobre o fundo tingido é conferido em tests/unit/bg-tint.test.ts para cada paleta, nos dois temas.
 */
export const BG_TINT_VALUES = ["neutral", "soft"] as const;
export type BgTint = (typeof BG_TINT_VALUES)[number];
export const DEFAULT_BG_TINT: BgTint = "neutral";

export function parseBgTint(value: string | null | undefined): BgTint {
  return value === "soft" ? "soft" : DEFAULT_BG_TINT;
}

/** Cookie/localStorage por pessoa e por área, como a paleta (o id da pessoa é filtrado do mesmo jeito). */
export function bgTintStorageKey(area: AccentArea, userId: string): string {
  return `os_bg_${area === "master" ? "m" : "p"}_${userId.replace(/[^a-zA-Z0-9-]/g, "")}`;
}

/** Fração da cor de destaque misturada ao fundo (fundo, superfícies de 2º nível, borda). */
export const TINT_AMOUNT: Record<ThemeName, { background: number; border: number }> = {
  light: { background: 0.035, border: 0.03 },
  dark: { background: 0.06, border: 0.04 },
};

/** Neutros de partida de cada tema (os mesmos de `app/globals.css`). */
const TINT_BASES: Record<ThemeName, { background: string; surface2Low: string; surface2: string; border: string }> = {
  light: { background: "#FFFFFF", surface2Low: "#FAFAFA", surface2: "#F5F5F5", border: "#E5E5E5" },
  dark: { background: "#000000", surface2Low: "#111111", surface2: "#171717", border: "#262626" },
};

/** Fundos do painel com o toque leve da cor `accent` (página e superfícies de 2º nível). */
function tintedBackgroundsFor(accent: string, theme: ThemeName): string[] {
  const base = TINT_BASES[theme];
  const { background } = TINT_AMOUNT[theme];
  return [mixHex(base.background, accent, background), mixHex(base.surface2Low, accent, background)];
}

function mixHex(base: string, accent: string, amount: number): string {
  const [br, bg, bb] = hexToRgb(base);
  const [ar, ag, ab] = hexToRgb(accent);
  return rgbToHex([br + (ar - br) * amount, bg + (ag - bg) * amount, bb + (ab - bb) * amount]);
}

export interface TintedSurfaces {
  background: string;
  surface2Low: string;
  surface2: string;
  border: string;
}

/** Superfícies tingidas de uma paleta num tema (a cor de destaque é a do botão principal daquele tema). */
export function tintedSurfaces(palette: AccentPalette, theme: ThemeName): TintedSurfaces {
  const accent = palette[theme].accent;
  const base = TINT_BASES[theme];
  const { background, border } = TINT_AMOUNT[theme];
  return {
    background: mixHex(base.background, accent, background),
    surface2Low: mixHex(base.surface2Low, accent, background),
    surface2: mixHex(base.surface2, accent, background),
    border: mixHex(base.border, accent, border),
  };
}

function tintDeclarations(surfaces: TintedSurfaces): string {
  const bg = hexToTriplet(surfaces.background);
  return [
    `--bg:${surfaces.background}`,
    `--border:${surfaces.border}`,
    `--color-app:${bg}`,
    `--color-background:${bg}`,
    `--color-surface:${bg}`,
    `--color-surface-dim:${bg}`,
    `--color-surface-container-low:${hexToTriplet(surfaces.surface2Low)}`,
    `--color-surface-container:${hexToTriplet(surfaces.surface2)}`,
    `--color-line:${hexToTriplet(surfaces.border)}`,
  ].join(";");
}

/** Regras do toque leve de uma paleta. `rootSelector` já identifica paleta E fundo (`[data-accent="x"][data-bg-tint="soft"]`). */
export function renderTintRules(rootSelector: string, palette: AccentPalette): string {
  return [
    `${rootSelector}[data-theme="light"]{${tintDeclarations(tintedSurfaces(palette, "light"))}}`,
    `${rootSelector}[data-theme="dark"],${rootSelector}:not([data-theme]){${tintDeclarations(tintedSurfaces(palette, "dark"))}}`,
  ].join("\n");
}

export const tintRootSelector = (choice: AccentChoice) => `:root:has([data-accent="${choice}"][data-bg-tint="soft"])`;

/**
 * Regras CSS de uma paleta: as variáveis de cada tema e os tons fixos. `rootSelector` é o que identifica a paleta
 * em `:root` (ex.: `:root:has([data-accent="blue"])`): o atributo fica num invólucro do painel e `:has` o leva até
 * o `<html>`, de modo que diálogos e menus que abrem fora do invólucro (portais no fim do body) também mudam.
 */
export function renderAccentRules(rootSelector: string, palette: AccentPalette): string {
  // Sem `data-theme` (antes do script do tema, ou com JavaScript desligado) o CSS base é o escuro: a paleta segue.
  return [
    `${rootSelector}[data-theme="light"]{${themeDeclarations(palette.light)}}`,
    `${rootSelector}[data-theme="dark"],${rootSelector}:not([data-theme]){${themeDeclarations(palette.dark)}}`,
    `${rootSelector}{${fixedDeclarations(palette.fixed)}}`,
  ].join("\n");
}

export const accentRootSelector = (choice: AccentChoice) => `:root:has([data-accent="${choice}"])`;

/** CSS das paletas prontas (todas menos o vermelho padrão, que já é o valor base de `globals.css`) + o toque leve de cada uma. */
export function renderPresetAccentCss(): string {
  const palettes = ACCENT_PRESET_IDS.filter((id) => id !== "red")
    .map((id) => `/* ${id} */\n${renderAccentRules(accentRootSelector(id), presetPalette(id))}`)
    .join("\n");
  const tints = ACCENT_PRESET_IDS.map((id) => `/* ${id}: fundo com toque leve */\n${renderTintRules(tintRootSelector(id), presetPalette(id))}`).join("\n");
  return `${palettes}\n${tints}`;
}

/** CSS de "cores da minha loja" (servidor) — só números derivados de um `#RRGGBB` validado, nunca texto livre. */
export function renderStoreAccentCss(storeColor: string): string {
  const palette = deriveAccentPalette(storeColor);
  return `${renderAccentRules(accentRootSelector("store"), palette)}\n${renderTintRules(tintRootSelector("store"), palette)}`;
}

/** CSS da prévia ao vivo (`html` dá mais especificidade: vence a paleta salva sem depender da ordem). */
export function renderPreviewAccentCss(palette: AccentPalette): string {
  // A prévia também carrega o toque leve da paleta em teste; ele só vale quando o wrapper está com data-bg-tint="soft".
  return `${renderAccentRules("html:root:has([data-accent-root])", palette)}\n${renderTintRules('html:root:has([data-accent-root][data-bg-tint="soft"])', palette)}`;
}
