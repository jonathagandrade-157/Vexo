import Link from "next/link";

import { StorefrontListingToolbar } from "@/components/storefront/storefront-listing-toolbar";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { StorefrontPagination } from "@/components/storefront/storefront-pagination";
import { singlePage } from "@/features/storefront/listing-page";
import type { StorefrontHomeProps } from "@/features/storefront/templates/types";

/**
 * Sprint 1 — Fase B2 — VEXO Minimal. O único dos 5 SEM Hero de imagem —
 * é a identidade do template (limpo, direto, catálogo pequeno), não uma
 * omissão: um bloco de texto centralizado substitui o hero. Categorias
 * viram abas de filtro (texto), não cards — reduz ornamentação ao máximo.
 *
 * Sprint 1 — Fase C2: continua sem carrossel de propósito (auditoria
 * C1 §7/decisão confirmada) — `banners` chega em `StorefrontHomeProps`
 * como qualquer outro template, mas este nunca o desestrutura/usa.
 */
export function MinimalHome({ tenant, categories, products, listing, promotions, sortOrder }: StorefrontHomeProps) {
  const pages = listing ?? singlePage(products.length);
  return (
    <div className="bg-white text-neutral-900">
      <section className="relative flex flex-col items-center gap-3 px-margin-mobile py-16 text-center md:px-margin-desktop" data-testid="storefront-hero">
        {/* Cor de apoio (só se a loja escolheu uma): faixa na base do destaque, decorativa, sem texto sobre ela; sem cor, transparente. */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-1.5 bg-[var(--store-secondary-accent)]" data-testid="storefront-secondary-accent" />
        <h1 className="font-display text-2xl font-medium text-neutral-900">{tenant.name}</h1>
        {tenant.description ? <p className="font-body text-body-md text-neutral-500">{tenant.description}</p> : null}
        <Link
          className="mt-3 bg-[var(--store-primary)] px-5 py-2.5 font-label text-label-md text-[var(--store-on-primary)] transition-opacity hover:opacity-90"
          href="#produtos"
        >
          Ver produtos
        </Link>
      </section>

      {categories.length > 0 ? (
        <nav className="flex flex-wrap justify-center gap-6 border-y border-neutral-100 py-4" id="categorias">
          {categories.map((category) => (
            <Link
              className="inline-flex min-h-11 items-center font-label text-label-sm uppercase tracking-wide text-neutral-600 transition-colors hover:text-neutral-900"
              href={`?categoria=${category.slug}#produtos`}
              key={category.id}
            >
              {category.name}
            </Link>
          ))}
        </nav>
      ) : null}

      <div className="mx-auto flex max-w-container-max flex-col gap-16 px-margin-mobile py-16 md:px-margin-desktop">
        <section id="produtos">
          {products.length === 0 ? (
            <p className="text-center font-body text-body-sm text-neutral-400">
              Em breve, novos produtos por aqui.
            </p>
          ) : (
            <>
              <StorefrontListingToolbar
                count={pages.total}
                sortOrder={sortOrder ?? "recentes"}
                storeSlug={tenant.slug}
              />
              <div className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-3">
                {products.map((product) => (
                  <StorefrontProductCard key={product.id} product={product} storeSlug={tenant.slug} variant="minimal" />
                ))}
              </div>
            </>
          )}
          <StorefrontPagination listing={pages} sortOrder={sortOrder} storeSlug={tenant.slug} />
        </section>

        {promotions.length > 0 ? (
          <section className="border border-neutral-200 px-6 py-10 text-center" id="promocoes">
            <p className="mb-1 font-label text-label-sm uppercase tracking-wide text-[var(--store-primary-text)]">Promoção</p>
            <h2 className="mb-6 font-display text-lg text-neutral-900">Peças com condição especial</h2>
            <div className="mx-auto grid max-w-3xl grid-cols-2 gap-x-6 gap-y-10 text-left md:grid-cols-3">
              {promotions.map((product) => (
                <StorefrontProductCard key={product.id} product={product} storeSlug={tenant.slug} variant="minimal" />
              ))}
            </div>
          </section>
        ) : null}

        <section className="mx-auto max-w-lg text-center" id="sobre">
          <h2 className="mb-2 font-display text-base font-medium text-neutral-900">Sobre a loja</h2>
          <p className="font-body text-body-sm text-neutral-500">
            {tenant.description ?? `${tenant.name} é uma loja criada com Only Seller.`}
          </p>
        </section>
      </div>
    </div>
  );
}
