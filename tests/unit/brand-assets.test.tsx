import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LOGO_GEOMETRY as G } from "@/components/brand/logo-geometry";
import { Logo } from "@/components/brand/logo";

/**
 * JON-268 — a marca não pode voltar a ter filtro, degradê, máscara nem roxo, e os arquivos gerados
 * por `scripts/marca/gerar_marca.py` precisam bater com o que o componente React desenha.
 */
const ROOT = process.cwd();
const BRAND_DIR = join(ROOT, "public", "marca");
const svgFiles = [...readdirSync(BRAND_DIR).filter((f) => f.endsWith(".svg")).map((f) => join(BRAND_DIR, f)), join(ROOT, "app", "icon.svg")];
const ALLOWED_COLORS = new Set(["#1B1213", "#FAF7F7", "#DF2E22", "#FFFFFF"]);

function hue(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return null;
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe("arquivos da marca", () => {
  it("existem os cinco SVGs pedidos mais o ícone da aba", () => {
    const names = svgFiles.map((f) => f.split("/").pop());
    for (const name of ["onlyseller-logo.svg", "onlyseller-logo-fundo-claro.svg", "onlyseller-logo-fundo-escuro.svg", "onlyseller-monograma.svg", "onlyseller-monograma-pequeno.svg", "icon.svg"]) {
      expect(names).toContain(name);
    }
  });

  for (const file of svgFiles) {
    const name = file.replace(ROOT + "/", "");
    describe(name, () => {
      const svg = readFileSync(file, "utf8");

      it("não tem filtro, degradê, máscara, imagem embutida nem script", () => {
        expect(svg).not.toMatch(/<filter|filter\s*[=:]|gradient|<mask|<image|<script|<foreignObject|<use\b/i);
      });

      it("usa só as cores da marca e nenhuma na faixa do roxo", () => {
        const colors = [...svg.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((m) => m[0].toUpperCase());
        expect(colors.length).toBeGreaterThan(0);
        for (const color of colors) {
          expect(ALLOWED_COLORS.has(color), `${color} fora da paleta`).toBe(true);
          const h = hue(color);
          if (h !== null) expect(h < 240 || h > 330, `${color} está na faixa do roxo`).toBe(true);
        }
        expect(svg).not.toMatch(/7c3aed|6d28d9|a78bfa|c4b5fd|d2bbff|rgb\(|hsl\(/i);
      });

      it("tem viewBox, título e nome acessível", () => {
        expect(svg).toMatch(/viewBox="-?[\d.]+ -?[\d.]+ [\d.]+ [\d.]+"/);
        expect(svg).toContain("<title>Only Seller</title>");
        expect(svg).toContain('role="img"');
      });

      it("desenha o S e a etiqueta exatamente como o componente", () => {
        expect(svg).toContain(`d="${G.sPath}"`);
        expect(svg).toContain(`d="${G.tagPath}"`);
      });
    });
  }

  it("o logo completo leva o nome em contornos; o monograma não", () => {
    expect(readFileSync(join(BRAND_DIR, "onlyseller-logo.svg"), "utf8")).toContain(`d="${G.namePath}"`);
    expect(readFileSync(join(BRAND_DIR, "onlyseller-monograma.svg"), "utf8")).not.toContain(G.namePath);
  });

  it("o ícone da aba e o monograma pequeno usam o recorte da versão pequena", () => {
    expect(readFileSync(join(ROOT, "app", "icon.svg"), "utf8")).toContain(`d="${G.ringPathSmall}"`);
    expect(readFileSync(join(BRAND_DIR, "onlyseller-monograma-pequeno.svg"), "utf8")).toContain(`d="${G.ringPathSmall}"`);
    expect(readFileSync(join(BRAND_DIR, "onlyseller-monograma.svg"), "utf8")).toContain(`d="${G.ringPath}"`);
  });

  it("o ícone da aba segue o tema da aba (preto no claro, branco no escuro)", () => {
    const icon = readFileSync(join(ROOT, "app", "icon.svg"), "utf8");
    expect(icon).toContain("prefers-color-scheme:dark");
    expect(icon).toContain("#1B1213");
    expect(icon).toContain("#FAF7F7");
  });
});

describe("ícones rasterizados", () => {
  const png = (path: string) => {
    const bytes = readFileSync(path);
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  };

  it("apple-icon 180, ícones de instalação 192 e 512", () => {
    expect(png(join(ROOT, "app", "apple-icon.png"))).toEqual({ width: 180, height: 180 });
    expect(png(join(BRAND_DIR, "onlyseller-icone-192.png"))).toEqual({ width: 192, height: 192 });
    expect(png(join(BRAND_DIR, "onlyseller-icone-512.png"))).toEqual({ width: 512, height: 512 });
  });

  it("favicon.ico com 16, 32 e 48 px", () => {
    const ico = readFileSync(join(ROOT, "app", "favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const count = ico.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => ico.readUInt8(6 + i * 16) || 256).sort((a, b) => a - b);
    expect(sizes).toEqual([16, 32, 48]);
  });

  it("não sobrou o ícone roxo gerado em código", () => {
    expect(() => readFileSync(join(ROOT, "app", "icon.tsx"))).toThrow();
    expect(() => readFileSync(join(ROOT, "app", "apple-icon.tsx"))).toThrow();
  });
});

describe("componente Logo", () => {
  it("auto: logo completo e monograma, ambos decorativos, com um só nome acessível", () => {
    const html = renderToStaticMarkup(<Logo />);
    expect(html.match(/<svg/g)).toHaveLength(2);
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(2);
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Only Seller"');
    expect(html).toContain("min-[400px]:hidden");
  });

  it("mark: só o monograma, sem o nome", () => {
    const html = renderToStaticMarkup(<Logo variant="mark" />);
    expect(html.match(/<svg/g)).toHaveLength(1);
    expect(html).not.toContain(G.namePath);
  });

  it("segue o tema pela cor do texto e nunca usa filtro, degradê nem roxo", () => {
    const html = renderToStaticMarkup(<Logo variant="full" />);
    expect(html).toContain("var(--logo-ink, currentColor)");
    expect(html).toContain("var(--logo-accent, var(--accent, #DF2E22))");
    expect(html).not.toMatch(/filter|gradient|mask|invert|7c3aed/i);
  });

  it("até 24 px usa o recorte da versão pequena; acima, o normal", () => {
    expect(renderToStaticMarkup(<Logo height={22} variant="mark" />)).toContain(G.ringPathSmall);
    expect(renderToStaticMarkup(<Logo height={28} variant="mark" />)).toContain(G.ringPath);
    expect(renderToStaticMarkup(<Logo height={28} variant="mark" />)).not.toContain(G.ringPathSmall);
  });
});
