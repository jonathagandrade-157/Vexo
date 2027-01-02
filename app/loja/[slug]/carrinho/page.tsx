import type { Metadata } from "next";
import Link from "next/link";

import { CartItemRow } from "@/components/storefront/cart-item-row";
import { CartSummary } from "@/components/storefront/cart-summary";
import { ShippingCalculator } from "@/components/storefront/shipping-calculator";
import { isStorefrontShippingEnabled } from "@/features/storefront/purchase-info";
import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontNotFound } from "@/components/storefront/storefront-not-found";
import { PendingCouponBanner } from "@/components/storefront/pending-coupon-banner";
import { cartStyleFor } from "@/features/storefront/templates/model-style";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { StorefrontUnavailable } from "@/components/storefront/storefront-unavailable";
import { resumeNoticeText } from "@/features/abandoned-carts/core";
import { getCart } from "@/features/cart/data";
import { couponNoticeText } from "@/features/coupons/coupon-link";
import { getCouponFieldError, getCouponNotice } from "@/features/coupons/pending-coupon";
import { getCartCoupon } from "@/features/coupons/storefront";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { getStorefrontCategories, hasStorefrontPromotions } from "@/features/storefront/catalog";
import { isBuyerOrdersEnabled } from "@/features/buyer-orders/availability";
import { storefrontStoreFromTenant, unconfiguredStorefrontStore } from "@/features/storefront/store-identity";

/** Depende de `cookies()` (getCart) — sempre dinâmica, mesma razão das outras rotas do storefront a partir da Etapa 9. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Carrinho", robots: { index: false, follow: false } };

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ retomada?: string | string[] }>;
}

/**
 * Rota nova (Etapa 9). Vazio segue o mesmo padrão visual de
 * `StorefrontEmptyState` já usado em "categoria vazia"/"produto não
 * encontrado" — com "Continuar comprando" como ação (prompt §11).
 */
export default async function CartPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const resumeParam = (await searchParams).retomada;
  const resumeNotice = resumeNoticeText(typeof resumeParam === "string" ? resumeParam : undefined);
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
  const [cart, categories] = await Promise.all([getCart(tenant.slug), getStorefrontCategories(tenant.id)]);

  const [shippingEnabled, hasPromotions, coupon, linkNotice, couponFieldError] = await Promise.all([
    cart.items.length > 0 ? isStorefrontShippingEnabled(tenant.id) : Promise.resolve(false),
    hasStorefrontPromotions(tenant.id),
    cart.items.length > 0 ? getCartCoupon(tenant.slug, tenant.id, cart.subtotal) : Promise.resolve(null),
    getCouponNotice(tenant.slug),
    getCouponFieldError(tenant.slug),
  ]);
  const store = storefrontStoreFromTenant(tenant, categories.length > 0, hasPromotions, { myOrders: isBuyerOrdersEnabled() });

  const style = cartStyleFor(store.template);

  return (
    <StorefrontShell cartCount={cart.itemCount} notice={<PendingCouponBanner cartCount={cart.itemCount} storeSlug={tenant.slug} />} store={store}>
      <div className="mx-auto flex max-w-container-max flex-col gap-8 px-margin-mobile py-10 md:px-margin-desktop">
        <h1 className={style.title}>Seu carrinho</h1>

        {resumeNotice ? (
          <p className="rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-4 py-3 font-body text-body-sm text-on-surface" data-testid="cart-resume-notice" data-tone={resumeNotice.tone} role="status">
            {resumeNotice.text}
          </p>
        ) : null}

        {cart.items.length === 0 ? (
          <StorefrontEmptyState
            action={
              <Link
                className="rounded-lg bg-[var(--store-primary)] px-5 py-2.5 font-label text-label-md text-[var(--store-on-primary)] transition-colors hover:brightness-95"
                href={`/loja/${tenant.slug}`}
              >
                Continuar comprando
              </Link>
            }
            description="Adicione produtos para vê-los aqui."
            icon="shopping_cart"
            title="Seu carrinho está vazio"
          />
        ) : (
          <div className="grid grid-cols-1 gap-8 md:grid-cols-3">
            <div className={style.list} data-cart-template={store.template} data-testid="cart-list">
              {cart.items.map((item) => (
                <CartItemRow item={item} key={item.id} storeSlug={tenant.slug} style={style} />
              ))}
            </div>
            <div className="md:col-span-1">
              <CartSummary coupon={coupon} couponFieldError={couponFieldError} couponNotice={linkNotice ? couponNoticeText(linkNotice) : null} itemCount={cart.itemCount} storeSlug={tenant.slug} subtotal={cart.subtotal} />
              {shippingEnabled ? (
                <div className="mt-4">
                  <ShippingCalculator storeSlug={tenant.slug} />
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </StorefrontShell>
  );
}
