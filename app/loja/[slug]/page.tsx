import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { StorefrontEmptyState } from "@/components/storefront/storefront-empty-state";
import { StorefrontNotFound } from "@/components/storefront/storefront-not-found";
import { StorefrontResults } from "@/components/storefront/storefront-results";
import { PendingCouponBanner } from "@/components/storefront/pending-coupon-banner";
import { StorefrontShell } from "@/components/storefront/storefront-shell";
import { StorefrontUnavailable } from "@/components/storefront/storefront-unavailable";
import { getCart } from "@/features/cart/data";
import { normalizeListingParams, parsePage, singlePage } from "@/features/storefront/listing-page";
import { parseSortOrder } from "@/features/storefront/listing-sort";
import { getStorefrontBanners } from "@/features/storefront/banners";
import { getStorefrontCategories, getStorefrontCollections, hasStorefrontPromotions, getStorefrontListing, getStorefrontSuggestedProducts, withSecondImages } from "@/features/storefront/catalog";
import { getStorefrontPromotions } from "@/features/storefront/promotions";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { isFilteredListing } from "@/features/storefront/results-view";
import { isBuyerOrdersEnabled } from "@/features/buyer-orders/availability";
import { storefrontStoreFromTenant, unconfiguredStorefrontStore } from "@/features/storefront/store-identity";
import { usesSecondPhoto } from "@/features/storefront/templates/model-style";
import { getStorefrontHomeComponent, resolveStorefrontTemplate } from "@/features/storefront/templates/registry";
import { ownDomainRedirectUrl } from "@/features/storefront/own-domain";
import { getPublicEnv } from "@/lib/env";

/**
 * Etapa 6 — cache/revalidação (arquitetura §17): era 60s de ISR. Etapa 9:
 * o contador do carrinho no header depende de `cookies()` (via
 * `getCart`), que o Next trata como API dinâmica sempre — a rota inteira
 * deixa de ser elegível a ISR a partir de agora (evolução documentada no
 * relatório da Etapa 9; a nuance anterior, sobre `searchParams`, fica
 * subsumida por esta).
 */
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const resolution = await resolveStorefrontTenant(slug);
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const canonical = `${NEXT_PUBLIC_SITE_URL}/loja/${slug}`;

  if (resolution.status === "not_found") {
    return { title: "Esta loja não está disponível", robots: { index: false, follow: false } };
  }

  // JON-17 — Dia 10+ de carência: bloqueia a loja pública inteira.
  if (resolution.status === "billing_blocked") {
    return { title: "Esta loja não está disponível", robots: { index: false, follow: false } };
  }

  if (resolution.status === "not_configured") {
    return {
      title: resolution.name,
      robots: { index: false, follow: false },
      alternates: { canonical },
    };
  }

  const { tenant } = resolution;
  const description = tenant.description ?? `Loja online de ${tenant.name}.`;

  return {
    title: `${tenant.name} · Loja online`,
    description,
    alternates: { canonical },
    openGraph: {
      title: tenant.name,
      description,
      url: canonical,
      type: "website",
    },
  };
}

function queryFrom(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, item);
  }
  return query;
}

export default async function StorefrontPage({ params, searchParams }: PageProps) {
  const { slug } = await params;
  const { categoria, q, ordem, pagina, todos } = normalizeListingParams(await searchParams);
  const sortOrder = parseSortOrder(ordem);
  const page = parsePage(pagina);
  const resolution = await resolveStorefrontTenant(slug);

  if (resolution.status === "not_found") {
    return <StorefrontNotFound />;
  }

  // JON-17 — Dia 10+ de carência: bloqueia a loja pública inteira.
  if (resolution.status === "billing_blocked") {
    return <StorefrontUnavailable />;
  }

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

  // Parte H — domínio próprio no ar: quem abre o endereço da Only Seller é levado para ele (início e produto, nunca o checkout).
  const ownDomainUrl = await ownDomainRedirectUrl(tenant.id, tenant.slug, "/", queryFrom(await searchParams));
  if (ownDomainUrl) redirect(ownDomainUrl);

  // JON-222 visual 4 — com busca ou categoria, só os resultados: sem destaque, banner nem ofertas (nem as consultas deles).
  if (isFilteredListing({ categoria, q, todos })) {
    const [categories, cart] = await Promise.all([getStorefrontCategories(tenant.id), getCart(tenant.slug)]);
    // Categoria pelo slug entre as ativas; slug desconhecido = lista vazia (null), sem consultar produtos.
    const categoryId = categoria ? (categories.find((c) => c.slug === categoria)?.id ?? null) : undefined;
    const { products: listed, ...listing } = await getStorefrontListing(tenant.id, { categoryId, searchQuery: q, sortOrder, page });
    const products = usesSecondPhoto(tenant.storefront_template) ? await withSecondImages(tenant.id, listed) : listed;
    const suggestions = products.length === 0 ? await getStorefrontSuggestedProducts(tenant.id) : [];
    return (
      <StorefrontShell cartCount={cart.itemCount} notice={<PendingCouponBanner cartCount={cart.itemCount} storeSlug={tenant.slug} />} searchQuery={q} store={storefrontStoreFromTenant(tenant, categories.length > 0, await hasStorefrontPromotions(tenant.id), { myOrders: isBuyerOrdersEnabled() })}>
        <StorefrontResults
          activeCategorySlug={categoria}
          categories={categories}
          allProducts={todos === "1"}
          listing={listing}
          products={products}
          searchQuery={q}
          sortOrder={sortOrder}
          storeSlug={tenant.slug}
          suggestions={suggestions}
          template={resolveStorefrontTemplate(tenant.storefront_template)}
        />
      </StorefrontShell>
    );
  }

  // Beleza mostra coleções (até 8 por categoria, contadas no banco) em vez da lista paginada.
  const withCollections = resolveStorefrontTemplate(tenant.storefront_template) === "beleza";
  const [categories, { products: listed, ...listing }, promotions, banners, cart] = await Promise.all([
    getStorefrontCategories(tenant.id),
    withCollections ? { products: [], ...singlePage(0) } : getStorefrontListing(tenant.id, { sortOrder, page }),
    getStorefrontPromotions(tenant.id),
    getStorefrontBanners(tenant.id),
    getCart(tenant.slug),
  ]);
  // JON-266 C — Moda e Editorial mostram a segunda foto ao passar o mouse: uma consulta só para a página inteira.
  const products = usesSecondPhoto(tenant.storefront_template) ? await withSecondImages(tenant.id, listed) : listed;
  const collections = withCollections ? await getStorefrontCollections(tenant.id, categories) : undefined;
  const store = storefrontStoreFromTenant(tenant, categories.length > 0, promotions.length > 0, { myOrders: isBuyerOrdersEnabled() });

  // Sprint 1 — Fase B2 §3: a Home nunca sabe QUAL template está ativo por
  // um `if` espalhado pela página — o registry decide, esta página só
  // resolve os dados (uma vez, iguais para os 5) e entrega para quem foi
  // escolhido em `tenants.storefront_template`.
  const StorefrontHome = getStorefrontHomeComponent(tenant.storefront_template);

  return (
    <StorefrontShell cartCount={cart.itemCount} notice={<PendingCouponBanner cartCount={cart.itemCount} storeSlug={tenant.slug} />} searchQuery={q} store={store}>
      {/* Sem produtos/categorias: cada template já mostra seu próprio estado vazio, consistente com a própria cor/tipografia — nunca o StorefrontEmptyState genérico (tokens escuros do app), que quebraria visualmente os 4 templates de fundo claro. */}
      {/* eslint-disable-next-line react-hooks/static-components -- falso positivo: Server Component sem hooks; `StorefrontHome` é sempre uma das 5 referências já existentes no mapa estático de registry.ts, nunca uma definição nova por render. */}
      <StorefrontHome
        banners={banners}
        categories={categories}
        collections={collections}
        listing={withCollections ? undefined : listing}
        products={products}
        promotions={promotions}
        sortOrder={sortOrder}
        tenant={tenant}
      />
    </StorefrontShell>
  );
}
