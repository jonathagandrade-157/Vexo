import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CHANNELS_INTRO } from "@/features/sales-channels/channel-copy";
import { StockSyncPanel } from "@/components/painel/channel-stock/stock-sync-panel";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { SalesChannelCard, type SalesChannelCardProps } from "@/components/painel/sales-channel-card";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { countStockAttention, getStockPublishView, listStockActivations, listStockDivergences } from "@/features/sales-channels/stock-data";
import { countChannelListings, listSalesChannelConnections, type SalesChannelConnectionView } from "@/features/sales-channels/data";
import { describeSalesChannelError, salesChannelSchema } from "@/features/sales-channels/schema";
import { maskAccountId } from "@/features/shipping-connections/mask";
import { getSalesChannelConfiguration } from "@/lib/env";
import { isStockPublishEnabled } from "@/lib/sales-channels/stock-publish";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Canais de venda — Only Seller" };
// A sincronização manual roda dentro da Server Action desta página.
export const maxDuration = 60;

interface PageProps {
  searchParams: Promise<{ error?: string; connected?: string; channel?: string }>;
}

function cardConnection(c: SalesChannelConnectionView | null): SalesChannelCardProps["connection"] {
  if (!c) return null;
  return {
    status: c.status,
    accountName: c.externalAccountName,
    maskedAccountId: maskAccountId(c.externalAccountId),
    connectedAt: c.connectedAt,
    syncStatus: c.syncStatus,
    lastSyncStartedAt: c.lastSyncStartedAt,
    lastSuccessfulSyncAt: c.lastSuccessfulSyncAt,
    lastSyncErrorCode: c.lastSyncErrorCode,
  };
}

export default async function CanaisPage({ searchParams }: PageProps) {
  const { error, connected, channel: errorChannelParam } = await searchParams;
  const errorChannel = salesChannelSchema.safeParse(errorChannelParam);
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
        <h1 className="font-headline text-headline-md text-on-surface">Canais de venda</h1>
        <PanelEmptyState description="Sua função não tem acesso aos canais de venda." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  const configuration = getSalesChannelConfiguration();
  const connections = await listSalesChannelConnections(tenant.id);
  const ml = connections.find((c) => c.channel === "mercadolivre") ?? null;
  const shopee = connections.find((c) => c.channel === "shopee") ?? null;
  const tiktok = connections.find((c) => c.channel === "tiktokshop") ?? null;
  const activeConnections = [ml, shopee, tiktok].filter((c): c is SalesChannelConnectionView => c !== null && c.status !== "disconnected");
  const stockPanels = await Promise.all(
    activeConnections.map(async (c) => {
      const [activations, attention, publish, divergences] = await Promise.all([
        listStockActivations(c.id),
        countStockAttention(tenant.id, c.id),
        getStockPublishView(tenant.id, c.id),
        listStockDivergences(tenant.id, c.id),
      ]);
      return { connection: c, activations, attention, publish, divergences };
    }),
  );
  const shopeeListings = shopee && shopee.status !== "disconnected" ? await countChannelListings(shopee.id) : 0;
  const stockSendFor = (c: SalesChannelConnectionView | null): SalesChannelCardProps["stockSend"] => {
    const panel = c ? stockPanels.find((p) => p.connection.id === c.id) : undefined;
    return panel ? { optionEnabled: panel.publish.enabled, available: isStockPublishEnabled() } : null;
  };
  const tiktokListings = tiktok && tiktok.status !== "disconnected" ? await countChannelListings(tiktok.id) : 0;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Canais de venda</h1>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            {CHANNELS_INTRO}
          </p>
        </div>
        <Link
          className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/pedidos?canal=marketplaces"
        >
          Ver pedidos dos canais
        </Link>
      </div>
      <ModuleTabs active="contas" set="marketplaces" />

      {connected === "mercadolivre" ? (
        <p className="rounded-lg border border-success/30 bg-success-bg p-3 font-body text-body-sm text-success" role="status">
          Conta do Mercado Livre conectada. Use &quot;Sincronizar agora&quot; para importar os pedidos dos últimos 30 dias.
        </p>
      ) : connected === "tiktokshop" ? (
        <p className="rounded-lg border border-success/30 bg-success-bg p-3 font-body text-body-sm text-success" role="status">
          Loja do TikTok Shop conectada. Use &quot;Sincronizar agora&quot; para importar os pedidos dos últimos 30 dias e &quot;Ler anúncios&quot; para
          vincular o catálogo antes das vendas.
        </p>
      ) : connected === "shopee" ? (
        <p className="rounded-lg border border-success/30 bg-success-bg p-3 font-body text-body-sm text-success" role="status">
          Loja Shopee conectada. Use &quot;Sincronizar agora&quot; para importar os pedidos dos últimos 30 dias e &quot;Ler anúncios&quot; para vincular o
          catálogo antes das vendas.
        </p>
      ) : null}
      {error ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 p-3 font-body text-body-sm text-error" role="alert">
          {describeSalesChannelError(error, errorChannel.success ? errorChannel.data : "mercadolivre") || "Não foi possível conectar a conta."}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SalesChannelCard
          canManage={Boolean(canManage)}
          channel="mercadolivre"
          configured={configuration.mercadolivre}
          connection={cardConnection(ml)}
          stockSend={stockSendFor(ml)}
        />
        <SalesChannelCard
          canManage={Boolean(canManage)}
          catalog={
            shopee && shopee.status !== "disconnected"
              ? { syncedAt: shopee.catalogSyncedAt, listings: shopeeListings, errorCode: shopee.catalogErrorCode }
              : null
          }
          channel="shopee"
          configured={configuration.shopee}
          connection={cardConnection(shopee)}
          stockSend={stockSendFor(shopee)}
        />
        <SalesChannelCard
          canManage={Boolean(canManage)}
          catalog={
            tiktok && tiktok.status !== "disconnected"
              ? { syncedAt: tiktok.catalogSyncedAt, listings: tiktokListings, errorCode: tiktok.catalogErrorCode }
              : null
          }
          channel="tiktokshop"
          configured={configuration.tiktokshop}
          connection={cardConnection(tiktok)}
          stockSend={stockSendFor(tiktok)}
        />
      </div>

      {stockPanels.map(({ connection, activations, attention, publish, divergences }) => (
        <StockSyncPanel
          activations={activations}
          attention={attention}
          canManage={Boolean(canManage)}
          channel={connection.channel}
          connected={connection.status === "connected"}
          connectionId={connection.id}
          key={connection.id}
          divergences={divergences}
          publish={publish}
          publishAvailable={isStockPublishEnabled()}
        />
      ))}
    </div>
  );
}
