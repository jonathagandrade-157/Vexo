import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * JON-266 G — as cores das séries dos gráficos precisam ter contraste mínimo de 3:1 (WCAG 1.4.11, elementos gráficos) contra o
 * fundo do tema. Lê os valores direto do CSS do painel, então trocar uma cor sem refazer a conta quebra este teste.
 */
const css = readFileSync("components/master/metrics/metrics-charts.css", "utf8");

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}
function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function colorsIn(block: string): string[] {
  return [...block.matchAll(/--chart-\d:\s*(#[0-9a-fA-F]{6})/g)].map((m) => m[1] as string);
}

const lightStart = css.indexOf('[data-theme="light"]');
const dark = colorsIn(css.slice(0, lightStart));
const light = colorsIn(css.slice(lightStart));

describe("paleta dos gráficos do painel de métricas", () => {
  it("tem 6 cores por tema", () => {
    expect(dark).toHaveLength(6);
    expect(light).toHaveLength(6);
  });
  it("escuro: cada cor tem pelo menos 3:1 contra o fundo escuro", () => {
    for (const color of dark) expect(contrast(color, "#0a0a0a"), color).toBeGreaterThanOrEqual(3);
  });
  it("claro: cada cor tem pelo menos 3:1 contra o fundo branco", () => {
    for (const color of light) expect(contrast(color, "#ffffff"), color).toBeGreaterThanOrEqual(3);
  });
});
