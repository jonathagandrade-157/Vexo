import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { StockBadge } from "@/components/painel/channel-stock/stock-badge";
import { LiveRefresh } from "@/components/painel/live-refresh";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatPrice } from "@/features/products/format-price";
import {
  CHANNEL_ORDER_PERIOD_LABELS,
  CHANNEL_ORDER_PERIODS,
  listChannelOrders,
  listSalesChannelConnections,
  parseChannelOrderFilters,
  type ChannelOrderFilters,
  type ChannelOrderView,
  type SalesChannelConnectionView,
} from "@/features/sales-channels/data";
import { CHANNEL_LABELS, describeSalesChannelError, VEXO_STATUS_LABELS } from "@/features/sales-channels/schema";
import { MERCADO_LIVRE_STATUS_LABELS } from "@/lib/sales-channels/mercadolivre/mapper";
import { SHOPEE_STATUS_LABELS } from "@/lib/sales-channels/shopee/mapper";
import { SALES_CHANNELS, VEXO_ORDER_STATUSES, type VexoOrderStatus } from "@/lib/sales-channels/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Pedidos dos canais — VEXO" };

interface PageProps {
  searchParams: Promise<{ channel?: string; status?: string; period?: string; stock?: string; page?: string }>;
}

const BASE_PATH = "/painel/canais/pedidos";
const selectClass =
  "input-focus-glow w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none";

const STATUS_STYLES: Record<VexoOrderStatus, string> = {
  PENDING: "bg-surface-container-highest text-on-surface-variant",
  PAID: "bg-primary/10 text-primary",
  PREPARING: "bg-amber-500/10 text-amber-400",
  SHIPPED: "bg-blue-500/10 text-blue-400",
  DELIVERED: "bg-emerald-500/10 text-emerald-400",
  CANCELLED: "bg-error-container/20 text-error",
};

function buildHref(filters: Partial<ChannelOrderFilters>): string {
  const params = new URLSearchParams();
  if (filters.channel) params.set("channel", filters.channel);
  if (filters.status) params.set("status", filters.status);
  if (filters.period) params.set("period", filters.period);
  if (filters.stock) params.set("stock", filters.stock);
  if (filters.page && filters.page > 1) params.set("page", String(filters.page));
  const qs = params.toString();
  return qs ? `${BASE_PATH}?${qs}` : BASE_PATH;
}

function externalStatusLabel(order: ChannelOrderView): string {
  if (order.channel === "mercadolivre") return MERCADO_LIVRE_STATUS_LABELS[order.externalStatus] ?? order.externalStatus;
  if (order.channel === "shopee") return SHOPEE_STATUS_LABELS[order.externalStatus] ?? order.externalStatus;
  return order.externalStatus;
}

/** Status do VEXO (quando há correspondência) + status original do marketplace, sempre visível. */
function StatusCell({ order }: { order: ChannelOrderView }) {
  return (
    <div className="flex flex-col items-start gap-1">
      {order.vexoStatus ? (
        <span className={`inline-flex items-center rounded-full px-2 py-1 font-label text-label-sm uppercase ${STATUS_STYLES[order.vexoStatus]}`}>
          {VEXO_STATUS_LABELS[order.vexoStatus]}
        </span>
      ) : (
        <span className="inline-flex items-center rounded-full border border-outline-variant/50 px-2 py-1 font-label text-label-sm uppercase text-on-surface-variant">
          Sem correspondência
        </span>
      )}
      <span className="font-body text-body-sm text-on-surface-variant" title={order.externalStatus}>
        {CHANNEL_LABELS[order.channel]}: {externalStatusLabel(order)}
      </span>
    </div>
  );
}

function itemsSummary(order: ChannelOrderView): string {
  const first = order.items[0];
  if (!first) return "—";
  const label = `${first.quantity}× ${first.title}${first.variationLabel ? ` (${first.variationLabel})` : ""}`;
  return order.items.length > 1 ? `${label} + ${order.items.length - 1} item(ns)` : label;
}

function amount(order: ChannelOrderView): string {
  if (order.totalAmount === null) return "—";
  if (order.currency && order.currency !== "BRL") return `${order.currency} ${order.totalAmount.toFixed(2)}`;
  return formatPrice(order.totalAmount);
}

/** Situação de cada conta: diferencia "sem pedidos" de "sincronização falhou". */
function ConnectionHealth({ connections }: { connections: SalesChannelConnectionView[] }) {
  const active = connections.filter((c) => c.status !== "disconnected");
  if (active.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2">
      {active.map((c) => {
        const failed = c.status === "needs_reconnection" || c.syncStatus === "failed";
        const partial = c.syncStatus === "partial";
        const tone = failed
          ? "border-error/30 bg-error-container/10 text-error"
          : partial || c.syncStatus === "never"
            ? "border-amber-400/30 bg-amber-500/10 text-amber-300"
            : "border-outline-variant/30 bg-surface-container-low text-on-surface-variant";
        const message = failed
          ? describeSalesChannelError(c.status === "needs_reconnection" ? (c.lastSyncErrorCode ?? "needs_reconnection") : c.lastSyncErrorCode, c.channel)
          : partial
            ? describeSalesChannelError(c.lastSyncErrorCode ?? "time_budget_exceeded", c.channel)
            : c.syncStatus === "never"
              ? "Ainda não sincronizado. Os pedidos aparecem depois da primeira sincronização."
              : c.lastSuccessfulSyncAt
                ? `Sincronizado em ${new Date(c.lastSuccessfulSyncAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}.`
                : "Sincronizando…";
        return (
          <li className={`flex flex-col gap-1 rounded-lg border p-3 font-body text-body-sm sm:flex-row sm:items-center sm:justify-between ${tone}`} key={c.id}>
            <span className="font-label text-label-md">
              {CHANNEL_LABELS[c.channel]} · {c.externalAccountName ?? "conta conectada"}
            </span>
            <span>{message}</span>
          </li>
        );
      })}
    </ul>
  );
}

export default async function PedidosDosCanaisPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const { data: canView } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "sales_channels.view" });
  if (!canView) {
    return (
      <div className="flex flex-col gap-8">
        <h1 className="font-headline text-headline-md text-on-surface">Pedidos dos canais</h1>
        <PanelEmptyState description="Sua função não tem acesso aos pedidos dos canais de venda." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  const filters = parseChannelOrderFilters(params);
  const [connections, { orders, total, pageCount }] = await Promise.all([
    listSalesChannelConnections(tenant.id),
    listChannelOrders(tenant.id, filters),
  ]);
  const hasFilters = Boolean(filters.channel || filters.status || filters.period || filters.stock);
  const activeConnections = connections.filter((c) => c.status !== "disconnected");
  const anyFailing = activeConnections.some((c) => c.status === "needs_reconnection" || c.syncStatus === "failed");

  let empty: { icon: string; title: string; description: string };
  if (hasFilters) {
    empty = { icon: "filter_alt_off", title: "Nenhum pedido encontrado", description: "Nenhum pedido corresponde aos filtros atuais." };
  } else if (connections.length === 0) {
    empty = { icon: "link_off", title: "Nenhuma conta conectada", description: "Conecte uma conta de marketplace em Canais de venda para importar pedidos." };
  } else if (anyFailing) {
    empty = { icon: "sync_problem", title: "Sincronização com falha", description: "Ainda não foi possível importar pedidos. Veja o motivo acima e corrija em Canais de venda." };
  } else if (activeConnections.every((c) => c.syncStatus === "never")) {
    empty = { icon: "hourglass_empty", title: "Aguardando a primeira sincronização", description: "Os pedidos aparecem depois da primeira sincronização da conta." };
  } else {
    empty = { icon: "inbox", title: "Nenhum pedido no período sincronizado", description: "A conta foi sincronizada com sucesso e não há pedidos nos últimos 30 dias." };
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Pedidos dos canais</h1>
          <div className="mt-1">
            <LiveRefresh tenantId={tenant.id} topics={["sales", "stock"]} />
          </div>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            {total === 0 ? "Nenhum pedido encontrado." : `${total} pedido(s) encontrado(s).`} Pedidos de marketplace não geram cobrança nem e-mail na VEXO. O estoque local só muda quando a atualização de estoque está ativa no canal.
          </p>
        </div>
        <Link
          className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/canais"
        >
          Gerenciar canais
        </Link>
      </div>

      <ConnectionHealth connections={connections} />

      <form className="flex flex-col gap-3 sm:flex-row sm:items-end" method="GET">
        <div className="sm:w-52">
          <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="channel">
            Canal
          </label>
          <select className={selectClass} defaultValue={filters.channel ?? ""} id="channel" name="channel">
            <option value="">Todos os canais</option>
            {SALES_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABELS[c]}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:w-52">
          <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="period">
            Período
          </label>
          <select className={selectClass} defaultValue={filters.period ?? ""} id="period" name="period">
            <option value="">Qualquer período</option>
            {CHANNEL_ORDER_PERIODS.map((p) => (
              <option key={p} value={p}>
                {CHANNEL_ORDER_PERIOD_LABELS[p]}
              </option>
            ))}
          </select>
        </div>
        <div className="sm:w-52">
          <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="status">
            Status
          </label>
          <select className={selectClass} defaultValue={filters.status ?? ""} id="status" name="status">
            <option value="">Todos os status</option>
            {VEXO_ORDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {VEXO_STATUS_LABELS[s]}
              </option>
            ))}
            <option value="unmapped">Sem correspondência</option>
          </select>
        </div>
        <div className="sm:w-52">
          <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="stock">
            Estoque
          </label>
          <select className={selectClass} defaultValue={filters.stock ?? ""} id="stock" name="stock">
            <option value="">Qualquer situação</option>
            <option value="attention">Precisa de ação ou revisão</option>
          </select>
        </div>
        <div className="flex gap-3">
          <button
            className="rounded-lg bg-primary-container px-5 py-2.5 font-label text-label-md text-on-primary-container transition-colors hover:bg-primary-container/90"
            type="submit"
          >
            Filtrar
          </button>
          {hasFilters ? (
            <Link
              className="rounded-lg border border-outline-variant/50 px-5 py-2.5 text-center font-label text-label-md text-on-surface-variant transition-colors hover:border-primary/50"
              href={BASE_PATH}
            >
              Limpar
            </Link>
          ) : null}
        </div>
      </form>

      {orders.length === 0 ? (
        <PanelEmptyState description={empty.description} icon={empty.icon} title={empty.title} />
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-xl border border-surface-container-highest bg-surface-container-lowest md:block">
            <table className="w-full min-w-[960px] border-collapse text-left">
              <thead>
                <tr className="border-b border-surface-container-highest bg-surface-container-low/50">
                  {["Canal", "Loja", "Nº do pedido", "Data", "Itens", "Valor", "Status", "Estoque"].map((h) => (
                    <th className="p-4 font-label text-label-sm uppercase tracking-wider text-on-surface-variant" key={h}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {orders.map((order) => (
                  <tr className="align-top transition-colors hover:bg-surface-container/50" key={order.id}>
                    <td className="p-4 font-body text-body-sm text-on-surface">{CHANNEL_LABELS[order.channel]}</td>
                    <td className="p-4 font-body text-body-sm text-on-surface-variant">{order.storeName ?? "—"}</td>
                    <td className="p-4">
                      <Link className="font-label text-label-md text-primary underline-offset-4 hover:underline" href={`${BASE_PATH}/${order.id}`}>
                        {order.externalOrderId}
                      </Link>
                      {order.externalPackId ? <div className="font-body text-body-sm text-on-surface-variant">Pacote {order.externalPackId}</div> : null}
                    </td>
                    <td className="p-4 font-body text-body-sm text-on-surface-variant">{new Date(order.orderedAt).toLocaleDateString("pt-BR")}</td>
                    <td className="max-w-xs p-4 font-body text-body-sm text-on-surface">{itemsSummary(order)}</td>
                    <td className="p-4 font-label text-label-md text-on-surface">{amount(order)}</td>
                    <td className="p-4">
                      <StatusCell order={order} />
                    </td>
                    <td className="p-4">
                      <StockBadge status={order.stockStatus} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="flex flex-col gap-3 md:hidden">
            {orders.map((order) => (
              <li className="flex flex-col gap-2 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" key={order.id}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <Link className="font-label text-label-md text-primary underline-offset-4 hover:underline" href={`${BASE_PATH}/${order.id}`}>
                      {order.externalOrderId}
                    </Link>
                    <div className="font-body text-body-sm text-on-surface-variant">
                      {CHANNEL_LABELS[order.channel]} · {order.storeName ?? "—"}
                    </div>
                  </div>
                  <span className="font-label text-label-md text-on-surface">{amount(order)}</span>
                </div>
                <div className="font-body text-body-sm text-on-surface">{itemsSummary(order)}</div>
                <StockBadge status={order.stockStatus} />
                <div className="flex items-end justify-between gap-2">
                  <StatusCell order={order} />
                  <span className="font-body text-body-sm text-on-surface-variant">{new Date(order.orderedAt).toLocaleDateString("pt-BR")}</span>
                </div>
              </li>
            ))}
          </ul>

          {pageCount > 1 ? (
            <div className="flex items-center justify-between">
              <Link
                aria-disabled={filters.page <= 1}
                className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant transition-colors ${
                  filters.page <= 1 ? "pointer-events-none opacity-40" : "hover:border-primary/50"
                }`}
                href={buildHref({ ...filters, page: filters.page - 1 })}
              >
                ← Anterior
              </Link>
              <span className="font-body text-body-sm text-on-surface-variant">
                Página {filters.page} de {pageCount}
              </span>
              <Link
                aria-disabled={filters.page >= pageCount}
                className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant transition-colors ${
                  filters.page >= pageCount ? "pointer-events-none opacity-40" : "hover:border-primary/50"
                }`}
                href={buildHref({ ...filters, page: filters.page + 1 })}
              >
                Próxima →
              </Link>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
