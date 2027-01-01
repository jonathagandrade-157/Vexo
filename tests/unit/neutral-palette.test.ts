import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { contrast } from "@/features/theme/accent";

/**
 * JON-266 J-1 — neutros puros: branco e preto de verdade, cinza sem matiz (R = G = B), com a separação por borda.
 * Lê os dois temas direto de `app/globals.css`, então o que o CSS diz é o que se testa.
 */

const css = readFileSync("app/globals.css", "utf8");

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`bloco ${selector} não encontrado`);
  return css.slice(start, css.indexOf("\n}\n", start));
}

const BLOCKS = { dark: block(':root,\n[data-theme="dark"]'), light: block('[data-theme="light"]') } as const;

/** Valores do tema; o que o bloco claro não redefine (blocos de cor do site público) herda do `:root`, como no CSS. */
function tokens(theme: "light" | "dark"): Map<string, string> {
  const map = theme === "light" ? tokens("dark") : new Map<string, string>();
  for (const match of BLOCKS[theme].matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) map.set(match[1]!, match[2]!.trim());
  return map;
}

const triplet = (value: string): [number, number, number] => value.split(" ").map(Number) as [number, number, number];
const toHex = (rgb: [number, number, number]) => `#${rgb.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
const colorToken = (theme: "light" | "dark", name: string) => toHex(triplet(tokens(theme).get(`--color-${name}`)!));
const hexToken = (theme: "light" | "dark", name: string) => tokens(theme).get(`--${name}`)!.toLowerCase();

/** Trincas `--color-*` que são cinza neutro (fundo, superfícies, linha, texto, apelidos neutros do Material). */
const NEUTRAL_TRIPLETS = [
  "app", "panel", "raised", "field", "sidebar", "line", "fg", "fg-muted",
  "surface", "surface-dim", "surface-bright", "surface-container-lowest", "surface-container-low", "surface-container",
  "surface-container-high", "surface-container-highest", "on-surface", "on-surface-variant", "inverse-surface",
  "inverse-on-surface", "outline", "outline-variant", "secondary", "on-secondary", "secondary-container",
  "on-secondary-container", "secondary-fixed", "secondary-fixed-dim", "on-secondary-fixed", "on-secondary-fixed-variant",
  "background", "on-background", "surface-variant", "tone-info", "tone-info-container", "neutral", "neutral-bg",
  "brand-ink", "brand-ink-raised", "brand-ink-line", "brand-ink-fg", "brand-ink-muted", "brand-paper", "brand-paper-fg",
  "brand-paper-muted", "brand-paper-line", "brand-paper-soft",
];
const NEUTRAL_HEX = ["bg", "surface", "surface-raised", "field", "sidebar", "border", "fg", "fg-muted", "neutral", "neutral-bg"];

describe("neutros sem matiz", () => {
  for (const theme of ["light", "dark"] as const) {
    it(`${theme}: toda trinca neutra tem R = G = B`, () => {
      const offenders = NEUTRAL_TRIPLETS.filter((name) => {
        const value = tokens(theme).get(`--color-${name}`);
        if (!value) return true;
        const [r, g, b] = triplet(value);
        return !(r === g && g === b);
      });
      expect(offenders).toEqual([]);
    });

    it(`${theme}: todo semântico neutro em hexadecimal tem R = G = B`, () => {
      const offenders = NEUTRAL_HEX.filter((name) => {
        const hex = tokens(theme).get(`--${name}`);
        return !hex || !/^#([0-9A-F]{2})\1\1$/i.test(hex);
      });
      expect(offenders).toEqual([]);
    });
  }

  it("claro: fundo e superfícies são #FFFFFF; texto #0A0A0A; linha #E5E5E5", () => {
    expect(hexToken("light", "bg")).toBe("#ffffff");
    expect(hexToken("light", "surface")).toBe("#ffffff");
    expect(hexToken("light", "fg")).toBe("#0a0a0a");
    expect(hexToken("light", "fg-muted")).toBe("#525252");
    expect(hexToken("light", "border")).toBe("#e5e5e5");
    expect(colorToken("light", "surface-container-low")).toBe("#fafafa");
    expect(colorToken("light", "surface-container")).toBe("#f5f5f5");
    expect(colorToken("light", "surface-container-high")).toBe("#eeeeee");
    expect(colorToken("light", "surface-container-highest")).toBe("#e5e5e5");
  });

  it("escuro: fundo #000000, superfície #0A0A0A, elevada #171717, linha #262626, texto #FAFAFA", () => {
    expect(hexToken("dark", "bg")).toBe("#000000");
    expect(hexToken("dark", "surface")).toBe("#0a0a0a");
    expect(hexToken("dark", "surface-raised")).toBe("#171717");
    expect(hexToken("dark", "border")).toBe("#262626");
    expect(hexToken("dark", "fg")).toBe("#fafafa");
    expect(hexToken("dark", "fg-muted")).toBe("#a3a3a3");
    expect(colorToken("dark", "surface-container-low")).toBe("#111111");
    expect(colorToken("dark", "surface-container-highest")).toBe("#262626");
  });

  it("as trincas batem com os hexadecimais (mesmo valor nos dois formatos)", () => {
    for (const theme of ["light", "dark"] as const) {
      const pairs: [string, string][] = [["app", "bg"], ["panel", "surface"], ["raised", "surface-raised"], ["field", "field"], ["sidebar", "sidebar"], ["line", "border"], ["fg", "fg"], ["fg-muted", "fg-muted"]];
      for (const [triplet_, hex] of pairs) expect(colorToken(theme, triplet_), `${theme} ${triplet_}`).toBe(hexToken(theme, hex));
    }
  });
});

describe("contraste dos neutros (AA): texto 4,5:1, borda de controle e ícone 3:1", () => {
  for (const theme of ["light", "dark"] as const) {
    const backgrounds = theme === "light" ? ["app", "panel", "surface-container-low", "surface-container", "surface-container-high"] : ["app", "panel", "raised", "surface-container-low", "surface-container", "surface-container-high"];
    it(`${theme}: texto e texto apagado passam de 4,5:1 sobre fundo, painel e contêineres`, () => {
      for (const bg of backgrounds) {
        expect(contrast(colorToken(theme, "fg"), colorToken(theme, bg)), `fg sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(colorToken(theme, "fg-muted"), colorToken(theme, bg)), `fg-muted sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`${theme}: borda de controle (outline) e ícone apagado passam de 3:1 sobre fundo e painel`, () => {
      for (const bg of ["app", "panel"]) {
        expect(contrast(colorToken(theme, "outline"), colorToken(theme, bg)), `outline sobre ${bg}`).toBeGreaterThanOrEqual(3);
        expect(contrast(colorToken(theme, "fg-muted"), colorToken(theme, bg)), `ícone sobre ${bg}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
});

describe("nenhum valor quente de antes fora dos tokens", () => {
  const OLD = "F3F1EF|243 241 239|1B1213|27 18 19|0B090A|11 9 10|151112|120E0F|20191A|0F0C0D|392C2E|FAF7F7|BFB2B3|DED8D5|222 216 213|5D5557|93 85 87";

  it("git grep pelos neutros antigos (papel e vinho) em código, estilos e marca: zero", () => {
    let out = "";
    try {
      out = execFileSync("git", ["grep", "-nIiE", OLD, "--", ".", ":!node_modules", ":!*.md", ":!supabase/migrations", ":!tests/unit/neutral-palette.test.ts", ":!package-lock.json"], { encoding: "utf8" });
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 1) throw error; // 1 = nenhuma ocorrência
    }
    expect(out.trim()).toBe("");
  });
});
