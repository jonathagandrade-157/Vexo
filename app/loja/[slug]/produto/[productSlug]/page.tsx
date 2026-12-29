import type { Metadata } from "next";
import Link from "next/link";

import { AddToCartButton } from "@/components/storefront/add-to-cart-button";
import { ProductGallery } from "@/components/storefront/product-gallery";
import { ProductVariantSelector } from "@/components/storefront/product-variant-selector";
import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontNotFound } from "@/components/storefront/storefront-not-found";
import { StorefrontUnavailable } from "@/components/storefront/storefront-unavailable";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { getCart } from "@/features/cart/data";
import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { getStorefrontCategories, getStorefrontProduct, getStorefrontProductImages } from "@/features/storefront/catalog";
import { getStorefrontProductVariantsData } from "@/features/storefront/product-variants";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { getStorefrontPurchaseInfo } from "@/features/storefront/purchase-info";
import { ProductPurchaseInfo } from "@/components/storefront/product-purchase-info";
import { storefrontStoreFromTenant, unconfiguredStorefrontStore } from "@/features/storefront/store-identity";
import { getPublicEnv } from "@/lib/env";

/** Etapa 9: "Adicionar ao carrinho" depende de `cookies()` (via `getCart`) — a rota deixa de ser elegível a ISR (mesma mudança feita na home do storefront). */
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string; productSlug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug, productSlug } = await params;
  const resolution = await resolveStorefrontTenant(slug);
  if (resolution.status !== "ready") {
    return { title: "Loja não encontrada — Only Seller", robots: { index: false, follow: false } };
  }

  const product = await getStorefrontProduct(resolution.tenant.id, productSlug);
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();

  if (!product) {
    return { title: `Produto não encontrado — ${resolution.tenant.name}`, robots: { index: false, follow: false } };
  }

  const canonical = `${NEXT_PUBLIC_SITE_URL}/loja/${slug}/produto/${productSlug}`;
  const description = product.description ?? `${product.name} — disponível em ${resolution.tenant.name}.`;

  return {
    title: `${product.name} — ${resolution.tenant.name}`,
    description,
    alternates: { canonical },
    openGraph: { title: product.name, description, url: canonical, type: "website" },
  };
}

/**
 * Estrutura do card de `vexo_storefront_produto_desktop` (Stitch), agora
 * com "Adicionar ao carrinho" funcional (Etapa 9) — ainda sem
 * checkout/compra (fora do escopo desta etapa).
 */
export default async function StorefrontProductPage({ params }: PageProps) {
  const { slug, productSlug } = await params;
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
  const [product, cart, categories] = await Promise.all([
    getStorefrontProduct(tenant.id, productSlug),
    getCart(tenant.slug),
    getStorefrontCategories(tenant.id),
  ]);

  const store = storefrontStoreFromTenant(tenant, categories.length > 0);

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
  const [galleryRows, variantsData, purchaseInfo] = await Promise.all([
    getStorefrontProductImages(tenant.id, product.id),
    getStorefrontProductVariantsData(tenant.id, product.id),
    getStorefrontPurchaseInfo(tenant),
  ]);
  const galleryImages =
    galleryRows.length > 0
      ? galleryRows.map((image) => ({ id: image.id, url: getProductImagePublicUrl(image.path) }))
      : product.main_image
        ? [{ id: product.id, url: getProductImagePublicUrl(product.main_image) }]
        : [];

  return (
    <StorefrontShell cartCount={cart.itemCount} store={store}>
      <div className="mx-auto flex max-w-container-max flex-col gap-8 px-margin-mobile py-10 md:px-margin-desktop">
        <Link
          className="flex w-fit items-center gap-1 font-label text-label-sm text-on-surface-variant transition-colors hover:text-[var(--store-primary-text)]"
          href={`/loja/${tenant.slug}`}
        >
          <span className="material-symbols-outlined text-[18px]">arrow_back</span>
          Voltar para a loja
        </Link>

        <div className="grid grid-cols-1 gap-10 md:grid-cols-2">
          <ProductGallery images={galleryImages} productName={product.name} />

          <div className="flex flex-col gap-4">
            {product.category ? (
              <span className="font-label text-label-sm uppercase tracking-wider text-on-surface-variant">
                {product.category.name}
              </span>
            ) : null}
            <h1 className="font-display text-display-lg-mobile text-on-surface md:text-display-lg">
              {product.name}
            </h1>
            {variantsData.options.length === 0 ? (
              <div className="flex items-center gap-3">
                {product.promotional_price !== null ? (
                  <>
                    <span className="font-headline text-headline-md text-on-surface">
                      {formatPrice(product.promotional_price)}
                    </span>
                    <span className="font-body text-body-lg text-on-surface-variant line-through">
                      {formatPrice(product.price)}
                    </span>
                  </>
                ) : (
                  <span className="font-headline text-headline-md text-on-surface">
                    {formatPrice(product.price)}
                  </span>
                )}
              </div>
            ) : null}
            {product.description ? (
              <p className="font-body text-body-lg text-on-surface-variant">{product.description}</p>
            ) : null}
            {/*
              D20.6 Fase 3.4 — produto sem nenhuma opção cadastrada: mesmo
              AddToCartButton de sempre (Etapa 9/D20.4), comportamento
              intocado. Produto com opções: ProductVariantSelector assume o
              preço (variante resolvida prevalece, D20 §H) + seleção +
              adicionar ao carrinho, nunca os dois ao mesmo tempo.
            */}
            {variantsData.options.length > 0 ? (
              <ProductVariantSelector
                options={variantsData.options}
                product={{ price: product.price, promotional_price: product.promotional_price }}
                productId={product.id}
                storeSlug={tenant.slug}
                variants={variantsData.variants}
              />
            ) : (
              <AddToCartButton inStock={product.inStock} productId={product.id} storeSlug={tenant.slug} />
            )}
            <ProductPurchaseInfo info={purchaseInfo} />
          </div>
        </div>
      </div>
    </StorefrontShell>
  );
}
