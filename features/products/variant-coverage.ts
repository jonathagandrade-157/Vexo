/**
 * JON-222 rev4 — produto com opções e nenhuma variante ativa.
 *
 * Na vitrine ele aparece como "Esgotado" e ninguém consegue comprar
 * (`cardAvailability` em features/storefront/card-availability.ts e
 * `add_to_cart`, que exige escolher a variante). O lojista não via isso no
 * painel. Dois casos, com ações diferentes:
 * - `no_variants`: tem opções, mas nenhuma variante foi gerada → gerar;
 * - `all_inactive`: tem variantes, todas inativas → ativar ao menos uma.
 * Produto sem opções (simples) ou com alguma variante ativa: `null`.
 */
export type VariantGap = "no_variants" | "all_inactive";

/** Âncora da seção de variações na tela de edição. */
export const VARIANTS_SECTION_ID = "variacoes";

export function variantGap(optionCount: number, variants: ReadonlyArray<{ isActive: boolean }>): VariantGap | null {
  if (optionCount === 0) return null;
  if (variants.length === 0) return "no_variants";
  return variants.some((v) => v.isActive) ? null : "all_inactive";
}

export function variantsHref(productId: string): string {
  return `/painel/produtos/${productId}/editar#${VARIANTS_SECTION_ID}`;
}

export interface VariantGapCopy {
  /** Rótulo curto (card do catálogo). */
  label: string;
  /** Explicação com a consequência na loja. */
  detail: string;
  /** Texto do link para resolver. */
  action: string;
}

export function variantGapCopy(gap: VariantGap, variantCount = 0): VariantGapCopy {
  if (gap === "no_variants") {
    return {
      label: "Sem variantes",
      detail: "O produto tem opções, mas nenhuma variante foi criada. Na loja ele aparece como Esgotado e ninguém consegue comprar.",
      action: "Criar variantes",
    };
  }
  return {
    label: "Variantes inativas",
    detail: `${variantCount === 1 ? "A única variante está inativa" : `Todas as ${variantCount} variantes estão inativas`}. Na loja o produto aparece como Esgotado e ninguém consegue comprar.`,
    action: "Ativar variantes",
  };
}
