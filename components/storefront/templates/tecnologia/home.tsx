import Link from "next/link";

import { StorefrontHeroCarousel } from "@/components/storefront/storefront-hero-carousel";
import { StorefrontListingToolbar } from "@/components/storefront/storefront-listing-toolbar";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { StorefrontPagination } from "@/components/storefront/storefront-pagination";
import { singlePage } from "@/features/storefront/listing-page";
import { productCountLabel } from "@/features/storefront/listing-sort";
import type { StorefrontHomeProps } from "@/features/storefront/templates/types";

const GRID = "grid grid-cols-1 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5";
const CARD_CELL = "rounded-xl border border-neutral-200 bg-white p-3 md:p-4";
const TAB =
  "flex min-h-11 shrink-0 items-center rounded-md border border-neutral-300 bg-white px-4 font-label text-label-md text-neutral-800 transition-colors hover:border-[var(--store-primary)] hover:text-[var(--store-primary-text)]";

/**
 * JON-222 visual 4 — VEXO Tecnologia: feito para comparar. Faixa curta com o
 * nome e o total real de produtos da loja,
 * categorias em abas e a lista com ordenação logo no topo. No celular o card
 * é horizontal (foto ao lado do preço e da disponibilidade); no computador,
 * grade densa. Nada de especificação, nota ou selo inventado: só nome,
 * categoria, preço, desconto calculado do preço real e estoque.
 */
export function TecnologiaHome({ tenant, categories, products, listing, promotions, banners, sortOrder }: StorefrontHomeProps) {
  const pages = listing ?? singlePage(products.length);

  return (
    <div className="bg-neutral-50 text-neutral-900">
      <section className="border-b border-neutral-200 bg-white" data-testid="storefront-hero">
        <div className="mx-auto flex max-w-container-max flex-col gap-2 px-margin-mobile py-5 md:flex-row md:items-end md:justify-between md:px-margin-desktop">
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-900 md:text-3xl">{tenant.name}</h1>
            {tenant.description ? <p className="mt-1 line-clamp-2 max-w-2xl font-body text-body-sm text-neutral-700">{tenant.description}</p> : null}
          </div>
          {pages.total > 0 ? (
            <p className="shrink-0 font-label text-label-md text-neutral-700" data-testid="tecnologia-totais">
              {productCountLabel(pages.total)} no catálogo
            </p>
          ) : null}
        </div>
        {/* Cor de apoio: filete discreto sob a faixa. */}
        <div aria-hidden className="h-1 bg-[var(--store-secondary)]" />
      </section>

      <div className="mx-auto flex max-w-container-max flex-col gap-10 px-margin-mobile pb-16 pt-5 md:px-margin-desktop md:pt-8">
        {banners.length > 0 ? (
          <div className="relative h-36 overflow-hidden rounded-xl md:h-56">
            <StorefrontHeroCarousel banners={banners} />
          </div>
        ) : null}

        {categories.length > 0 ? (
          <nav aria-label="Categorias" id="categorias">
            <ul className="-mx-margin-mobile flex gap-2 overflow-x-auto px-margin-mobile pb-1 md:mx-0 md:flex-wrap md:px-0">
              {categories.map((category) => (
                <li className="shrink-0" key={category.id}>
                  <Link className={TAB} href={`?categoria=${category.slug}`}>
                    {category.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}

        {promotions.length > 0 ? (
          <section aria-labelledby="tecnologia-ofertas" id="promocoes">
            <h2 className="mb-3 font-headline text-headline-sm text-neutral-900" id="tecnologia-ofertas">
              Ofertas
            </h2>
            <ul className={GRID}>
              {promotions.slice(0, 5).map((product) => (
                <li className={CARD_CELL} key={product.id}>
                  <StorefrontProductCard product={product} storeSlug={tenant.slug} variant="tecnologia" />
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <p className="font-body text-body-sm text-neutral-600" id="promocoes">
            Nenhuma promoção no momento.
          </p>
        )}

        <section aria-labelledby="tecnologia-produtos" id="produtos">
          <h2 className="mb-3 font-headline text-headline-sm text-neutral-900" id="tecnologia-produtos">
            Todos os produtos
          </h2>
          {products.length === 0 ? (
            <p className="font-body text-body-md text-neutral-600">Em breve, novos produtos por aqui.</p>
          ) : (
            <>
              <StorefrontListingToolbar count={pages.total} sortOrder={sortOrder ?? "recentes"} storeSlug={tenant.slug} />
              <ul className={GRID}>
                {products.map((product) => (
                  <li className={CARD_CELL} key={product.id}>
                    <StorefrontProductCard product={product} storeSlug={tenant.slug} variant="tecnologia" />
                  </li>
                ))}
              </ul>
            </>
          )}
          <StorefrontPagination listing={pages} sortOrder={sortOrder} storeSlug={tenant.slug} />
        </section>

        <section className="border-t border-neutral-200 pt-8" id="sobre">
          <h2 className="mb-2 font-headline text-headline-sm text-neutral-900">Sobre a {tenant.name}</h2>
          <p className="max-w-2xl font-body text-body-md text-neutral-700">{tenant.description ?? `${tenant.name} é uma loja criada com VEXO.`}</p>
        </section>
      </div>
    </div>
  );
}
