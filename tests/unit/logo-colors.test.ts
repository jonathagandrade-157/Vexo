import { describe, expect, it } from "vitest";

import { deriveAccentPalette, contrast, MIN_UI_RATIO } from "@/features/theme/accent";
import { suggestLogoColors } from "@/lib/color/logo-colors";

/** Monta pixels RGBA sintéticos: `fill` = lista de [r,g,b,a,quantidade]. */
function pixels(...fill: [number, number, number, number, number][]): Uint8ClampedArray {
  const total = fill.reduce((sum, f) => sum + f[4], 0);
  const out = new Uint8ClampedArray(total * 4);
  let at = 0;
  for (const [r, g, b, a, n] of fill) for (let i = 0; i < n; i += 1) out.set([r, g, b, a], (at++) * 4);
  return out;
}
const TRANSPARENT: [number, number, number, number, number] = [0, 0, 0, 0, 2000];
const WHITE: [number, number, number, number, number] = [255, 255, 255, 255, 2000];

describe("cores sugeridas pelo logo (pixels sintéticos)", () => {
  it("logo azul sobre fundo transparente sugere o azul", () => {
    const result = suggestLogoColors(pixels(TRANSPARENT, [37, 99, 235, 255, 500]));
    expect(result.status).toBe("ok");
    expect(result.colors).toEqual(["#2563EB"]);
  });

  it("três cores marcantes vêm em ordem de presença, e cores parecidas viram uma só", () => {
    const result = suggestLogoColors(
      pixels(WHITE, [220, 38, 38, 255, 900], [22, 163, 74, 255, 500], [37, 99, 235, 255, 300], [225, 42, 40, 255, 100], [250, 204, 21, 255, 200]),
    );
    expect(result.status).toBe("ok");
    expect(result.colors).toHaveLength(3);
    expect(result.colors[0]).toMatch(/^#D[C-F]2[4-9A]2[6-9A]$/i);
    expect(result.colors[1]).toBe("#16A34A");
    expect(result.colors[2]).toBe("#2563EB");
  });

  it("ignora branco, preto, cinzas e pixels transparentes, mesmo quando são a maioria", () => {
    const result = suggestLogoColors(pixels(WHITE, TRANSPARENT, [0, 0, 0, 255, 3000], [128, 128, 128, 255, 1500], [245, 158, 11, 255, 120]));
    expect(result.colors).toEqual(["#F59E0B"]);
  });

  it("logo preto e branco não tem cor marcante: nenhuma sugestão, motivo explícito", () => {
    for (const data of [pixels(WHITE, [0, 0, 0, 255, 800]), pixels([90, 90, 90, 255, 500], [200, 200, 200, 255, 500]), pixels(TRANSPARENT), new Uint8ClampedArray(0)]) {
      expect(suggestLogoColors(data)).toEqual({ colors: [], status: "no-strong-color" });
    }
  });

  it("um detalhe minúsculo (menos de 4% da cor) não vira sugestão", () => {
    const result = suggestLogoColors(pixels([37, 99, 235, 255, 1000], [220, 38, 38, 255, 10]));
    expect(result.colors).toEqual(["#2563EB"]);
  });

  it("transparência parcial abaixo de 50% não conta; acima conta", () => {
    expect(suggestLogoColors(pixels([220, 38, 38, 100, 500])).status).toBe("no-strong-color");
    expect(suggestLogoColors(pixels([220, 38, 38, 200, 500])).colors).toEqual(["#DC2626"]);
  });

  it("é determinístico e respeita o máximo pedido", () => {
    const data = pixels([220, 38, 38, 255, 400], [22, 163, 74, 255, 400], [37, 99, 235, 255, 400], [250, 204, 21, 255, 400]);
    expect(suggestLogoColors(data)).toEqual(suggestLogoColors(data));
    expect(suggestLogoColors(data, 2).colors).toHaveLength(2);
    expect(suggestLogoColors(data).colors).toHaveLength(3);
  });

  it("toda sugestão vira, no painel, uma cor de destaque que passa AA (o tom é ajustado, a cor da loja não)", () => {
    for (const color of ["#FACC15", "#F59E0B", "#84CC16", "#0EA5E9", "#2563EB", "#DC2626", "#7C3AED", "#EC4899"]) {
      const palette = deriveAccentPalette(color);
      expect(contrast(palette.light.accent, "#FFFFFF")).toBeGreaterThanOrEqual(MIN_UI_RATIO);
      expect(contrast(palette.dark.accent, "#000000")).toBeGreaterThanOrEqual(MIN_UI_RATIO);
    }
  });
});
