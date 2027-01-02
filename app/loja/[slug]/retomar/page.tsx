import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontNotFound } from "@/components/storefront/storefront-not-found";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { StorefrontUnavailable } from "@/components/storefront/storefront-unavailable";
import { buttonClassName } from "@/components/ui/button";
import { resumeAbandonedCartAction } from "@/features/abandoned-carts/actions";
import { checkResumeLink } from "@/features/abandoned-carts/resume-link";
import { isBuyerOrdersEnabled } from "@/features/buyer-orders/availability";
import { getStorefrontCategories, hasStorefrontPromotions } from "@/features/storefront/catalog";
import { isOwnDomainRequest, storePagePath } from "@/features/storefront/own-domain";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { storefrontStoreFromTenant, unconfiguredStorefrontStore } from "@/features/storefront/store-identity";

export const dynamic = "force-dynamic";
// `same-origin`, não `no-referrer`: o endereço (que leva a assinatura) nunca vai para outro site, e o formulário sem
// JavaScript continua mandando o Origin da própria loja. Com `no-referrer` o navegador manda `Origin: null` e o Next recusa
// o POST da ação (proteção contra CSRF).
export const metadata: Metadata = { title: "Retomar meu carrinho", robots: { index: false, follow: false }, referrer: "same-origin" };

/**
 * K5 / R-1 — link de retomada (`/loja/<loja>/retomar?c=<id>&t=<assinatura>`, 7 dias). Abrir o link SÓ LÊ: confere a
 * assinatura e mostra o botão "Retomar meu carrinho". Nada é criado e nenhum cookie é trocado por um GET (prévias de link no
 * WhatsApp e no e-mail abrem o endereço sozinhas). O carrinho é refeito no toque do botão, um formulário POST que funciona sem
 * JavaScript. Link inválido, vencido, fora do plano ou de carrinho que já virou pedido: leva ao carrinho da loja com o aviso.
 * A página não mostra nenhum dado do carrinho guardado.
 */
export default async function ResumeCartPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ c?: string | string[]; t?: string | string[] }> }) {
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
  const ownDomain = await isOwnDomainRequest(await headers(), tenant.slug);
  const cartPath = storePagePath(tenant.slug, "/carrinho", ownDomain);

  const recordId = typeof c === "string" ? c : "";
  const token = typeof t === "string" ? t : "";
  const check = await checkResumeLink(tenant.id, recordId, token || null);
  if (check.kind === "notice") redirect(`${cartPath}?retomada=${check.notice}`);

  const categories = await getStorefrontCategories(tenant.id);
  const store = storefrontStoreFromTenant(tenant, categories.length > 0, await hasStorefrontPromotions(tenant.id), { myOrders: isBuyerOrdersEnabled() });

  return (
    <StorefrontShell store={store}>
      <div className="mx-auto flex max-w-container-max flex-col gap-6 px-margin-mobile py-10 md:px-margin-desktop">
        <h1 className="font-headline text-headline-md text-on-surface">Seu carrinho está guardado</h1>
        <p className="max-w-prose font-body text-body-md text-on-surface-variant">
          Toque no botão para colocar de volta no carrinho o que você tinha escolhido. Os preços e o estoque são os de hoje.
        </p>
        <form action={resumeAbandonedCartAction} className="flex flex-col items-start gap-3" data-testid="resume-cart-form">
          <input name="loja" type="hidden" value={tenant.slug} />
          <input name="c" type="hidden" value={recordId} />
          <input name="t" type="hidden" value={token} />
          <button className={buttonClassName({ variant: "primary", surface: "store" })} data-testid="resume-cart-confirm" type="submit">
            Retomar meu carrinho
          </button>
        </form>
        <Link className="font-label text-label-md text-[var(--store-primary-text)] underline underline-offset-2" href={storePagePath(tenant.slug, "", ownDomain) || "/"}>
          Voltar para a loja
        </Link>
      </div>
    </StorefrontShell>
  );
}
