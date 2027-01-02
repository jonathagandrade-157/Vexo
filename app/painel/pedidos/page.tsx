import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ChannelOrdersView } from "@/components/painel/orders/channel-orders-view";
import { SiteOrdersView } from "@/components/painel/orders/site-orders-view";
import { UnifiedOrdersView } from "@/components/painel/orders/unified-orders-view";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { TabsNav } from "@/components/painel/tabs-nav";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { isDeliveryRouteEnabled } from "@/features/shipping/delivery-route-data";
import { getScopeCounts, listUnifiedOrders, parseOrderStatus, type UnifiedOrdersAccess } from "@/features/orders/unified-orders";
import {
  canOpenOrders,
  firstAvailableScope,
  ORDER_SCOPE_LABELS,
  resolveOrderScope,
  visibleScopes,
} from "@/features/orders/unified-orders-logic";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Pedidos" };

interface PageProps {
  searchParams: Promise<{
    canal?: string;
    q?: string;
    status?: string;
    origin?: string;
    payment?: string;
    period?: string;
    alerta?: string;
    page?: string;
    channel?: string;
    stock?: string;
  }>;
}

/**
 * Pedidos de todos os canais num lugar só (JON-266 F). A aba escolhe a visão:
 * Todos e Balcão usam a tabela única; Site mantém a lista do checkout e do WhatsApp com todos os filtros que já
 * existiam; Marketplaces mantém a lista dos canais com a saúde das contas. Cada fonte só aparece para quem tem a
 * permissão dela (`orders.view`, `pos.operate`, `sales_channels.view`), e o lucro, a nota e a etiqueta seguem a
 * permissão de cada tela de origem. `/painel/canais/pedidos` redireciona para cá.
 */
export default async function PedidosPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const can = async (key: string) => {
    const { data } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: key });
    return data === true;
  };
  const [site, balcao, marketplaces, margin, fiscal, fulfillment] = await Promise.all([
    can("orders.view"),
    can("pos.operate"),
    can("sales_channels.view"),
    can("margin.view"),
    can("fiscal.view"),
    can("fulfillment.operate"),
  ]);
  const access: UnifiedOrdersAccess = { site, balcao, marketplaces, margin, fiscal, fulfillment };

  if (!canOpenOrders(access)) {
    return (
      <div className="flex flex-col gap-8">
        <h1 className="font-headline text-headline-md text-on-surface">Pedidos</h1>
        <PanelEmptyState description="Sua função não tem acesso à visualização de pedidos." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  // Link antigo com filtro que só existe no pedido do site (origem, pagamento, alerta, período ou lista de situações) abre a aba Site.
  const siteOnly = Boolean(params.origin || params.payment || params.alerta || params.period || params.status?.includes(","));
  const requested = resolveOrderScope(params.canal, siteOnly);
  const scopes = visibleScopes(access);
  const scope = scopes.includes(requested) ? requested : firstAvailableScope(access);

  const [counts, routeEnabled] = await Promise.all([getScopeCounts(tenant.id, access), site ? isDeliveryRouteEnabled(tenant.id) : Promise.resolve(false)]);
  const tabs = scopes.map((key) => ({
    key,
    label: ORDER_SCOPE_LABELS[key],
    href: `/painel/pedidos?canal=${key}`,
    count: counts[key] ?? undefined,
  }));

  const page = Number.isInteger(Number(params.page)) && Number(params.page) > 0 ? Number(params.page) : 1;

  let body;
  if (scope === "site") {
    body = <SiteOrdersView params={params} tenantId={tenant.id} />;
  } else if (scope === "marketplaces") {
    body = <ChannelOrdersView params={params} tenantId={tenant.id} />;
  } else {
    const filters = { q: params.q?.trim() || undefined, status: parseOrderStatus(params.status) };
    const result = await listUnifiedOrders(tenant.id, { scope, ...filters, page }, access);
    body = <UnifiedOrdersView access={access} filters={filters} page={page} result={result} scope={scope} />;
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <h1 className="font-headline text-headline-md text-on-surface">Pedidos</h1>
        <div className="flex flex-wrap gap-3">
          {routeEnabled ? (
            <Link className="rounded-button border border-line px-5 py-2.5 font-label text-label-md text-fg transition-colors hover:border-fg-muted" data-testid="delivery-route-link" href="/painel/pedidos/entregas">
              Entrega própria de hoje
            </Link>
          ) : null}
          {balcao ? (
            <Link className="os-press rounded-button bg-accent px-5 py-2.5 font-label text-label-md text-on-accent transition-colors hover:bg-accent-hover" href="/painel/pdv">
              Nova venda no balcão
            </Link>
          ) : null}
          {marketplaces ? (
            <Link className="rounded-button border border-line px-5 py-2.5 font-label text-label-md text-fg transition-colors hover:border-fg-muted" href="/painel/canais">
              Gerenciar canais
            </Link>
          ) : null}
        </div>
      </div>
      {tabs.length > 1 ? <TabsNav active={scope} label="Canais de venda" tabs={tabs} /> : null}
      {body}
    </div>
  );
}
