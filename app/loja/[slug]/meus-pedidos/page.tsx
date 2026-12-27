import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { BuyerAccessForm } from "@/components/storefront/buyer-orders/buyer-access-form";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { signOutBuyerAction } from "@/features/buyer-orders/actions";
import { isBuyerOrdersEnabled } from "@/features/buyer-orders/availability";
import { BUYER_ORDERS_PAGE_SIZE, getBuyerOrdersPage } from "@/features/buyer-orders/list";
import { readBuyerSession } from "@/features/buyer-orders/session";
import { buyerOrdersTenant } from "@/features/buyer-orders/store";
import { formatPrice } from "@/features/products/format-price";
import { formatBrasilia } from "@/lib/date/brasilia";
import { getStorefrontCategories, hasStorefrontPromotions } from "@/features/storefront/catalog";
import { isOwnDomainRequest, storePagePath } from "@/features/storefront/own-domain";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { storefrontStoreFromTenant } from "@/features/storefront/store-identity";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Meus pedidos", robots: { index: false, follow: false } };

// Foco visível além da cor da borda (mesmo anel do formulário de entrada).
const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)]";
const pageLink = `inline-flex min-h-11 items-center rounded-md font-label text-label-md text-[var(--store-primary-text)] underline ${focusRing}`;
const primaryLink = `inline-flex min-h-11 items-center justify-center rounded-lg bg-[var(--store-primary)] px-5 font-label text-label-md text-[var(--store-on-primary)] ${focusRing}`;

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * JON-222 "Meus pedidos": o comprador entra com o e-mail da compra e um
 * código, sem conta. Só existe com o envio de e-mail configurado. Como a
 * página do pedido, não depende do bloqueio de cobrança da loja: são
 * pedidos já feitos (a mesma regra das ações, em buyerOrdersTenant).
 */
export default async function BuyerOrdersPage({ params, searchParams }: PageProps) {
  if (!isBuyerOrdersEnabled()) notFound();
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  const tenant = buyerOrdersTenant(await resolveStorefrontTenant(slug));
  if (!tenant) notFound();

  const [session, categories, promotions, ownDomain] = await Promise.all([
    readBuyerSession(slug, tenant.id),
    getStorefrontCategories(tenant.id),
    hasStorefrontPromotions(tenant.id),
    headers().then((requestHeaders) => isOwnDomainRequest(requestHeaders, slug)),
  ]);
  const basePath = storePagePath(slug, "/meus-pedidos", ownDomain);
  const storeHome = ownDomain ? "/" : `/loja/${encodeURIComponent(slug)}`;
  const store = storefrontStoreFromTenant(tenant, categories.length > 0, promotions, { myOrders: isBuyerOrdersEnabled() });
  const pageParam = Number(typeof query.pagina === "string" ? query.pagina : "1");
  const page = Number.isInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const list = session ? await getBuyerOrdersPage({ tenantId: tenant.id, slug, email: session.email, page }) : null;
  // Página além da última (link antigo, pedido cancelado e apagado): vai para a última.
  const lastPage = list?.status === "ok" ? Math.max(1, Math.ceil(list.total / BUYER_ORDERS_PAGE_SIZE)) : 1;
  if (list?.status === "ok" && page > lastPage) redirect(lastPage === 1 ? basePath : `${basePath}?pagina=${lastPage}`);
  const currentPath = page === 1 ? basePath : `${basePath}?pagina=${page}`;

  return (
    <StorefrontShell store={store}>
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-margin-mobile py-10 md:px-0">
        <h1 className="font-headline text-headline-md text-on-surface">Meus pedidos</h1>
        {!session ? (
          <BuyerAccessForm slug={slug} />
        ) : list?.status !== "ok" ? (
          <div className="flex flex-col gap-3 rounded-lg border border-error/30 bg-error-container/10 px-4 py-3" data-testid="buyer-orders-error" role="alert">
            <p className="font-body text-body-sm text-error">Não deu para carregar seus pedidos agora. Tente de novo em alguns minutos.</p>
            <a className={`${primaryLink} w-fit`} data-testid="buyer-orders-retry" href={currentPath}>
              Tentar de novo
            </a>
          </div>
        ) : list.total === 0 ? (
          <div className="flex flex-col gap-4" data-testid="buyer-orders-empty">
            <p className="font-body text-body-md text-on-surface">Nenhum pedido com este e-mail nesta loja.</p>
            <p className="font-body text-body-md text-on-surface-variant">O pedido pode ter sido feito com outro e-mail. Confira na confirmação da compra ou entre com outro endereço.</p>
            <div className="flex flex-wrap items-center gap-3">
              <form action={signOutBuyerAction.bind(null, slug)}>
                <button className={primaryLink} data-testid="buyer-orders-other-email" type="submit">
                  Usar outro e-mail
                </button>
              </form>
              <Link className={pageLink} data-testid="buyer-orders-store" href={storeHome}>
                Ver a loja
              </Link>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-body text-body-sm text-on-surface-variant" data-testid="buyer-orders-count">
                {list.total === 1 ? "1 pedido" : `${list.total} pedidos`}
              </p>
              <form action={signOutBuyerAction.bind(null, slug)}>
                <button className={`min-h-11 rounded-md font-label text-label-md text-[var(--store-primary-text)] underline ${focusRing}`} type="submit">
                  Sair
                </button>
              </form>
            </div>
            <ul className="flex flex-col gap-3" data-testid="buyer-orders-list">
              {list.orders.map((order) => (
                <li key={order.id}>
                  <Link
                    className={`flex flex-col gap-2 rounded-xl border border-outline-variant/60 p-4 transition-colors hover:border-[var(--store-primary)]/60 ${focusRing}`}
                    data-testid="buyer-order"
                    href={order.href}
                  >
                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-label text-label-lg text-on-surface">Pedido {order.orderNumber}</span>
                      <span className="font-label text-label-lg text-on-surface">{formatPrice(order.total)}</span>
                    </span>
                    <span className="font-body text-body-sm text-on-surface-variant">
                      <time dateTime={order.createdAt}>{formatBrasilia(order.createdAt, "date")}</time> · <span data-testid="buyer-order-status">{order.statusLabel}</span>
                    </span>
                    <span className="font-body text-body-sm text-on-surface">
                      {order.items.map((item) => `${item.quantity}× ${item.name}${item.variant ? ` (${item.variant})` : ""}`).join(", ")}
                      {order.itemCount > order.items.reduce((sum, item) => sum + item.quantity, 0) ? " e mais itens" : ""}
                    </span>
                    {order.place ? <span className="font-body text-body-sm text-on-surface-variant">Entrega em {order.place}</span> : null}
                  </Link>
                </li>
              ))}
            </ul>
            {list.total > BUYER_ORDERS_PAGE_SIZE ? (
              <nav aria-label="Páginas" className="flex items-center justify-between gap-3">
                {page > 1 ? (
                  <Link className={pageLink} href={page - 1 === 1 ? basePath : `${basePath}?pagina=${page - 1}`}>
                    Mais recentes
                  </Link>
                ) : (
                  <span />
                )}
                {page * BUYER_ORDERS_PAGE_SIZE < list.total ? (
                  <Link className={pageLink} href={`${basePath}?pagina=${page + 1}`}>
                    Mais antigos
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </>
        )}
      </div>
    </StorefrontShell>
  );
}
