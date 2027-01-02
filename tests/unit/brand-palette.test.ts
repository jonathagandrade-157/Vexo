import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { BRAND_COLORS } from "@/lib/brand/colors";

const ROOT = process.cwd();
const css = readFileSync(join(ROOT, "app/globals.css"), "utf8");

type Rgb = [number, number, number];

/** Lê um bloco de tema e resolve `var(--color-x)` dentro dele. */
function theme(selector: string): (name: string) => Rgb {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(start, css.indexOf("}", start));
  const raw = new Map<string, string>();
  for (const [, name, value] of body.matchAll(/--color-([a-z-]+):\s*([^;]+);/g)) raw.set(name!, value!.trim());
  const resolve = (name: string, depth = 0): Rgb => {
    const value = raw.get(name);
    if (!value) throw new Error(`token ${name} ausente em ${selector}`);
    const alias = /^var\(--color-([a-z-]+)\)$/.exec(value);
    if (alias) {
      if (depth > 4) throw new Error(`alias circular em ${name}`);
      return resolve(alias[1]!, depth + 1);
    }
    const parts = value.split(/\s+/).map(Number);
    if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) throw new Error(`${name}: ${value}`);
    return parts as Rgb;
  };
  return resolve;
}

function hex(value: string): Rgb {
  const clean = value.replace("#", "");
  return [0, 2, 4].map((index) => Number.parseInt(clean.slice(index, index + 2), 16)) as Rgb;
}

function luminance([r, g, b]: Rgb) {
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: Rgb, b: Rgb) {
  const light = Math.max(luminance(a), luminance(b));
  const dark = Math.min(luminance(a), luminance(b));
  return (light + 0.05) / (dark + 0.05);
}

const THEMES = { claro: theme('[data-theme="light"]'), escuro: theme(':root,\n[data-theme="dark"]') };

describe("paleta do painel (sem roxo, tinta e um acento)", () => {
  for (const [label, color] of Object.entries(THEMES)) {
    describe(label, () => {
      it("texto e apoio >= 4,5:1 no fundo e na superfície", () => {
        for (const background of ["background", "surface", "surface-container-lowest", "surface-container"]) {
          expect(contrast(color("on-surface"), color(background)), background).toBeGreaterThanOrEqual(4.5);
          expect(contrast(color("on-surface-variant"), color(background)), background).toBeGreaterThanOrEqual(4.5);
        }
      });

      it("borda de campo >= 3:1 na superfície; linha decorativa é só decorativa", () => {
        expect(contrast(color("outline"), color("surface-container-lowest"))).toBeGreaterThanOrEqual(3);
        expect(contrast(color("outline"), color("background"))).toBeGreaterThanOrEqual(3);
      });

      it("botão principal em tinta, com texto >= 4,5:1; o mesmo par em primary-container", () => {
        expect(contrast(color("on-action"), color("action"))).toBeGreaterThanOrEqual(4.5);
        expect(color("primary-container")).toEqual(color("action"));
        expect(color("on-primary-container")).toEqual(color("on-action"));
      });

      it("acento (link, foco, seleção) >= 4,5:1 no fundo, na superfície e no acento suave; primary é o acento", () => {
        for (const background of ["background", "surface-container-lowest", "accent-soft"]) {
          expect(contrast(color("accent"), color(background)), background).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrast(color("on-accent"), color("accent"))).toBeGreaterThanOrEqual(4.5);
        expect(color("primary")).toEqual(color("accent"));
        expect(color("secondary")).toEqual(color("accent"));
      });

      it("selos de sentido >= 4,5:1 e diferentes do acento; informação é neutra", () => {
        for (const tone of ["success", "warning", "danger", "info", "brand", "violet"]) {
          expect(contrast(color(`tone-${tone}`), color(`tone-${tone}-container`)), tone).toBeGreaterThanOrEqual(4.5);
        }
        for (const tone of ["success", "warning", "danger", "info"]) {
          expect(color(`tone-${tone}`), tone).not.toEqual(color("accent"));
        }
        const [r, g, b] = color("tone-info");
        expect(Math.max(r, g, b) - Math.min(r, g, b), "informação em cinza").toBeLessThanOrEqual(12);
      });

      it("erro legível como texto e como botão", () => {
        expect(contrast(color("error"), color("surface-container-lowest"))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(color("on-error"), color("error"))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(color("on-error-container"), color("error-container"))).toBeGreaterThanOrEqual(4.5);
      });
    });
  }

  it("lib/brand/colors.ts bate com os tokens", () => {
    expect(hex(BRAND_COLORS.ink)).toEqual(THEMES.claro("action"));
    expect(hex(BRAND_COLORS.onInk)).toEqual(THEMES.claro("on-action"));
    expect(hex(BRAND_COLORS.accent)).toEqual(THEMES.claro("accent"));
    expect(hex(BRAND_COLORS.accentOnNight)).toEqual(THEMES.escuro("accent"));
    expect(hex(BRAND_COLORS.night)).toEqual(THEMES.escuro("background"));
    expect(hex(BRAND_COLORS.paper)).toEqual(THEMES.escuro("on-surface"));
  });
});

/**
 * O roxo antigo não volta em app, components e lib. Única exceção: a cor
 * padrão das lojas sem cor escolhida (lib/color/store-theme.ts) — é dado de
 * loja, não da marca VEXO, e mudar mexeria em lojas existentes.
 */
const OLD_PURPLE = [
  /#(7c3aed|6d28d9|8b5cf6|a78bfa|c4b5fd|ddd6fe|ede9fe|5b21b6|6d3be8|7e22ce|9333ea|a855f7|d2bbff|4c1d95|732ee4|3f008e)\b/i,
  /\b(124|109|139)\s*,?\s*(58|59|92)\s*,?\s*(237|232|246)\b/,
  /\b(bg|text|border|from|to|via|ring|fill|stroke|shadow|outline)-(violet|purple|fuchsia)-\d+/,
];
const ALLOWED = new Set(["lib/color/store-theme.ts"]);

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((entry) => {
    const path = `${dir}/${entry}`;
    if (statSync(join(ROOT, path)).isDirectory()) return files(path);
    return /\.(tsx?|css)$/.test(entry) ? [path] : [];
  });
}

describe("sem roxo antigo", () => {
  it("app, components e lib", () => {
    const hits: string[] = [];
    for (const path of ["app", "components", "lib"].flatMap(files)) {
      if (ALLOWED.has(path)) continue;
      const text = readFileSync(join(ROOT, path), "utf8");
      for (const pattern of OLD_PURPLE) {
        const match = pattern.exec(text);
        if (match) hits.push(`${path}: ${match[0]}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
