import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";

import { ProductBuyBox } from "@/components/storefront/product-buy-box";
import { ProductGallery } from "@/components/storefront/product-gallery";
import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontNotFound } from "@/components/storefront/storefront-not-found";
import { StorefrontUnavailable } from "@/components/storefront/storefront-unavailable";
import { PendingCouponBanner } from "@/components/storefront/pending-coupon-banner";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { getCart } from "@/features/cart/data";
import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { getStorefrontCategories, getStorefrontProduct, getStorefrontProductImages, getStorefrontRelatedProducts, hasStorefrontPromotions, withSecondImages } from "@/features/storefront/catalog";
import { productBreadcrumb } from "@/features/storefront/product-page";
import { initialSelectionForVariant } from "@/features/storefront/variant-selection";
import { productPageLayout } from "@/features/storefront/product-page-layout";
import { productStructuredData, serializeJsonLd } from "@/features/storefront/product-structured-data";
import { getStorefrontProductVariantsData } from "@/features/storefront/product-variants";
import { ownDomainRedirectUrl } from "@/features/storefront/own-domain";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { getStorefrontPurchaseInfo } from "@/features/storefront/purchase-info";
import { ProductPurchaseInfo } from "@/components/storefront/product-purchase-info";
import { ShippingCalculator } from "@/components/storefront/shipping-calculator";
import { ProductHighlights } from "@/components/storefront/product-highlights";
import { ProductTechSheet } from "@/components/storefront/product-tech-sheet";
import { buildHighlights, buildTechSheet, optionStyleFor, parseProductDetails, showsTechSheet, usesSecondPhoto } from "@/features/storefront/templates/model-style";
import { isBuyerOrdersEnabled } from "@/features/buyer-orders/availability";
import { storefrontStoreFromTenant, unconfiguredStorefrontStore } from "@/features/storefront/store-identity";
import { getPublicEnv } from "@/lib/env";
import { IconCore as Icon } from "@/components/ui/icon-core";

/** Etapa 9: "Adicionar ao carrinho" depende de `cookies()` (via `getCart`) — a rota deixa de ser elegível a ISR (mesma mudança feita na home do storefront). */
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string; productSlug: string }>;
  /** R-1 — `?variante=<id>`: link de uma variação vindo do catálogo do Google/Meta. */
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

const VARIANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug, productSlug } = await params;
  const resolution = await resolveStorefrontTenant(slug);
  if (resolution.status !== "ready") {
    return { title: "Esta loja não está disponível", robots: { index: false, follow: false } };
  }

  const product = await getStorefrontProduct(resolution.tenant.id, productSlug);
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();

  if (!product) {
    return { title: `Produto não encontrado · ${resolution.tenant.name}`, robots: { index: false, follow: false } };
  }

  const canonical = `${NEXT_PUBLIC_SITE_URL}/loja/${slug}/produto/${productSlug}`;
  const description = product.description ?? `${product.name} — disponível em ${resolution.tenant.name}.`;
  // JON-222 visual 3 — foto real no compartilhamento (mesma ordem da galeria; leitura deduplicada por `cache`).
  const gallery = await getStorefrontProductImages(resolution.tenant.id, product.id);
  const imagePath = gallery[0]?.path ?? product.main_image;
  const images = imagePath ? [{ url: getProductImagePublicUrl(imagePath), alt: product.name }] : undefined;

  return {
    title: `${product.name} · ${resolution.tenant.name}`,
    description,
    alternates: { canonical },
    openGraph: { title: product.name, description, url: canonical, type: "website", siteName: resolution.tenant.name, images },
    twitter: { card: images ? "summary_large_image" : "summary", title: product.name, description, images: images?.map((image) => image.url) },
  };
}

/**
 * Estrutura do card de `vexo_storefront_produto_desktop` (Stitch), agora
 * com "Adicionar ao carrinho" funcional (Etapa 9) — ainda sem
 * checkout/compra (fora do escopo desta etapa).
 */
export default async function StorefrontProductPage({ params, searchParams }: PageProps) {
  const { slug, productSlug } = await params;
  const rawVariant = (await searchParams)?.variante;
  const requestedVariant = typeof rawVariant === "string" && VARIANT_ID.test(rawVariant) ? rawVariant : null;
  const resolution = await resolveStorefrontTenant(slug);

  if (resolution.status === "not_found") return <StorefrontNotFound />;

  // JON-17 — Dia 10+ de carência: bloqueia a loja pública inteira.
  if (resolution.status === "billing_blocked") return <StorefrontUnavailable />;

  if (resolution.status === "not_configured") {
    return (
      <StorefrontShell store={unconfiguredStorefrontStore(resolution.name, slug)}>
        <StorefrontEmptyState
          description="O proprietário ainda está configurando esta loja. Volte em breve."
          icon="storefront"
          title="Esta loja ainda está sendo configurada"
        />
      </StorefrontShell>
    );
  }

  const { tenant } = resolution;

  // Parte H — domínio próprio no ar: o endereço da Only Seller leva para o mesmo produto no domínio próprio.
  const ownDomainUrl = await ownDomainRedirectUrl(tenant.id, tenant.slug, `/produto/${encodeURIComponent(productSlug)}`, new URLSearchParams(requestedVariant ? { variante: requestedVariant } : {}));
  if (ownDomainUrl) redirect(ownDomainUrl);

  const [product, cart, categories] = await Promise.all([
    getStorefrontProduct(tenant.id, productSlug),
    getCart(tenant.slug),
    getStorefrontCategories(tenant.id),
  ]);

  const store = storefrontStoreFromTenant(tenant, categories.length > 0, await hasStorefrontPromotions(tenant.id), { myOrders: isBuyerOrdersEnabled() });

  if (!product) {
    return (
      <StorefrontShell cartCount={cart.itemCount} store={store}>
        <StorefrontEmptyState
          description="Este produto não existe ou não está mais disponível."
          icon="search_off"
          title="Produto não encontrado"
        />
      </StorefrontShell>
    );
  }

  // D13.1 — só buscada para ESTE produto (nunca na grade/listagem, que
  // continua só com main_image — sem N+1 de galeria por card). Fallback
  // para main_image se a galeria estiver vazia (produto legado ainda
  // sem backfill aplicado, ou simplesmente sem nenhuma imagem além da
  // principal) — nunca "some" a imagem que o storefront já mostrava.
  // D20.6 Fase 3.4 — opções/valores/variantes públicas deste produto,
  // buscadas junto (mesma regra: só na página de detalhe, nunca na grade).
  // JON-222 ordem visual 1 — "Entrega e pagamento" entra no mesmo Promise.all (leituras independentes).
  // JON-222 visual 3 — relacionados: uma consulta só, no mesmo Promise.all.
  const [galleryRows, variantsData, purchaseInfo, related] = await Promise.all([
    getStorefrontProductImages(tenant.id, product.id),
    getStorefrontProductVariantsData(tenant.id, product.id),
    getStorefrontPurchaseInfo(tenant),
    product.category ? getStorefrontRelatedProducts(tenant.id, product.category.id, product.id) : Promise.resolve([]),
  ]);
  const relatedCards = usesSecondPhoto(store.template) ? await withSecondImages(tenant.id, related) : related;
  const galleryImages =
    galleryRows.length > 0
      ? galleryRows.map((image) => ({ id: image.id, url: getProductImagePublicUrl(image.path) }))
      : product.main_image
        ? [{ id: product.id, url: getProductImagePublicUrl(product.main_image) }]
        : [];
  const breadcrumb = productBreadcrumb(tenant.slug, product);
  const layout = productPageLayout(store.template);
  // JON-266 C — destaques e ficha técnica só com o que o lojista já cadastrou (opções, descrição, formas de pagamento).
  const details = parseProductDetails(product.description);
  const highlights = buildHighlights(store.template, details, purchaseInfo.payment);
  const techSheet = showsTechSheet(store.template)
    ? buildTechSheet(variantsData.options.map((option) => ({ name: option.name, values: option.values.map((value) => value.value) })), details)
    : [];
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const structuredData = productStructuredData({
    url: `${NEXT_PUBLIC_SITE_URL}/loja/${slug}/produto/${productSlug}`,
    siteUrl: NEXT_PUBLIC_SITE_URL,
    storeName: tenant.name,
    product,
    variants: variantsData.variants,
    images: galleryImages.map((image) => image.url),
    breadcrumb,
  });

  // Um só bloco de descrição; o modelo decide onde ele fica (na coluna de compra ou, no editorial, em destaque ao lado).
  const description = (
    <details className={layout.description} data-testid="product-description" open>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 font-body text-body-md font-semibold text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)] [&::-webkit-details-marker]:hidden">
        Descrição
        <Icon name="expand_more" size={20} className="transition-transform group-open:rotate-180" />
      </summary>
      <p className={layout.descriptionText}>{product.description}</p>
    </details>
  );

  return (
    <StorefrontShell cartCount={cart.itemCount} notice={<PendingCouponBanner cartCount={cart.itemCount} storeSlug={tenant.slug} />} store={store}>
      {/* JON-222 visual 3 — Product/Offer e BreadcrumbList só com dados reais; JSON escapado para não fechar a tag. */}
      <script dangerouslySetInnerHTML={{ __html: serializeJsonLd(structuredData) }} type="application/ld+json" />
      <div className="mx-auto flex max-w-container-max flex-col gap-3 px-margin-mobile pb-6 pt-2 md:gap-8 md:px-margin-desktop md:py-10">
        <nav aria-label="Caminho" data-testid="product-breadcrumb">
          {/* JON-222 visual 4 — numa linha só: os links não encolhem, o nome do produto corta com reticências. */}
          <ol className="flex min-w-0 items-center gap-1 whitespace-nowrap font-body text-body-sm text-on-surface-variant">
            {breadcrumb.map((item, index) => (
              <li className={`flex items-center gap-1 ${index === 0 ? "shrink-0" : item.href ? "min-w-0 max-w-[45%]" : "min-w-0 flex-1"}`} key={item.name + index}>
                {index > 0 ? (
                  <Icon name="chevron_right" size={16} className="shrink-0" />
                ) : null}
                {item.href ? (
                  <Link
                    className="flex min-h-11 min-w-0 items-center underline-offset-4 transition-colors hover:text-[var(--store-primary-text)] hover:underline"
                    href={item.href}
                    title={item.name}
                  >
                    <span className="truncate">{item.name}</span>
                  </Link>
                ) : (
                  <span aria-current="page" className="min-w-0 truncate text-on-surface" title={item.name}>
                    {item.name}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </nav>

        <div className={layout.grid} data-product-layout={store.template}>
          <div className={layout.galleryCell}>
            <ProductGallery images={galleryImages} layout={layout.gallery} productName={product.name} />
          </div>

          {/* JON-222 visual 3 — no computador a coluna de compra acompanha a rolagem enquanto a galeria for mais alta. */}
          <div className={layout.column} data-testid="product-purchase-column">
            {product.category ? (
              <span className="font-label text-label-sm text-on-surface-variant">{product.category.name}</span>
            ) : null}
            <h1 className="font-display text-display-lg-mobile text-on-surface md:text-display-lg">{product.name}</h1>
            <ProductBuyBox
              options={variantsData.options}
              product={{ price: product.price, promotional_price: product.promotional_price, inStock: product.inStock }}
              productId={product.id}
              productName={product.name}
              centered={layout.centered}
              afterPrice={<ProductHighlights lines={highlights} />}
              optionStyle={optionStyleFor(store.template)}
              storeSlug={tenant.slug}
              variants={variantsData.variants}
              initialSelection={initialSelectionForVariant(variantsData.options, variantsData.variants, requestedVariant)}
            />
            {product.description && !layout.descriptionCell ? description : null}
            <ProductPurchaseInfo info={purchaseInfo} />
            {purchaseInfo.delivery ? <ShippingCalculator productSlug={productSlug} storeSlug={tenant.slug} /> : null}
          </div>
          {/* Editorial: descrição em destaque, na largura toda, abaixo da foto e da compra. */}
          {techSheet.length > 0 ? (
            <div className="min-w-0 md:col-span-2">
              <ProductTechSheet rows={techSheet} />
            </div>
          ) : null}
          {product.description && layout.descriptionCell ? <div className={layout.descriptionCell}>{description}</div> : null}
        </div>

        {/* Mesma categoria, sem o atual e sem esgotados; a seção some se não houver. */}
        {related.length > 0 ? (
          <section aria-labelledby="produtos-relacionados" className="flex flex-col gap-4 pt-4" data-testid="product-related">
            <h2 className="font-headline text-headline-md text-on-surface" id="produtos-relacionados">
              Da mesma categoria
            </h2>
            {/* Tecnologia usa cartão horizontal no celular (foto ao lado do texto): uma coluna, senão o preço não cabe a 360 px. */}
            <div className={`grid gap-4 md:grid-cols-4 md:gap-6 ${store.template === "tecnologia" ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-2"}`}>
              {relatedCards.map((item) => (
                <StorefrontProductCard key={item.id} product={item} storeSlug={tenant.slug} variant={store.template} />
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </StorefrontShell>
  );
}
