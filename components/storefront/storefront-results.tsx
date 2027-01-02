import Link from "next/link";

import { CategoryFilterDrawer } from "./category-filter-drawer";
import { StorefrontPagination } from "./storefront-pagination";
import { StorefrontListingToolbar } from "@/components/storefront/storefront-listing-toolbar";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import type { StorefrontTemplate } from "@/features/settings/appearance-schema";
import type { PublicCategory, PublicProductSummary } from "@/features/storefront/catalog";
import { listingHref, type ListingPageInfo } from "@/features/storefront/listing-page";
import type { SortOrder } from "@/features/storefront/listing-sort";
import { resultsHeading } from "@/features/storefront/results-view";

/** Mesma grade de cada modelo na página inicial, para o card não mudar de tamanho entre a vitrine e os resultados. */
const RESULTS_GRID: Record<StorefrontTemplate, string> = {
  commerce: "grid grid-cols-2 gap-4 md:gap-6 lg:grid-cols-3 xl:grid-cols-4",
  premium: "grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4",
  minimal: "grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-3",
  editorial: "grid grid-cols-2 gap-6 md:grid-cols-4",
  fashion: "grid grid-cols-2 gap-4 md:grid-cols-4",
  mercado: "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5",
  tecnologia: "grid grid-cols-1 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5",
  beleza: "grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-4",
};

/**
 * Troca de categoria sem voltar ao início: fileira que desliza no celular,
 * com a atual marcada (`aria-current`). "Todos" abre a lista inteira. Só
 * aparece com duas categorias ou mais.
 */
/** Acima disto, no celular, as categorias saem da fileira e vão para a gaveta. */
const MANY_CATEGORIES = 6;

function CategorySwitcher({
  storeSlug,
  categories,
  activeCategorySlug,
  allProducts,
}: {
  storeSlug: string;
  categories: PublicCategory[];
  activeCategorySlug?: string;
  allProducts?: boolean;
}) {
  if (categories.length < 2) return null;
  const chip = "inline-flex min-h-11 items-center whitespace-nowrap rounded-full border px-4 font-label text-label-md transition-colors";
  const current = "border-transparent bg-[var(--store-primary)] text-[var(--store-on-primary)]";
  const other = "border-outline-variant text-on-surface hover:border-on-surface";
  const items = [
    { key: "todos", label: "Todos", href: listingHref(storeSlug, { todos: true }), active: Boolean(allProducts) && !activeCategorySlug },
    ...categories.map((category) => ({
      key: category.id,
      label: category.name,
      href: listingHref(storeSlug, { categoria: category.slug }),
      active: category.slug === activeCategorySlug,
    })),
  ];
  // Com muitas categorias, no celular a fileira vira uma gaveta (CategoryFilterDrawer); do tablet para cima, os chips de sempre.
  const manyCategories = categories.length > MANY_CATEGORIES;
  return (
    <>
      {manyCategories ? <CategoryFilterDrawer className="mb-4 md:hidden" items={items} /> : null}
    <nav aria-label="Categorias" className={`mb-4 ${manyCategories ? "hidden md:block" : ""}`} data-testid="results-categories">
      <ul className="-mx-margin-mobile flex snap-x gap-2 overflow-x-auto scroll-px-margin-mobile px-margin-mobile pb-1 md:mx-0 md:flex-wrap md:scroll-px-0 md:px-0">
        {items.map((item) => (
          <li className="snap-start" key={item.key}>
            <Link aria-current={item.active ? "page" : undefined} className={`${chip} ${item.active ? current : other}`} href={item.href}>
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
    </>
  );
}

/**
 * JON-222 visual 4 — com busca (`?q=`) ou categoria (`?categoria=`) ativa, a
 * página mostra só os resultados, logo abaixo do cabeçalho: sem destaque,
 * banner nem ofertas (que não seguem o filtro). Um título diz o que está sendo
 * visto, com um jeito claro de limpar. Sem resultado: mensagem, limpar e, numa
 * seção separada, "Veja também". Cores pelos tokens do tema (claro ou escuro);
 * cards e grade do próprio modelo. Sem filtro, a página inicial do modelo não muda.
 */
export function StorefrontResults({
  storeSlug,
  template,
  categories,
  products,
  listing,
  suggestions,
  activeCategorySlug,
  searchQuery,
  sortOrder,
  allProducts,
}: {
  storeSlug: string;
  template: StorefrontTemplate;
  categories: PublicCategory[];
  products: PublicProductSummary[];
  /** JON-222 visual 4 (item D): total real e página atual (24 por página). */
  listing: ListingPageInfo;
  suggestions: PublicProductSummary[];
  activeCategorySlug?: string;
  searchQuery?: string;
  sortOrder: SortOrder;
  /** `?todos=1`: a lista inteira, paginada. */
  allProducts?: boolean;
}) {
  const heading = resultsHeading({ storeSlug, categories, activeCategorySlug, searchQuery });
  const grid = RESULTS_GRID[template] ?? RESULTS_GRID.commerce;
  const link =
    "inline-flex min-h-11 items-center font-label text-label-md text-[var(--store-primary-text)] underline underline-offset-4 hover:no-underline";

  return (
    <div className="mx-auto flex max-w-container-max flex-col gap-12 px-margin-mobile pb-20 pt-6 md:px-margin-desktop md:pt-10" data-testid="storefront-results">
      <section aria-labelledby="resultados-titulo" id="produtos">
        <div className="mb-4 flex flex-col gap-1">
          <h1 className="break-words font-headline text-headline-md text-on-surface" id="resultados-titulo">
            {heading.title}
          </h1>
          {heading.subtitle ? <p className="font-body text-body-md text-on-surface-variant">{heading.subtitle}</p> : null}
          <div className="flex flex-wrap gap-x-5">
            {heading.clearLinks.map((clear) => (
              <Link className={link} href={clear.href} key={clear.href}>
                {clear.label}
              </Link>
            ))}
          </div>
        </div>

        <CategorySwitcher activeCategorySlug={activeCategorySlug} allProducts={allProducts} categories={categories} storeSlug={storeSlug} />

        {products.length === 0 ? (
          <p className="rounded-lg border border-outline-variant/40 px-4 py-6 font-body text-body-md text-on-surface-variant" data-testid="storefront-results-empty" role="status">
            {heading.emptyMessage}
          </p>
        ) : (
          <>
            <StorefrontListingToolbar
              allProducts={allProducts}
              categorySlug={activeCategorySlug}
              count={listing.total}
              searchQuery={searchQuery}
              sortOrder={sortOrder}
              storeSlug={storeSlug}
            />
            <div className={grid}>
              {products.map((product) => (
                <StorefrontProductCard key={product.id} product={product} storeSlug={storeSlug} variant={template} />
              ))}
            </div>
            <StorefrontPagination allProducts={allProducts} categorySlug={activeCategorySlug} listing={listing} searchQuery={searchQuery} sortOrder={sortOrder} storeSlug={storeSlug} />
          </>
        )}
      </section>

      {products.length === 0 && suggestions.length > 0 ? (
        <section aria-labelledby="sugestoes-titulo" className="border-t border-outline-variant/40 pt-10" data-testid="storefront-suggestions">
          <h2 className="mb-6 font-headline text-headline-sm text-on-surface" id="sugestoes-titulo">
            Veja também
          </h2>
          <div className={grid}>
            {suggestions.map((product) => (
              <StorefrontProductCard key={product.id} product={product} storeSlug={storeSlug} variant={template} />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
