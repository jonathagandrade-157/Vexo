import { describe, expect, it } from "vitest";

import { STOREFRONT_TEMPLATES } from "@/features/settings/appearance-schema";
import { STORE_FORMAT_SEGMENTS, STORE_FORMATS, storeFormatsBySegment } from "@/features/settings/store-formats";
import { STOREFRONT_THEME_BY_TEMPLATE } from "@/features/storefront/store-identity";
import { contrastRatio, MIN_TEXT_CONTRAST, readableTextOn, THEME_BACKGROUNDS } from "@/lib/color/store-theme";

const HEX = /^#[0-9A-F]{6}$/;

describe("formatos prontos de Aparência", () => {
  it("64 formatos com nomes e ids únicos, sem combinação repetida de modelo e cores", () => {
    expect(STORE_FORMATS).toHaveLength(64);
    expect(new Set(STORE_FORMATS.map((f) => f.name)).size).toBe(64);
    expect(new Set(STORE_FORMATS.map((f) => f.name.toLocaleLowerCase("pt-BR"))).size).toBe(64);
    expect(new Set(STORE_FORMATS.map((f) => f.id)).size).toBe(64);
    expect(new Set(STORE_FORMATS.map((f) => `${f.template}|${f.primaryColor}|${f.secondaryColor}`)).size).toBe(64);
    expect(new Set(STORE_FORMATS.map((f) => `${f.primaryColor}|${f.secondaryColor}`)).size).toBe(64);
  });

  it("os 8 modelos aparecem no catálogo; os 3 novos em pelo menos 4 segmentos", () => {
    for (const template of STOREFRONT_TEMPLATES) {
      const segments = new Set(STORE_FORMATS.filter((f) => f.template === template).map((f) => f.segment));
      expect(segments.size, template).toBeGreaterThanOrEqual(["mercado", "tecnologia", "beleza"].includes(template) ? 4 : 10);
    }
  });

  it("cores em hexadecimal válido e modelo entre os existentes", () => {
    for (const format of STORE_FORMATS) {
      expect(format.primaryColor, format.name).toMatch(HEX);
      expect(format.secondaryColor, format.name).toMatch(HEX);
      expect(STOREFRONT_TEMPLATES, format.name).toContain(format.template);
    }
  });

  it("10 segmentos, de 6 a 7 formatos cada, nenhum modelo repetido no mesmo segmento", () => {
    expect(STORE_FORMAT_SEGMENTS).toHaveLength(10);
    for (const segment of STORE_FORMAT_SEGMENTS) {
      const list = storeFormatsBySegment(segment);
      expect(list.length, segment).toBeGreaterThanOrEqual(6);
      expect(list.length, segment).toBeLessThanOrEqual(7);
      expect(new Set(list.map((f) => f.template)).size, segment).toBe(list.length);
    }
    expect(storeFormatsBySegment(null)).toHaveLength(64);
  });

  it("contraste AA da primária contra o texto do botão e contra os fundos do modelo", () => {
    for (const format of STORE_FORMATS) {
      const onPrimary = readableTextOn(format.primaryColor);
      expect(contrastRatio(format.primaryColor, onPrimary), `${format.name}: texto do botão`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      for (const background of THEME_BACKGROUNDS[STOREFRONT_THEME_BY_TEMPLATE[format.template]]) {
        expect(contrastRatio(format.primaryColor, background), `${format.name} (${format.template}) sobre ${background}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
      }
    }
  });
});
