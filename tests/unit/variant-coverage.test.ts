import { describe, expect, it } from "vitest";

import { variantGap, variantGapCopy, variantsHref } from "@/features/products/variant-coverage";

/**
 * JON-222 rev4 — produto com opções e nenhuma variante ativa. A regra é a
 * mesma no card do catálogo e na tela de edição; o caso no navegador está em
 * tests/e2e/merchant-catalog-variant-gap.spec.ts.
 */
describe("variantGap", () => {
  it("produto simples (sem opções) nunca tem aviso", () => {
    expect(variantGap(0, [])).toBeNull();
    expect(variantGap(0, [{ isActive: false }])).toBeNull();
  });

  it("opções sem nenhuma variante: sem variantes", () => {
    expect(variantGap(1, [])).toBe("no_variants");
  });

  it("variantes todas inativas: variantes inativas", () => {
    expect(variantGap(2, [{ isActive: false }])).toBe("all_inactive");
    expect(variantGap(2, [{ isActive: false }, { isActive: false }])).toBe("all_inactive");
  });

  it("ao menos uma variante ativa: sem aviso", () => {
    expect(variantGap(1, [{ isActive: false }, { isActive: true }])).toBeNull();
  });
});

describe("textos e link", () => {
  it("diferencia os dois casos e diz a consequência na loja", () => {
    const none = variantGapCopy("no_variants");
    expect(none).toMatchObject({ label: "Sem variantes", action: "Criar variantes" });
    expect(none.detail).toMatch(/nenhuma variante foi criada.*Esgotado/);

    const one = variantGapCopy("all_inactive", 1);
    expect(one).toMatchObject({ label: "Variantes inativas", action: "Ativar variantes" });
    expect(one.detail).toMatch(/^A única variante está inativa\..*Esgotado/);
    expect(variantGapCopy("all_inactive", 3).detail).toMatch(/^Todas as 3 variantes estão inativas\./);
  });

  it("link abre a seção de variações da edição", () => {
    expect(variantsHref("abc")).toBe("/painel/produtos/abc/editar#variacoes");
  });
});
