import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { StockSyncPanel } from "@/components/painel/channel-stock/stock-sync-panel";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { SalesChannelCard, type SalesChannelCardProps } from "@/components/painel/sales-channel-card";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { countStockAttention, listStockActivations } from "@/features/sales-channels/stock-data";
import { countChannelListings, listSalesChannelConnections, type SalesChannelConnectionView } from "@/features/sales-channels/data";
import { describeSalesChannelError, salesChannelSchema } from "@/features/sales-channels/schema";
import { maskAccountId } from "@/features/shipping-connections/mask";
import { getSalesChannelConfiguration } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Canais de venda — VEXO" };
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

function PreparedChannelCard({ name, configured, requirements }: { name: string; configured: boolean; requirements: string[] }) {
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-outline-variant/20 bg-surface-container-low p-6">
      <div className="flex items-center gap-3">
        <span className="material-symbols-outlined text-2xl text-on-surface-variant">storefront</span>
        <div>
          <p className="font-label text-label-md text-on-surface">{name}</p>
          <p className="flex items-center gap-1.5 font-body text-body-sm text-on-surface-variant">
            <span className="h-1.5 w-1.5 rounded-full bg-on-surface-variant" />
            Em preparação
          </p>
        </div>
      </div>
      <p className="font-body text-body-sm text-on-surface-variant">
        A conexão ainda não está disponível. {configured ? "As credenciais do aplicativo já estão cadastradas neste ambiente; " : ""}
        Falta concluir:
      </p>
      <ul className="list-disc pl-5 font-body text-body-sm text-on-surface-variant">
        {requirements.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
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
  const activeConnections = [ml, shopee].filter((c): c is SalesChannelConnectionView => c !== null && c.status !== "disconnected");
  const stockPanels = await Promise.all(
    activeConnections.map(async (c) => {
      const [activations, attention] = await Promise.all([listStockActivations(c.id), countStockAttention(tenant.id, c.id)]);
      return { connection: c, activations, attention };
    }),
  );
  const shopeeListings = shopee && shopee.status !== "disconnected" ? await countChannelListings(shopee.id) : 0;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Canais de venda</h1>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            Conecte suas contas de marketplace e acompanhe os pedidos em um só lugar. A VEXO só lê pedidos dos marketplaces; nada é enviado a eles.
          </p>
        </div>
        <Link
          className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/canais/pedidos"
        >
          Ver pedidos dos canais
        </Link>
      </div>

      {connected === "mercadolivre" ? (
        <p className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-3 font-body text-body-sm text-emerald-300" role="status">
          Conta do Mercado Livre conectada. Use &quot;Sincronizar agora&quot; para importar os pedidos dos últimos 30 dias.
        </p>
      ) : connected === "shopee" ? (
        <p className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-3 font-body text-body-sm text-emerald-300" role="status">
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
        />
        <PreparedChannelCard
          configured={configuration.tiktokshop}
          name="TikTok Shop"
          requirements={[
            "Aplicativo de parceiro com o escopo de leitura de pedidos (seller.order.info) aprovado",
            "Confirmação dos endpoints de busca de pedidos e de lojas autorizadas",
            "Teste com loja de desenvolvimento do Seller Center",
          ]}
        />
      </div>

      {stockPanels.map(({ connection, activations, attention }) => (
        <StockSyncPanel
          activations={activations}
          attention={attention}
          canManage={Boolean(canManage)}
          channel={connection.channel}
          connected={connection.status === "connected"}
          connectionId={connection.id}
          key={connection.id}
        />
      ))}
    </div>
  );
}
