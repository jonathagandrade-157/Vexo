import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { LineLinker } from "@/components/painel/channel-stock/line-linker";
import { ImportFollowToggle, ListingImport, PublishNewListingsToggle } from "@/components/painel/channel-stock/listing-import";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listSalesChannelConnections } from "@/features/sales-channels/data";
import { describeImportReason } from "@/features/sales-channels/import-schema";
import {
  getPublishNewListings,
  LISTING_FILTERS,
  LISTING_PAGE_SIZE,
  listChannelListings,
  listListingImports,
  type ListingFilter,
} from "@/features/sales-channels/listing-data";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Anúncios dos canais — Only Seller" };

const BASE_PATH = "/painel/canais/anuncios";
/** Canais com leitura de catálogo implementada. */
const CATALOG_CHANNELS = ["shopee", "tiktokshop"] as const;
type CatalogChannel = (typeof CATALOG_CHANNELS)[number];

const FILTER_LABELS: Record<ListingFilter, string> = {
  all: "Todos",
  unlinked: "Sem vínculo",
  linked: "Vinculados",
};

const ITEM_STATUS_LABELS: Record<string, string> = {
  NORMAL: "Ativo",
  UNLIST: "Inativo",
  BANNED: "Bloqueado",
  REVIEWING: "Em análise",
  SELLER_DELETE: "Excluído pelo vendedor",
  SHOPEE_DELETE: "Excluído pela Shopee",
  MODEL_NORMAL: "Variação ativa",
  MODEL_UNAVAILABLE: "Variação indisponível",
  ACTIVATE: "Ativo",
  DRAFT: "Rascunho",
  PENDING: "Em análise",
  FAILED: "Reprovado",
  SELLER_DEACTIVATED: "Desativado pelo vendedor",
  PLATFORM_DEACTIVATED: "Desativado pelo TikTok",
  FREEZE: "Congelado",
  DELETED: "Excluído",
};

const IMPORT_STATUS_LABELS = { imported: "Publicado na loja", linked: "Vinculado a produto da loja", review: "Precisa de revisão" } as const;

interface PageProps {
  searchParams: Promise<{ channel?: string; filter?: string; q?: string; page?: string }>;
}

function buildHref(params: { channel: CatalogChannel; filter: ListingFilter; q: string; page: number }): string {
  const search = new URLSearchParams({ channel: params.channel });
  if (params.filter !== "all") search.set("filter", params.filter);
  if (params.q) search.set("q", params.q);
  if (params.page > 1) search.set("page", String(params.page));
  return `${BASE_PATH}?${search.toString()}`;
}

/**
 * Catálogo de anúncios lido do canal (somente leitura) com o vínculo de
 * cada anúncio/variação ao catálogo do VEXO. Vincular aqui vale para as
 * próximas vendas e reprocessa os pedidos que estavam esperando vínculo.
 */
export default async function AnunciosDosCanaisPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "sales_channels.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "sales_channels.manage" }),
  ]);
  if (!canView) {
    return (
      <div className="flex flex-col gap-8">
        <h1 className="font-headline text-headline-md text-on-surface">Anúncios dos canais</h1>
        <PanelEmptyState description="Sua função não tem acesso aos canais de venda." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  const channel: CatalogChannel = (CATALOG_CHANNELS as readonly string[]).includes(params.channel ?? "") ? (params.channel as CatalogChannel) : "shopee";
  const filter: ListingFilter = (LISTING_FILTERS as readonly string[]).includes(params.filter ?? "") ? (params.filter as ListingFilter) : "all";
  const q = (params.q ?? "").trim().slice(0, 100);
  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);

  const [connections, { listings, total }] = await Promise.all([
    listSalesChannelConnections(tenant.id),
    listChannelListings({ tenantId: tenant.id, channel, filter, query: q, page }),
  ]);
  const connection = connections.find((c) => c.channel === channel && c.status !== "disconnected") ?? null;
  const [imports, publishNew] = connection
    ? await Promise.all([listListingImports(tenant.id, connection.id), getPublishNewListings(connection.id)])
    : [[], false];
  const seenItems = new Set<string>();
  const pageCount = Math.max(1, Math.ceil(total / LISTING_PAGE_SIZE));
  const label = CHANNEL_LABELS[channel];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Anúncios — {label}</h1>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            Publique o anúncio na sua loja Only Seller ou vincule cada variação a um produto que já existe, antes mesmo da primeira venda. O estoque mostrado é
            o do {label}, só para conferência. A Only Seller não altera título, descrição nem preço do anúncio no canal.
          </p>
        </div>
        <Link
          className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/canais"
        >
          Gerenciar canais
        </Link>
      </div>
      <ModuleTabs active="anuncios" set="marketplaces" />

      <nav aria-label="Canal" className="flex gap-2">
        {CATALOG_CHANNELS.map((c) => (
          <Link
            aria-current={c === channel ? "page" : undefined}
            className={`rounded-full border px-4 py-1.5 font-label text-label-sm ${
              c === channel ? "border-primary bg-primary/10 text-on-surface" : "border-outline-variant/50 text-on-surface-variant hover:border-primary/50"
            }`}
            href={buildHref({ channel: c, filter: "all", q: "", page: 1 })}
            key={c}
          >
            {CHANNEL_LABELS[c]}
          </Link>
        ))}
      </nav>

      {connection && canManage ? (
        <section className="flex flex-col gap-3 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" data-testid="store-publication">
          <h2 className="font-label text-label-lg text-on-surface">Na sua loja</h2>
          <PublishNewListingsToggle channelLabel={label} connectionId={connection.id} enabled={publishNew} />
          {imports.length > 0 ? (
            <ul className="flex flex-col divide-y divide-surface-container-highest">
              {imports.map((imp) => (
                <li className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between" data-testid="listing-import-row" key={imp.id}>
                  <div className="min-w-0">
                    <p className="truncate font-label text-label-md text-on-surface">{imp.productName ?? imp.title ?? `Anúncio ${imp.externalItemId}`}</p>
                    <p className={`font-body text-body-sm ${imp.status === "review" ? "text-warning" : "text-on-surface-variant"}`}>
                      {IMPORT_STATUS_LABELS[imp.status]}
                      {imp.source === "auto" ? " · automático" : imp.byName ? ` · por ${imp.byName}` : ""}
                      {imp.productStatus === "inactive" ? (imp.pausedByChannel ? " · fora da loja: anúncio pausado no canal" : " · produto inativo") : ""}
                      {imp.status === "review" ? ` — ${describeImportReason(imp.reason)}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col gap-1 sm:items-end">
                    {imp.productSlug && imp.status !== "review" ? (
                      <Link
                        className="font-label text-label-sm text-primary underline-offset-4 hover:underline"
                        href={`/loja/${tenant.slug}/produto/${imp.productSlug}`}
                        target="_blank"
                      >
                        Ver na minha loja ↗
                      </Link>
                    ) : null}
                    {imp.status !== "review" ? <ImportFollowToggle follow={imp.followChannelStatus} importId={imp.id} /> : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="font-body text-body-sm text-on-surface-variant">Nenhum anúncio do {label} publicado na loja ainda.</p>
          )}
        </section>
      ) : null}

      <form className="flex flex-col gap-3 sm:flex-row sm:items-end" method="GET">
        <input name="channel" type="hidden" value={channel} />
        <div className="sm:w-52">
          <label className="mb-1.5 block font-label text-label-md text-on-surface-variant" htmlFor="filter">
            Vínculo
          </label>
          <select
            className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
            defaultValue={filter}
            id="filter"
            name="filter"
          >
            {LISTING_FILTERS.map((f) => (
              <option key={f} value={f}>
                {FILTER_LABELS[f]}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:w-72">
          <label className="mb-1.5 block font-label text-label-md text-on-surface-variant" htmlFor="q">
            Buscar
          </label>
          <input
            className="field-focus w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
            defaultValue={q}
            id="q"
            name="q"
            placeholder="Título ou SKU"
            type="search"
          />
        </div>
        <button
          className="w-fit rounded-lg bg-primary-container px-5 py-2.5 font-label text-label-md text-on-primary-container transition-colors hover:bg-primary-container/90"
          type="submit"
        >
          Filtrar
        </button>
      </form>

      <p className="font-body text-body-sm text-on-surface-variant" role="status">
        {total === 0 ? "Nenhum anúncio encontrado." : `${total} anúncio(s) ou variação(ões) encontrado(s).`}
      </p>

      {listings.length === 0 ? (
        <PanelEmptyState
          description={
            !connection
              ? `Conecte a loja ${label} em Canais de venda para ler os anúncios.`
              : filter !== "all" || q
                ? "Nenhum anúncio corresponde aos filtros atuais."
                : `Use "Ler anúncios" no card do ${label} para trazer o catálogo da loja.`
          }
          icon={connection ? "inventory_2" : "link_off"}
          title={connection ? "Nenhum anúncio lido" : "Loja não conectada"}
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {listings.map((listing) => {
            const sku = listing.variationSku ?? listing.itemSku;
            const firstOfItem = !seenItems.has(listing.externalItemId);
            seenItems.add(listing.externalItemId);
            const status = listing.variationStatus ?? listing.itemStatus;
            return (
              <li
                className="flex flex-col gap-3 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4"
                data-testid="channel-listing"
                key={listing.id}
              >
                <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                  <div className="min-w-0">
                    <p className="break-words font-label text-label-md text-on-surface">{listing.title}</p>
                    {listing.variationLabel ? <p className="font-body text-body-sm text-on-surface">{listing.variationLabel}</p> : null}
                    <p className="break-words font-body text-body-sm text-on-surface-variant">
                      {[
                        sku ? `SKU ${sku}` : "Sem SKU",
                        `Anúncio ${listing.externalItemId}`,
                        listing.externalVariationId ? `Variação ${listing.externalVariationId}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <p className="shrink-0 font-body text-body-sm text-on-surface-variant sm:text-right">
                    {status ? (ITEM_STATUS_LABELS[status] ?? status) : "—"}
                    {listing.channelStock !== null ? ` · Estoque no ${label}: ${listing.channelStock}` : ""}
                  </p>
                </div>
                <p className={`font-body text-body-sm ${listing.link ? "text-success" : "text-warning"}`}>
                  {listing.link
                    ? `Vinculado a ${listing.link.productName ?? "produto"}${listing.link.variantLabel ? ` — ${listing.link.variantLabel}` : ""}${
                        listing.link.byName ? ` (por ${listing.link.byName})` : ""
                      }`
                    : "Sem vínculo com o catálogo da Only Seller."}
                </p>
                {canManage && connection && firstOfItem && !listing.link ? (
                  <ListingImport channelLabel={label} connectionId={connection.id} itemId={listing.externalItemId} storeSlug={tenant.slug} />
                ) : null}
                {canManage ? (
                  <LineLinker hasLink={listing.link !== null} lineTitle={listing.title} listingId={listing.id} sellerSku={sku} />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      {pageCount > 1 ? (
        <div className="flex items-center justify-between gap-3">
          <Link
            aria-disabled={page <= 1}
            className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant ${page <= 1 ? "pointer-events-none opacity-40" : "hover:border-primary/50"}`}
            href={buildHref({ channel, filter, q, page: page - 1 })}
          >
            ← Anterior
          </Link>
          <span className="font-body text-body-sm text-on-surface-variant">
            Página {page} de {pageCount}
          </span>
          <Link
            aria-disabled={page >= pageCount}
            className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant ${
              page >= pageCount ? "pointer-events-none opacity-40" : "hover:border-primary/50"
            }`}
            href={buildHref({ channel, filter, q, page: page + 1 })}
          >
            Próxima →
          </Link>
        </div>
      ) : null}
    </div>
  );
}
