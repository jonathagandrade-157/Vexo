import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  ACCENT_PRESET_IDS,
  ACCENT_SURFACES,
  DEFAULT_ACCENT,
  accentStorageKey,
  contrast,
  deriveAccentPalette,
  hexToTriplet,
  isHexColor,
  paletteForChoice,
  parseAccentChoice,
  presetPalette,
  renderPresetAccentCss,
  renderStoreAccentCss,
  type AccentPalette,
  type ThemeName,
} from "@/features/theme/accent";

/** JON-266 J-1 — paletas de destaque: contraste calculado, cores difíceis, gerador em dia e cookie isolado. */

const FILL_BACKGROUNDS: Record<ThemeName, string[]> = { light: ["#FFFFFF", "#FAFAFA"], dark: ["#000000", "#0A0A0A"] };

function violations(palette: AccentPalette): string[] {
  const out: string[] = [];
  for (const theme of ["light", "dark"] as const) {
    const c = palette[theme];
    const surfaces = ACCENT_SURFACES[theme];
    if (!FILL_BACKGROUNDS[theme].every((bg) => contrast(c.accent, bg) >= 3)) out.push(`${theme}: botão < 3:1 sobre o fundo`);
    if (contrast(c.onAccent, c.accent) < 4.5) out.push(`${theme}: texto do botão < 4,5:1`);
    if (contrast(c.onAccent, c.accentHover) < 4.5) out.push(`${theme}: texto do botão (hover) < 4,5:1`);
    if (!surfaces.every((bg) => contrast(c.accentFg, bg) >= 4.5)) out.push(`${theme}: texto de destaque < 4,5:1`);
    if (!surfaces.every((bg) => contrast(c.focus, bg) >= 3)) out.push(`${theme}: foco < 3:1`);
    if (contrast(c.navActiveFg, c.navActiveBg) < 4.5) out.push(`${theme}: item ativo < 4,5:1`);
  }
  if (contrast(palette.fixed.onFixedVariant, palette.fixed.fixed) < 4.5) out.push("fixo: variante < 4,5:1");
  if (contrast(palette.fixed.onFixed, palette.fixed.fixed) < 7) out.push("fixo: texto < 7:1");
  return out;
}

describe("paletas prontas", () => {
  for (const id of ACCENT_PRESET_IDS) {
    it(`${id}: passa no contraste nos dois temas`, () => {
      expect(violations(presetPalette(id))).toEqual([]);
    });
  }

  it("as paletas prontas não precisam de ajuste (as cores de partida já passam)", () => {
    for (const id of ACCENT_PRESET_IDS) expect(presetPalette(id).adjusted, id).toBe(false);
  });

  it("vermelho Only Seller mantém exatamente os valores que o produto já usava", () => {
    const red = presetPalette(DEFAULT_ACCENT);
    expect(red.light.accent).toBe("#DF2E22");
    expect(red.dark.accent).toBe("#DF2E22");
    expect(red.dark.accentFg).toBe("#FFC1C2");
    expect(red.light.focus).toBe("#C22A1D");
  });

  it("grafite: preto no claro e branco no escuro, com o texto do botão invertido", () => {
    const graphite = presetPalette("graphite");
    expect(graphite.light.accent).toBe("#171717");
    expect(graphite.light.onAccent).toBe("#FFFFFF");
    expect(graphite.dark.accent).toBe("#FAFAFA");
    expect(graphite.dark.onAccent).toBe("#0A0A0A");
  });
});

describe("cores difíceis da loja", () => {
  const hard = { amarelo: "#FFEB00", ciano: "#00FFFF", "quase branco": "#FEFEFE", "quase preto": "#010101", "meio-termo": "#808080", magenta: "#FF00FF" };
  for (const [name, color] of Object.entries(hard)) {
    it(`${name} (${color}) vira uma paleta que passa no contraste`, () => {
      expect(violations(deriveAccentPalette(color))).toEqual([]);
    });
  }

  it("amarelo e quase branco precisam de ajuste no tema claro e dizem isso (adjusted)", () => {
    expect(deriveAccentPalette("#FFEB00").adjusted).toBe(true);
    expect(deriveAccentPalette("#FEFEFE").adjusted).toBe(true);
    expect(deriveAccentPalette("#010101").adjusted).toBe(true); // o escuro precisa clarear
  });

  it("cor que já passa não muda", () => {
    const blue = deriveAccentPalette("#2563EB");
    expect(blue.adjusted).toBe(false);
    expect(blue.light.accent).toBe("#2563EB");
  });

  it("6.000 cores sorteadas: nenhuma quebra o contraste", () => {
    let seed = 20261231;
    const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    for (let i = 0; i < 6000; i += 1) {
      const color = `#${[0, 1, 2].map(() => Math.floor(next() * 256).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
      const found = violations(deriveAccentPalette(color));
      if (found.length) throw new Error(`${color}: ${found.join("; ")}`);
    }
  });
});

describe("escolha e cookie", () => {
  it("valor desconhecido, vazio ou adulterado vira o vermelho padrão", () => {
    for (const bad of [undefined, null, "", "roxo", "RED", "red;drop", "<script>", "__proto__"]) {
      expect(parseAccentChoice(bad, { allowStore: true, storeColor: "#2563EB" }), String(bad)).toBe("red");
    }
  });

  it("as paletas prontas valem nas duas áreas", () => {
    for (const id of ACCENT_PRESET_IDS) {
      expect(parseAccentChoice(id, { allowStore: false })).toBe(id);
      expect(parseAccentChoice(id, { allowStore: true, storeColor: null })).toBe(id);
    }
  });

  it('"store" só vale no painel e com cor da loja válida', () => {
    expect(parseAccentChoice("store", { allowStore: true, storeColor: "#2563EB" })).toBe("store");
    expect(parseAccentChoice("store", { allowStore: false, storeColor: "#2563EB" })).toBe("red");
    expect(parseAccentChoice("store", { allowStore: true, storeColor: null })).toBe("red");
    expect(parseAccentChoice("store", { allowStore: true, storeColor: "vermelho" })).toBe("red");
  });

  it("o nome do cookie leva a área e o id da pessoa (isolado por usuário e por área) e nada fora do alfabeto seguro", () => {
    const a = accentStorageKey("painel", "11111111-aaaa");
    const b = accentStorageKey("painel", "22222222-bbbb");
    const m = accentStorageKey("master", "11111111-aaaa");
    expect(new Set([a, b, m]).size).toBe(3);
    expect(a).toBe("os_accent_p_11111111-aaaa");
    expect(m).toBe("os_accent_m_11111111-aaaa");
    expect(accentStorageKey("painel", "x; Path=/;\nSet-Cookie: y")).toMatch(/^os_accent_p_[a-zA-Z0-9-]*$/);
  });

  it('"store" sem cor válida cai no vermelho em paletteForChoice', () => {
    expect(paletteForChoice("store", null)).toBe(presetPalette("red"));
    expect(paletteForChoice("store", "#2563EB").light.accent).toBe("#2563EB");
  });
});

describe("CSS gerado", () => {
  it("a regra da loja só carrega números derivados de um #RRGGBB (nada de texto livre)", () => {
    const css = renderStoreAccentCss("#12AB34");
    expect(css).toMatch(/^:root:has\(\[data-accent="store"\]\)\[data-theme="light"\]\{/);
    // Inclui o toque leve do fundo (J-3): o seletor ganha `[data-bg-tint="soft"]` e as regras trazem `--bg`/`--border` e #RRGGBB calculados.
    expect(css.replace(/:root:has\(\[data-accent="store"\](?:\[data-bg-tint="soft"\])?\)|:not\(\[data-theme\]\)|\[data-theme="(?:light|dark)"\]|#[0-9A-F]{6}|--(?:color-)?[a-z-]+|[0-9 ;:,{}\n]/g, "")).toBe("");
    expect(isHexColor("#12AB34")).toBe(true);
    expect(isHexColor("#12AB34; } body { display:none")).toBe(false);
    expect(hexToTriplet("#12AB34")).toBe("18 171 52");
  });

  it("app/globals.css traz exatamente o que o gerador escreve (rode `npm run design:accents`)", () => {
    const css = readFileSync("app/globals.css", "utf8");
    const from = css.indexOf("/* accent-presets:begin */");
    const to = css.indexOf("/* accent-presets:end */");
    expect(from).toBeGreaterThan(-1);
    expect(css.slice(from + "/* accent-presets:begin */".length, to).trim()).toBe(renderPresetAccentCss().trim());
  });
});
