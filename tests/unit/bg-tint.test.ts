import { describe, expect, it } from "vitest";

import {
  ACCENT_PRESET_IDS,
  MIN_TEXT_RATIO,
  MIN_UI_RATIO,
  contrast,
  deriveAccentPalette,
  parseBgTint,
  presetPalette,
  renderPresetAccentCss,
  renderStoreAccentCss,
  tintedSurfaces,
  bgTintStorageKey,
  type AccentPalette,
  type ThemeName,
} from "@/features/theme/accent";

/** Cores de texto do painel (app/globals.css) que aparecem sobre o fundo e as superfícies de 2º nível. */
const TEXT: Record<ThemeName, Record<string, string>> = {
  light: { fg: "#0A0A0A", "fg-muted": "#525252", success: "#14633A", critical: "#9E1C14", neutral: "#404040", warning: "#6B4A00" },
  dark: { fg: "#FAFAFA", "fg-muted": "#A3A3A3", success: "#8BE4AE", critical: "#FFAAA9", neutral: "#E5E5E5", warning: "#F5D06E" },
};
const CARD: Record<ThemeName, string> = { light: "#FFFFFF", dark: "#0A0A0A" };

const STORE_COLORS = ["#2563EB", "#15803D", "#F59E0B", "#FACC15", "#7C3AED", "#0EA5E9", "#FFFFFF", "#000000", "#84CC16", "#EC4899"];
const palettes: [string, AccentPalette][] = [
  ...ACCENT_PRESET_IDS.map((id) => [id, presetPalette(id)] as [string, AccentPalette]),
  ...STORE_COLORS.map((color) => [`loja ${color}`, deriveAccentPalette(color)] as [string, AccentPalette]),
];

describe("fundo com toque leve: contraste AA em toda paleta × tema", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const [name, palette] of palettes) {
      it(`${name} no ${theme === "light" ? "claro" : "escuro"}`, () => {
        const surfaces = tintedSurfaces(palette, theme);
        const tinted = [surfaces.background, surfaces.surface2Low, surfaces.surface2];
        const colors = palette[theme];
        for (const surface of tinted) {
          for (const [label, hex] of Object.entries(TEXT[theme])) expect(contrast(hex, surface), `${label} sobre ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_RATIO);
          expect(contrast(colors.accentFg, surface), `texto de destaque sobre ${surface}`).toBeGreaterThanOrEqual(MIN_TEXT_RATIO);
          expect(contrast(colors.focus, surface), `foco sobre ${surface}`).toBeGreaterThanOrEqual(MIN_UI_RATIO);
        }
        // O preenchimento do botão se destaca da página e do painel (como já era nos neutros); nos fundos tingidos também.
        for (const surface of [surfaces.background, surfaces.surface2Low]) {
          expect(contrast(colors.accent, surface), `botão principal sobre ${surface}`).toBeGreaterThanOrEqual(MIN_UI_RATIO);
        }
        // Os cartões ficam exatamente como eram: o texto segue com o mesmo contraste sobre eles.
        for (const [label, hex] of Object.entries(TEXT[theme])) expect(contrast(hex, CARD[theme]), label).toBeGreaterThanOrEqual(MIN_TEXT_RATIO);
      });
    }
  }
});

describe("fundo com toque leve: forma do resultado", () => {
  it("é leve (poucos pontos de diferença do neutro) e nunca passa do limite de 8% em nenhum canal", () => {
    for (const [, palette] of palettes) {
      for (const theme of ["light", "dark"] as const) {
        const base = theme === "light" ? 255 : 0;
        const bg = tintedSurfaces(palette, theme).background;
        for (const channel of [1, 3, 5]) expect(Math.abs(parseInt(bg.slice(channel, channel + 2), 16) - base)).toBeLessThanOrEqual(Math.round(255 * 0.08));
      }
    }
  });
  it("o toque do vermelho é avermelhado e o do azul é azulado (a cor de destaque manda)", () => {
    const red = tintedSurfaces(presetPalette("red"), "light").background;
    const blue = tintedSurfaces(presetPalette("blue"), "light").background;
    expect(parseInt(red.slice(1, 3), 16)).toBeGreaterThan(parseInt(red.slice(3, 5), 16));
    expect(parseInt(blue.slice(5, 7), 16)).toBeGreaterThan(parseInt(blue.slice(1, 3), 16));
  });
  it("o CSS gerado só mexe em fundo e borda: nunca em cartões nem em cores de destaque", () => {
    const css = `${renderPresetAccentCss()}\n${renderStoreAccentCss("#2563EB")}`;
    const tintRules = css.split("\n").filter((line) => line.includes('[data-bg-tint="soft"]'));
    expect(tintRules.length).toBeGreaterThanOrEqual(2 * (ACCENT_PRESET_IDS.length + 1));
    for (const rule of tintRules) {
      expect(rule).not.toMatch(/--color-panel|--color-raised|surface-container-lowest|--surface:|--surface-raised|--color-accent/);
      expect(rule).toMatch(/--color-background:/);
    }
  });
  it("preferência: só 'soft' liga; qualquer outra coisa é neutro; a chave filtra o id", () => {
    expect(parseBgTint("soft")).toBe("soft");
    for (const value of [undefined, null, "", "neutral", "SOFT", "<script>"]) expect(parseBgTint(value as string | null | undefined)).toBe("neutral");
    expect(bgTintStorageKey("painel", "ab-12;x")).toBe("os_bg_p_ab-12x");
    expect(bgTintStorageKey("master", "ab-12")).toBe("os_bg_m_ab-12");
  });
});
