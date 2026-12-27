import type { StorefrontTemplate } from "@/features/settings/appearance-schema";

/**
 * JON-222 ordem visual 3 (item 5) — a página do produto é uma só para os 5
 * modelos; cada modelo só escolhe a disposição (classes literais, para o
 * Tailwind gerá-las) e o jeito da galeria no computador. No celular, com 2+
 * fotos, todos usam o carrossel com contador.
 *
 * - commerce: foto e miniaturas embaixo;
 * - premium: foto grande e texto centralizado;
 * - minimal: carrossel com contador também no computador;
 * - editorial: foto larga (paisagem) e descrição em destaque na largura toda, abaixo;
 * - fashion: duas fotos lado a lado (uma foto só ocupa a largura).
 */
export type ProductGalleryLayout = "thumbs" | "carousel" | "wide" | "pair";

export interface ProductPageLayout {
  gallery: ProductGalleryLayout;
  /** Grade foto + coluna de compra. */
  grid: string;
  /** Célula da galeria. */
  galleryCell: string;
  /** Coluna de compra. */
  column: string;
  centered: boolean;
  /** Quando definido, a descrição vira uma célula própria da grade (editorial: em destaque, na largura toda, abaixo da foto e da compra). */
  descriptionCell?: string;
  /** Bloco da descrição. */
  description: string;
  descriptionText: string;
}

const DESCRIPTION = "group rounded-xl border border-outline-variant/40";
const DESCRIPTION_TEXT = "whitespace-pre-line px-4 pb-4 font-body text-body-lg text-on-surface-variant";
const COLUMN = "flex min-w-0 flex-col gap-4 md:sticky md:top-24 md:self-start";

export const PRODUCT_PAGE_LAYOUTS: Record<StorefrontTemplate, ProductPageLayout> = {
  commerce: {
    gallery: "thumbs",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-10",
    galleryCell: "min-w-0",
    column: COLUMN,
    centered: false,
    description: DESCRIPTION,
    descriptionText: DESCRIPTION_TEXT,
  },
  premium: {
    gallery: "thumbs",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-12",
    galleryCell: "min-w-0",
    // Texto centralizado; os blocos recolhíveis seguem na largura toda e com texto à esquerda.
    column: `${COLUMN} text-center [&_[data-testid=product-purchase-info]]:text-left`,
    centered: true,
    description: `${DESCRIPTION} w-full text-left`,
    descriptionText: DESCRIPTION_TEXT,
  },
  minimal: {
    gallery: "carousel",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-10",
    galleryCell: "min-w-0",
    column: COLUMN,
    centered: false,
    description: DESCRIPTION,
    descriptionText: DESCRIPTION_TEXT,
  },
  editorial: {
    gallery: "wide",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-10",
    galleryCell: "min-w-0",
    column: COLUMN,
    centered: false,
    descriptionCell: "min-w-0 md:col-span-2",
    description: "group rounded-xl border-l-4 border-[var(--store-primary)] bg-surface-container-low",
    descriptionText: "whitespace-pre-line px-5 pb-5 font-display text-xl leading-relaxed text-on-surface",
  },
  fashion: {
    gallery: "pair",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-10",
    galleryCell: "min-w-0",
    column: COLUMN,
    centered: false,
    description: DESCRIPTION,
    descriptionText: DESCRIPTION_TEXT,
  },
  // JON-222 visual 4 — mercado: foto menor e compra logo ao lado; a decisão é rápida.
  mercado: {
    gallery: "thumbs",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-10",
    galleryCell: "min-w-0 md:max-w-md",
    column: COLUMN,
    centered: false,
    description: DESCRIPTION,
    descriptionText: DESCRIPTION_TEXT,
  },
  // Tecnologia: descrição (onde ficam as informações técnicas do lojista) aberta na largura toda.
  tecnologia: {
    gallery: "thumbs",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-2 md:gap-10",
    galleryCell: "min-w-0",
    column: COLUMN,
    centered: false,
    descriptionCell: "min-w-0 md:col-span-2",
    description: "group rounded-xl border border-outline-variant/60 bg-surface-container-low",
    descriptionText: DESCRIPTION_TEXT,
  },
  // Beleza: fotos deslizando, como na coleção da página inicial.
  beleza: {
    gallery: "carousel",
    grid: "grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:gap-12",
    galleryCell: "min-w-0",
    column: COLUMN,
    centered: false,
    description: DESCRIPTION,
    descriptionText: DESCRIPTION_TEXT,
  },
};

export function productPageLayout(template: string | null | undefined): ProductPageLayout {
  return PRODUCT_PAGE_LAYOUTS[(template ?? "commerce") as StorefrontTemplate] ?? PRODUCT_PAGE_LAYOUTS.commerce;
}
