import Image from "next/image";
import Link from "next/link";

import { StorefrontHeroCarousel } from "@/components/storefront/storefront-hero-carousel";
import { StorefrontListingToolbar } from "@/components/storefront/storefront-listing-toolbar";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { storefrontHeroBoxClass } from "@/components/storefront/templates/hero-layout";
import { segmentLabel } from "@/features/settings/segments";
import { StorefrontPagination } from "@/components/storefront/storefront-pagination";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { singlePage } from "@/features/storefront/listing-page";
import type { StorefrontHomeProps } from "@/features/storefront/templates/types";
import { IconCore as Icon } from "@/components/ui/icon-core";

/**
 * Sprint 1 — Fase B2 — VEXO Commerce (o modelo recomendado/default).
 * Denso e focado em conversão: hero com CTA, categorias em ícones,
 * produtos e promoções em grade.
 *
 * Sprint 1 — Fase C2: com banners cadastrados, o hero ganha o carrossel
 * como plano de fundo + um véu escuro (texto vira branco para manter
 * contraste sobre foto — a versão sem foto usa texto escuro de propósito,
 * então não dá para deixar fixo). Sem nenhum banner, o hero permanece
 * IDÊNTICO ao de antes (mesmo gradiente colorido, mesmo texto escuro) —
 * zero regressão para lojas que não configurarem banner.
 */
export function CommerceHome({ tenant, categories, products, listing, promotions, banners, sortOrder }: StorefrontHomeProps) {
  const pages = listing ?? singlePage(products.length);
  const hasBanners = banners.length > 0;

  return (
    <div className="bg-white text-neutral-900">
      {/* JON-222 ordens visuais 1 e 2 — sem banner o hero é compacto também no desktop (a primeira fileira aparece a 1280x720); com banner, igual a antes. */}
      <section
        className={`relative flex flex-col items-center justify-center overflow-hidden px-margin-mobile text-center md:px-margin-desktop ${storefrontHeroBoxClass(hasBanners, "min-h-[420px]")}`}
        data-testid="storefront-hero"
      >
        {hasBanners ? (
          <>
            <StorefrontHeroCarousel banners={banners} />
            <div aria-hidden className="pointer-events-none absolute inset-0 z-[1] bg-black/40" />
          </>
        ) : (
          <div aria-hidden className="pointer-events-none absolute inset-0 z-0 bg-[var(--store-primary)]/10" />
        )}
        <div className="relative z-10 flex max-w-2xl flex-col items-center gap-4">
          {tenant.segment ? (
            <span className="rounded-full border border-[var(--store-primary)]/30 bg-[var(--store-primary)]/10 px-3 py-1 font-label text-label-sm text-[var(--store-primary-text)]">
              {segmentLabel(tenant.segment)}
            </span>
          ) : null}
          <h1 className={`font-display text-display-lg-mobile md:text-display-lg ${hasBanners ? "text-white" : "text-neutral-900"}`}>
            {tenant.name}
          </h1>
          {tenant.description ? (
            <p className={`font-body text-body-lg ${hasBanners ? "text-white/85" : "text-neutral-600"}`}>{tenant.description}</p>
          ) : null}
          <Link
            className="mt-2 rounded-lg bg-[var(--store-primary)] px-6 py-3 font-label text-label-md text-[var(--store-on-primary)] transition-opacity hover:opacity-90"
            href="#produtos"
          >
            Ver produtos
          </Link>
        </div>
      </section>

      <div className="mx-auto flex max-w-container-max flex-col gap-16 px-margin-mobile pb-20 pt-10 md:px-margin-desktop md:pt-16">
        {categories.length > 0 ? (
          <section id="categorias">
            <h2 className="mb-6 text-center font-headline text-headline-sm text-neutral-900">Compre por Categoria</h2>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4">
              {categories.map((category) => {
                // JON-266 C — categoria em destaque com a foto de um produto dela (nada novo de cadastro); sem foto, o ícone de sempre.
                const cover = [...products, ...promotions].find((product) => product.category?.id === category.id && product.main_image)?.main_image ?? null;
                return (
                  <Link
                    className="group flex flex-col gap-3 rounded-xl border border-neutral-200 p-3 text-center transition-colors hover:border-[var(--store-primary)]/40"
                    data-testid="commerce-category-tile"
                    href={`?categoria=${category.slug}#produtos`}
                    key={category.id}
                  >
                    <span className="relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-lg bg-neutral-100">
                      {cover ? (
                        <Image alt="" aria-hidden className="object-cover" fill sizes="(min-width: 768px) 22vw, (min-width: 640px) 30vw, 45vw" src={getProductImagePublicUrl(cover)} />
                      ) : (
                        <Icon name="category" size={28} className="text-neutral-500" />
                      )}
                    </span>
                    <span className="font-label text-label-md text-neutral-800">{category.name}</span>
                  </Link>
                );
              })}
            </div>
          </section>
        ) : null}

        <section id="produtos">
          <h2 className="mb-6 text-center font-headline text-headline-sm text-neutral-900">
            Destaques da Coleção
          </h2>
          {products.length === 0 ? (
            <p className="text-center font-body text-body-sm text-neutral-500">
              Em breve, novos produtos por aqui.
            </p>
          ) : (
            <>
              <StorefrontListingToolbar
                count={pages.total}
                sortOrder={sortOrder ?? "recentes"}
                storeSlug={tenant.slug}
              />
              <div className="grid grid-cols-2 gap-4 md:gap-6 lg:grid-cols-3 xl:grid-cols-4">
                {products.map((product) => (
                  <StorefrontProductCard key={product.id} product={product} storeSlug={tenant.slug} variant="commerce" />
                ))}
              </div>
            </>
          )}
          <StorefrontPagination listing={pages} sortOrder={sortOrder} storeSlug={tenant.slug} />
        </section>

        {promotions.length > 0 ? (
          <section id="promocoes">
            <h2 className="mb-6 text-center font-headline text-headline-sm text-neutral-900">Ofertas Imperdíveis</h2>
            <div className="grid grid-cols-2 gap-4 md:gap-6 lg:grid-cols-3 xl:grid-cols-4">
              {promotions.map((product) => (
                <StorefrontProductCard key={product.id} product={product} storeSlug={tenant.slug} variant="commerce" />
              ))}
            </div>
          </section>
        ) : null}

        <section className="mx-auto max-w-2xl text-center" id="sobre">
          <h2 className="mb-3 font-headline text-headline-sm text-neutral-900">Sobre a {tenant.name}</h2>
          <p className="font-body text-body-md text-neutral-600">
            {tenant.description ?? `${tenant.name} é uma loja online.`}
          </p>
        </section>
      </div>
    </div>
  );
}
