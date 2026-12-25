import Image from "next/image";
import Link from "next/link";

import { StorefrontHeroCarousel } from "@/components/storefront/storefront-hero-carousel";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { storefrontHeroBoxClass } from "@/components/storefront/templates/hero-layout";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import type { PublicCategory, PublicProductSummary, StorefrontCollection } from "@/features/storefront/catalog";
import { productCountLabel } from "@/features/storefront/listing-sort";
import type { StorefrontHomeProps } from "@/features/storefront/templates/types";

interface Collection {
  category: PublicCategory | null;
  products: PublicProductSummary[];
  total: number;
  cover: string | null;
}

/** Capa: a foto do último produto da fileira que tem foto (não repete a do primeiro card). */
const withCover = (c: StorefrontCollection): Collection => ({ ...c, cover: c.products.findLast((p) => p.main_image)?.main_image ?? null });

/**
 * Sem coleções do banco (prévia do painel, que recebe só a primeira página):
 * cada categoria com produtos vira uma coleção, na ordem das categorias;
 * produtos sem categoria fecham em "Mais produtos".
 */
function collectionsOf(categories: PublicCategory[], products: PublicProductSummary[]): Collection[] {
  const byCategory = new Map<string, PublicProductSummary[]>();
  const loose: PublicProductSummary[] = [];
  for (const product of products) {
    if (!product.category) loose.push(product);
    else byCategory.set(product.category.id, [...(byCategory.get(product.category.id) ?? []), product]);
  }
  const collections: Collection[] = [];
  for (const category of categories) {
    const items = byCategory.get(category.id);
    if (items?.length) collections.push(withCover({ category, products: items, total: items.length }));
  }
  if (loose.length) collections.push({ category: null, products: loose, total: loose.length, cover: null });
  return collections;
}

function SwipeRow({ products, storeSlug, label }: { products: PublicProductSummary[]; storeSlug: string; label: string }) {
  return (
    // scroll-px: o snap alinha o primeiro card com a margem, não com a borda da tela.
    <ul aria-label={label} className="-mx-margin-mobile flex snap-x snap-mandatory scroll-px-margin-mobile gap-4 overflow-x-auto px-margin-mobile pb-2 md:mx-0 md:scroll-px-0 md:px-0">
      {products.map((product) => (
        <li className="w-[46%] shrink-0 snap-start sm:w-[31%] lg:w-[30%]" key={product.id}>
          <StorefrontProductCard product={product} storeSlug={storeSlug} variant="beleza" />
        </li>
      ))}
    </ul>
  );
}

/**
 * JON-222 visual 4 — VEXO Beleza: descoberta por coleção. Cada categoria
 * vira uma seção com uma foto real da loja (a do último produto da
 * categoria que tem foto, para não repetir a do primeiro card) e uma fileira de produtos que desliza. Sem foto,
 * a seção usa a cor de apoio da loja. Só dados reais.
 */
export function BelezaHome({ tenant, categories, products, collections: fromServer, promotions, banners }: StorefrontHomeProps) {
  const hasBanners = banners.length > 0;
  const collections = fromServer ? fromServer.map(withCover) : collectionsOf(categories, products);
  const allHref = `/loja/${tenant.slug}?todos=1#produtos`;
  const named = collections.filter((c) => c.category);

  return (
    <div className="bg-white text-neutral-900">
      <section
        className={`relative flex flex-col items-center justify-center overflow-hidden px-margin-mobile text-center md:px-margin-desktop ${hasBanners ? storefrontHeroBoxClass(true, "min-h-[440px]") : "py-6 md:py-14"}`}
        data-testid="storefront-hero"
      >
        {hasBanners ? (
          <>
            <StorefrontHeroCarousel banners={banners} />
            <div aria-hidden className="pointer-events-none absolute inset-0 z-[1] bg-gradient-to-t from-black/55 via-black/15 to-transparent" />
          </>
        ) : (
          <div aria-hidden className="pointer-events-none absolute inset-0 z-0 bg-gradient-to-b from-[var(--store-secondary)]/20 to-white" />
        )}
        <div className="relative z-10 flex max-w-2xl flex-col items-center gap-2 md:gap-3">
          <h1 className={`font-display text-display-lg-mobile tracking-tight md:text-display-lg ${hasBanners ? "text-white" : "text-neutral-900"}`}>{tenant.name}</h1>
          {tenant.description ? (
            <p className={`line-clamp-2 font-body text-body-md md:line-clamp-none md:text-body-lg ${hasBanners ? "text-white/90" : "text-neutral-700"}`}>{tenant.description}</p>
          ) : null}
        </div>
      </section>

      <div className="mx-auto flex max-w-container-max flex-col gap-8 px-margin-mobile pb-20 pt-4 md:gap-14 md:px-margin-desktop md:pt-12">
        {named.length > 1 ? (
          <nav aria-label="Coleções" id="categorias">
            <ul className="-mx-margin-mobile flex gap-2 overflow-x-auto px-margin-mobile md:mx-0 md:flex-wrap md:justify-center md:px-0">
              {named.map(({ category }) => (
                <li className="shrink-0" key={category!.id}>
                  <Link
                    className="flex min-h-11 items-center rounded-full bg-[var(--store-secondary)]/15 px-4 font-label text-label-md text-neutral-900 transition-colors hover:bg-[var(--store-secondary)]/25"
                    href={`#colecao-${category!.slug}`}
                  >
                    {category!.name}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}

        <div className="flex flex-col gap-10 md:gap-14" id="produtos">
          {collections.length === 0 ? (
            <p className="text-center font-body text-body-md text-neutral-600">Em breve, novos produtos por aqui.</p>
          ) : (
            collections.map(({ category, products: items, total, cover }) => {
              const id = category ? `colecao-${category.slug}` : "colecao-mais-produtos";
              const title = category?.name ?? (named.length ? "Mais produtos" : "Produtos");
              return (
                <section
                  aria-labelledby={`${id}-titulo`}
                  className="grid scroll-mt-28 grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:gap-8"
                  data-testid="storefront-collection"
                  id={id}
                  key={id}
                >
                  <div
                    className={`relative flex min-h-28 flex-col justify-end overflow-hidden rounded-2xl p-3 md:min-h-80 md:p-5 ${cover ? "" : "bg-[var(--store-secondary)]/15"}`}
                    data-testid="storefront-collection-cover"
                  >
                    {cover ? (
                      <>
                        <Image alt="" className="object-cover" fill sizes="(min-width: 768px) 33vw, 92vw" src={getProductImagePublicUrl(cover)} />
                        <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/20 to-transparent" />
                      </>
                    ) : null}
                    {/* Sobre foto, o texto fica numa placa escura própria: AA mesmo com foto branca (o degradê sozinho some em fotos claras). */}
                    <div className={`relative ${cover ? "self-start rounded-xl bg-black/65 px-3 py-2" : ""}`} data-testid="storefront-collection-label">
                      <h2 className={`font-display text-headline-sm md:text-headline-md ${cover ? "text-white" : "text-neutral-900"}`} id={`${id}-titulo`}>
                        {title}
                      </h2>
                      <p className={`font-body text-body-sm ${cover ? "text-white/90" : "text-neutral-700"}`}>
                        {productCountLabel(total)}
                      </p>
                      {category || total > items.length ? (
                        <Link
                          className={`mt-2 inline-flex min-h-11 items-center gap-1 font-label text-label-md underline underline-offset-4 ${cover ? "text-white" : "text-neutral-900"}`}
                          href={category ? `/loja/${tenant.slug}?categoria=${category.slug}#produtos` : allHref}
                        >
                          Ver tudo<span className="sr-only"> de {title}</span>
                        </Link>
                      ) : null}
                    </div>
                  </div>
                  <SwipeRow label={title} products={items} storeSlug={tenant.slug} />
                </section>
              );
            })
          )}
          {collections.length > 0 ? (
            <Link
              className="mx-auto inline-flex min-h-11 items-center rounded-full border border-neutral-900 px-6 font-label text-label-md text-neutral-900 transition-colors hover:bg-neutral-900 hover:text-white"
              data-testid="beleza-ver-todos"
              href={allHref}
            >
              Ver todos os produtos
            </Link>
          ) : null}
        </div>

        {promotions.length > 0 ? (
          <section aria-labelledby="beleza-ofertas" id="promocoes">
            <h2 className="mb-4 font-display text-headline-sm text-neutral-900" id="beleza-ofertas">
              Em oferta
            </h2>
            <SwipeRow label="Em oferta" products={promotions} storeSlug={tenant.slug} />
          </section>
        ) : (
          <p className="text-center font-body text-body-sm text-neutral-600" id="promocoes">
            Nenhuma promoção no momento.
          </p>
        )}

        <section className="mx-auto max-w-2xl text-center" id="sobre">
          <h2 className="mb-3 font-display text-headline-sm text-neutral-900">Sobre a {tenant.name}</h2>
          <p className="font-body text-body-md text-neutral-700">{tenant.description ?? `${tenant.name} é uma loja criada com VEXO.`}</p>
        </section>
      </div>
    </div>
  );
}
