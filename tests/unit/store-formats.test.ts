import { describe, expect, it } from "vitest";

import { STOREFRONT_TEMPLATES } from "@/features/settings/appearance-schema";
import { STORE_FORMAT_SEGMENTS, STORE_FORMATS, storeFormatsBySegment } from "@/features/settings/store-formats";
import { STOREFRONT_THEME_BY_TEMPLATE } from "@/features/storefront/store-identity";
import { contrastRatio, MIN_TEXT_CONTRAST, readableTextOn, THEME_BACKGROUNDS } from "@/lib/color/store-theme";

const HEX = /^#[0-9A-F]{6}$/;

describe("formatos prontos de Aparência", () => {
  it("50 formatos com nomes e ids únicos", () => {
    expect(STORE_FORMATS).toHaveLength(50);
    expect(new Set(STORE_FORMATS.map((f) => f.name)).size).toBe(50);
    expect(new Set(STORE_FORMATS.map((f) => f.name.toLocaleLowerCase("pt-BR"))).size).toBe(50);
    expect(new Set(STORE_FORMATS.map((f) => f.id)).size).toBe(50);
  });

  it("cores em hexadecimal válido e modelo entre os 5 existentes", () => {
    for (const format of STORE_FORMATS) {
      expect(format.primaryColor, format.name).toMatch(HEX);
      expect(format.secondaryColor, format.name).toMatch(HEX);
      expect(STOREFRONT_TEMPLATES, format.name).toContain(format.template);
    }
  });

  it("10 segmentos, 5 formatos cada, um por modelo (são combinações dos 5 modelos)", () => {
    expect(STORE_FORMAT_SEGMENTS).toHaveLength(10);
    for (const segment of STORE_FORMAT_SEGMENTS) {
      const list = storeFormatsBySegment(segment);
      expect(list, segment).toHaveLength(5);
      // Um modelo diferente em cada formato do segmento (os modelos novos da visual 4 entram no catálogo no item C).
      expect(new Set(list.map((f) => f.template)).size, segment).toBe(5);
    }
    expect(storeFormatsBySegment(null)).toHaveLength(50);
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
