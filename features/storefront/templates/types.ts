import type { PublicBanner } from "@/features/storefront/banners";
import type { PublicCategory, PublicProductSummary, StorefrontCollection } from "@/features/storefront/catalog";
import type { ListingPageInfo } from "@/features/storefront/listing-page";
import type { SortOrder } from "@/features/storefront/listing-sort";
import type { PublicTenant } from "@/features/storefront/resolve-tenant";

/**
 * Sprint 1 — Fase B2 §3. Interface única que os 5 templates recebem —
 * todos os dados (loja, categorias, produtos, promoções) são resolvidos
 * UMA vez em `app/loja/[slug]/page.tsx`, nunca dentro de cada template.
 * Um template só decide COMO apresentar isto, nunca de onde vem.
 */
export interface StorefrontHomeProps {
  tenant: PublicTenant;
  categories: PublicCategory[];
  /**
   * Catálogo da loja, sem filtro. JON-222 visual 4: com `?categoria=` ou `?q=`
   * a página não usa a página inicial do modelo, e sim `StorefrontResults`
   * (resultados logo abaixo do cabeçalho, sem destaque, banner nem ofertas).
   */
  products: PublicProductSummary[];
  /**
   * JON-222 visual 4 (item D) — `products` é uma página de 24, já ordenada no
   * banco; aqui vêm o total real e a página. Ausente (prévia do painel) = uma
   * página só com o que veio.
   */
  listing?: ListingPageInfo;
  /** Beleza: coleções montadas no banco (até 8 por categoria, total real). Sem elas (prévia do painel), agrupa os produtos recebidos. */
  collections?: StorefrontCollection[];
  /** Sempre a lista completa de produtos em promoção da loja — nunca afetada pelo filtro de categoria/busca acima (ver `features/storefront/promotions.ts`). */
  promotions: PublicProductSummary[];
  /** Sprint 1 — Fase C2. Só banners ativos, já ordenados (ver `features/storefront/banners.ts`) — sempre a lista completa, nunca filtrada. */
  banners: PublicBanner[];
  activeCategorySlug?: string;
  searchQuery?: string;
  /** JON-222 visual 3 — ordem já aplicada em `products` (`?ordem=`, no banco desde a visual 4); o modelo só mostra o seletor. */
  sortOrder?: SortOrder;
}
