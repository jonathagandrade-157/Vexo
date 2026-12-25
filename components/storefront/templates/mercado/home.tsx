import Link from "next/link";

import { StorefrontHeroCarousel } from "@/components/storefront/storefront-hero-carousel";
import { StorefrontListingToolbar } from "@/components/storefront/storefront-listing-toolbar";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { StorefrontPagination } from "@/components/storefront/storefront-pagination";
import { singlePage } from "@/features/storefront/listing-page";
import type { StorefrontHomeProps } from "@/features/storefront/templates/types";

const CATEGORY_LINK =
  "flex min-h-11 shrink-0 items-center rounded-full border border-neutral-300 bg-white px-4 font-label text-label-md text-neutral-800 transition-colors hover:border-[var(--store-primary)] hover:text-[var(--store-primary-text)] md:w-full md:rounded-lg md:border-0 md:bg-transparent md:px-3";

/**
 * JON-222 visual 4 — VEXO Mercado: compra rápida e recorrente. Sem destaque
 * grande: o nome da loja numa faixa curta (na cor de apoio) e os produtos
 * já na primeira tela. Categorias sempre à mão (fileira no celular, coluna
 * fixa ao lado no computador), cards compactos com quantidade e ofertas
 * numa fileira que desliza. Só dados reais da loja.
 */
export function MercadoHome({ tenant, categories, products, listing, promotions, banners, sortOrder }: StorefrontHomeProps) {
  const pages = listing ?? singlePage(products.length);
  return (
    <div className="bg-white text-neutral-900">
      <section className="border-b border-neutral-200 bg-[var(--store-secondary)]/10" data-testid="storefront-hero">
        <div className="mx-auto flex max-w-container-max flex-col gap-1 px-margin-mobile py-4 md:flex-row md:items-baseline md:gap-4 md:px-margin-desktop">
          <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900">{tenant.name}</h1>
          {tenant.description ? <p className="line-clamp-2 font-body text-body-sm text-neutral-700">{tenant.description}</p> : null}
        </div>
      </section>

      <div className="mx-auto max-w-container-max px-margin-mobile pb-16 pt-4 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:gap-8 md:px-margin-desktop md:pt-6">
        {categories.length > 0 ? (
          <nav aria-label="Categorias" className="md:sticky md:top-24 md:self-start" id="categorias">
            <h2 className="mb-2 hidden font-label text-label-sm uppercase tracking-wider text-neutral-600 md:block">Categorias</h2>
            <ul className="-mx-margin-mobile flex gap-2 overflow-x-auto px-margin-mobile pb-3 md:mx-0 md:flex-col md:gap-0.5 md:overflow-visible md:px-0 md:pb-0">
              <li className="shrink-0 md:w-full">
                <Link className={CATEGORY_LINK} href="#produtos">
                  Todos
                </Link>
              </li>
              {categories.map((category) => (
                <li className="shrink-0 md:w-full" key={category.id}>
                  <Link className={CATEGORY_LINK} href={`?categoria=${category.slug}`}>
                    {category.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : (
          <div className="hidden md:block" />
        )}

        <div className="flex min-w-0 flex-col gap-10">
          {banners.length > 0 ? (
            <div className="relative h-36 overflow-hidden rounded-xl md:h-52">
              <StorefrontHeroCarousel banners={banners} />
            </div>
          ) : null}

          {promotions.length > 0 ? (
            <section aria-labelledby="mercado-ofertas" id="promocoes">
              <h2 className="mb-3 font-headline text-headline-sm text-neutral-900" id="mercado-ofertas">
                Ofertas
              </h2>
              <ul className="-mx-margin-mobile flex snap-x scroll-px-margin-mobile gap-3 overflow-x-auto px-margin-mobile pb-2 md:mx-0 md:scroll-px-0 md:px-0">
                {promotions.map((product) => (
                  <li className="w-40 shrink-0 snap-start sm:w-44" key={product.id}>
                    <StorefrontProductCard product={product} storeSlug={tenant.slug} variant="mercado" />
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <p className="font-body text-body-sm text-neutral-600" id="promocoes">
              Nenhuma promoção no momento.
            </p>
          )}

          <section aria-labelledby="mercado-produtos" id="produtos">
            <h2 className="mb-3 font-headline text-headline-sm text-neutral-900" id="mercado-produtos">
              Todos os produtos
            </h2>
            {products.length === 0 ? (
              <p className="font-body text-body-md text-neutral-600">Em breve, novos produtos por aqui.</p>
            ) : (
              <>
                <StorefrontListingToolbar count={pages.total} sortOrder={sortOrder ?? "recentes"} storeSlug={tenant.slug} />
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {products.map((product) => (
                    <StorefrontProductCard key={product.id} product={product} storeSlug={tenant.slug} variant="mercado" />
                  ))}
                </div>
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
    </div>
  );
}
