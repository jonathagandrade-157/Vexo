import type { Metadata } from "next";
import Link from "next/link";

import { ForgetCartForm } from "@/components/storefront/forget-cart-form";
import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontNotFound } from "@/components/storefront/storefront-not-found";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { StorefrontUnavailable } from "@/components/storefront/storefront-unavailable";
import { verifyCartLink } from "@/features/abandoned-carts/data";
import { isBuyerOrdersEnabled } from "@/features/buyer-orders/availability";
import { getStorefrontCategories, hasStorefrontPromotions } from "@/features/storefront/catalog";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { storefrontStoreFromTenant, unconfiguredStorefrontStore } from "@/features/storefront/store-identity";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Apagar meus dados do carrinho", robots: { index: false, follow: false }, referrer: "no-referrer" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * K5 — a própria pessoa pede para apagar o carrinho guardado (LGPD), pelo link assinado da mensagem. A página não mostra
 * nenhum dado do carrinho: só confirma e apaga. O link vale 30 dias (o prazo de guarda); depois disso os dados já foram apagados.
 */
export default async function ForgetCartPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ c?: string; t?: string }> }) {
  const { slug } = await params;
  const { c, t } = await searchParams;
  const resolution = await resolveStorefrontTenant(slug);
  if (resolution.status === "not_found") return <StorefrontNotFound />;
  if (resolution.status === "billing_blocked") return <StorefrontUnavailable />;
  if (resolution.status === "not_configured") {
    return (
      <StorefrontShell store={unconfiguredStorefrontStore(resolution.name, slug)}>
        <StorefrontEmptyState description="O proprietário ainda está configurando esta loja. Volte em breve." icon="storefront" title="Esta loja ainda está sendo configurada" />
      </StorefrontShell>
    );
  }
  const { tenant } = resolution;
  const categories = await getStorefrontCategories(tenant.id);
  const store = storefrontStoreFromTenant(tenant, categories.length > 0, await hasStorefrontPromotions(tenant.id), { myOrders: isBuyerOrdersEnabled() });

  const recordId = typeof c === "string" && UUID.test(c) ? c : "";
  const token = typeof t === "string" ? t : "";
  const verdict = recordId ? verifyCartLink("forget", tenant.id, recordId, token) : "invalid";

  return (
    <StorefrontShell store={store}>
      <div className="mx-auto flex max-w-container-max flex-col gap-6 px-margin-mobile py-10 md:px-margin-desktop">
        <h1 className="font-headline text-headline-md text-on-surface">Apagar meus dados do carrinho</h1>
        {verdict === "valid" ? (
          <>
            <p className="max-w-prose font-body text-body-md text-on-surface-variant">
              Você deixou seu e-mail ou WhatsApp para receber um lembrete do carrinho. Se não quer mais isso, apagamos agora o contato e o carrinho que guardamos.
            </p>
            <ForgetCartForm recordId={recordId} storeSlug={tenant.slug} token={token} />
          </>
        ) : (
          <p className="max-w-prose font-body text-body-md text-on-surface-variant" data-testid="forget-cart-invalid" role="status">
            {verdict === "expired"
              ? "Este link venceu. Os dados do carrinho são apagados sozinhos depois de 30 dias; se quiser apagar antes, fale com a loja."
              : "Não conseguimos abrir este link. Se quiser apagar seus dados, fale com a loja."}
          </p>
        )}
        <Link className="font-label text-label-md text-[var(--store-primary-text)] underline underline-offset-2" href={`/loja/${tenant.slug}`}>
          Voltar para a loja
        </Link>
      </div>
    </StorefrontShell>
  );
}
