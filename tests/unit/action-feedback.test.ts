/**
 * JON-222 etapa 9 — feedback das ações.
 *
 * Contraste: o texto sobre a cor principal da loja (cor livre do lojista)
 * é branco ou quase preto, o que der mais contraste, e nunca fica abaixo
 * de 4,5:1 nas cores de teste. A falha de conexão nas Actions do carrinho
 * é coberta no navegador (tests/e2e/action-feedback.spec.ts), junto com o
 * envio sem JavaScript.
 */
import { describe, expect, it } from "vitest";

import { buildStoreThemeStyle, contrastRatio, DEFAULT_STORE_PRIMARY_COLOR, readableTextOn } from "@/lib/color/store-theme";

describe("readableTextOn", () => {
  it.each([
    [DEFAULT_STORE_PRIMARY_COLOR, "#FFFFFF"],
    ["#000000", "#FFFFFF"],
    ["#1E3A8A", "#FFFFFF"],
    ["#FDE047", "#111827"],
    ["#86EFAC", "#111827"],
    ["#FFFFFF", "#111827"],
  ])("%s → %s", (bg, text) => {
    expect(readableTextOn(bg)).toBe(text);
  });

  it("a escolha passa de 4,5:1 nas cores de teste (claras, escuras e médias)", () => {
    for (const bg of ["#7C3AED", "#FDE047", "#86EFAC", "#0EA5E9", "#F97316", "#DC2626", "#111827", "#F5F5F4"]) {
      expect(contrastRatio(bg, readableTextOn(bg))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("cor fora do formato cai no branco, sem quebrar", () => {
    expect(readableTextOn("roxo")).toBe("#FFFFFF");
  });

  it("o tema da loja expõe --store-on-primary", () => {
    expect(buildStoreThemeStyle("#FDE047", null)).toMatchObject({ "--store-primary": "#FDE047", "--store-on-primary": "#111827" });
    expect(buildStoreThemeStyle(null, null)).toMatchObject({ "--store-on-primary": "#FFFFFF" });
    // Cor de apoio só quando a loja escolhe uma: sem ela, o destaque dos modelos que não a usavam fica igual.
    expect(buildStoreThemeStyle(null, null)).toMatchObject({ "--store-secondary-accent": "transparent" });
    expect(buildStoreThemeStyle(null, "#1E8A4C")).toMatchObject({ "--store-secondary-accent": "#1E8A4C", "--store-secondary": "#1E8A4C" });
  });
});
