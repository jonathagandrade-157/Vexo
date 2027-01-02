import type { PublicCategory, PublicProductSummary } from "@/features/storefront/catalog";

/**
 * JON-266 C — exemplos só para a PRÉVIA do seletor de modelo, quando a loja ainda não tem produto cadastrado: o lojista vê
 * como cada modelo organiza uma vitrine com fotos e preços. Nunca entram na loja publicada, em pedido nem em relatório
 * (não existem no banco; os ids têm prefixo próprio e os nomes dizem "exemplo"). Sem foto: a prévia mostra o quadro "Sem foto".
 */
export const SAMPLE_CATEGORIES: PublicCategory[] = [
  { id: "exemplo-categoria-1", name: "Exemplo: novidades", slug: "exemplo-novidades" },
  { id: "exemplo-categoria-2", name: "Exemplo: mais vendidos", slug: "exemplo-mais-vendidos" },
];

const [FIRST, SECOND] = SAMPLE_CATEGORIES as [PublicCategory, PublicCategory];

function sample(index: number, name: string, price: number, category: PublicCategory, promotionalPrice: number | null = null): PublicProductSummary {
  return {
    id: `exemplo-produto-${index}`,
    name,
    slug: `exemplo-${index}`,
    price,
    promotional_price: promotionalPrice,
    main_image: null,
    category,
    inStock: true,
    hasVariants: false,
  };
}

export const SAMPLE_PRODUCTS: PublicProductSummary[] = [
  sample(1, "Produto de exemplo 1", 129.9, FIRST),
  sample(2, "Produto de exemplo 2", 89.9, FIRST, 69.9),
  sample(3, "Produto de exemplo 3", 249, SECOND),
  sample(4, "Produto de exemplo 4", 59.9, SECOND),
  sample(5, "Produto de exemplo 5", 179.5, FIRST),
  sample(6, "Produto de exemplo 6", 99, SECOND),
];

export function isSampleProductId(id: string): boolean {
  return id.startsWith("exemplo-produto-");
}
