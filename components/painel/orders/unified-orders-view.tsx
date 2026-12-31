import Link from "next/link";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { StatusBadge } from "@/components/ui/status-badge";
import { formatPrice } from "@/features/products/format-price";
import { formatCents } from "@/features/finance/finance-schema";
import { ORDER_STATUS_LABELS, ORDER_STATUSES, type OrderStatus } from "@/features/orders/schema";
import type { UnifiedOrdersAccess, UnifiedOrdersResult, UnifiedOrderView } from "@/features/orders/unified-orders";
import {
  describeProfit,
  ORDER_CHANNEL_DOT,
  ORDER_CHANNEL_LABELS,
  ORDER_SCOPE_LABELS,
  type OrderScope,
} from "@/features/orders/unified-orders-logic";
import { formatBrasilia } from "@/lib/date/brasilia";

function hrefFor(scope: OrderScope, filters: { q?: string; status?: OrderStatus }, page?: number): string {
  const params = new URLSearchParams({ canal: scope });
  if (filters.q) params.set("q", filters.q);
  if (filters.status) params.set("status", filters.status);
  if (page && page > 1) params.set("page", String(page));
  return `/painel/pedidos?${params.toString()}`;
}

function amount(order: UnifiedOrderView): string {
  if (order.total === null) return "—";
  if (order.currency && order.currency !== "BRL") return `${order.currency} ${order.total.toFixed(2)}`;
  return formatPrice(order.total);
}

function ChannelCell({ order }: { order: UnifiedOrderView }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap font-body text-body-sm text-fg">
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${ORDER_CHANNEL_DOT[order.channel]}`} />
      {ORDER_CHANNEL_LABELS[order.channel]}
    </span>
  );
}

function ProfitCellView({ order }: { order: UnifiedOrderView }) {
  if (!order.profit) return null;
  const view = describeProfit(order.profit, formatCents);
  const tone = view.tone === "positive" ? "text-success" : view.tone === "negative" ? "text-critical" : "text-fg-muted";
  return (
    <span className={`font-label text-label-md tabular-nums ${tone}`} data-testid="order-profit" title={view.title}>
      {view.text}
    </span>
  );
}

function Shortcuts({ order }: { order: UnifiedOrderView }) {
  const link = "whitespace-nowrap rounded-field border border-line px-2.5 py-1 font-label text-label-sm text-fg transition-colors hover:border-fg-muted";
  const none = "whitespace-nowrap px-2.5 py-1 font-label text-label-sm text-fg-muted";
  return (
    <span className="inline-flex items-center gap-2">
      {order.noteHref ? (
        <Link className={link} href={order.noteHref}>
          Nota
          <span className="sr-only"> do pedido {order.reference}</span>
        </Link>
      ) : (
        <span className={none} title="Sem nota fiscal para este pedido">
          Sem nota
        </span>
      )}
      {order.labelHref ? (
        <Link className={link} href={order.labelHref}>
          Etiqueta
          <span className="sr-only"> do pedido {order.reference}</span>
        </Link>
      ) : null}
    </span>
  );
}

/**
 * Lista única de pedidos (JON-266 F): site, balcão e marketplaces na mesma
 * tabela. Colunas: Pedido, Canal (ponto de cor + nome), Cliente, Total,
 * Sobrou (só para quem vê lucro), Situação e Atalhos (Nota e Etiqueta).
 */
export function UnifiedOrdersView({
  result,
  scope,
  filters,
  page,
  access,
}: {
  result: UnifiedOrdersResult;
  scope: OrderScope;
  filters: { q?: string; status?: OrderStatus };
  page: number;
  access: UnifiedOrdersAccess;
}) {
  const hasFilters = Boolean(filters.q || filters.status);
  const showProfit = access.margin;
  const partial = result.failedSources.length > 0;

  return (
    <div className="flex flex-col gap-6">
      <form className="flex flex-col gap-3 sm:flex-row sm:items-end" method="GET">
        <input name="canal" type="hidden" value={scope} />
        <div className="flex-1">
          <label className="mb-1.5 block font-label text-label-md text-fg-muted" htmlFor="q">
            Buscar
          </label>
          <input
            className="field-focus w-full rounded-field border border-line bg-field px-3 py-2.5 font-body text-body-sm text-fg focus:outline-none"
            defaultValue={filters.q ?? ""}
            id="q"
            name="q"
            placeholder="Número do pedido, cliente, e-mail ou telefone"
            type="text"
          />
        </div>
        <div className="sm:w-52">
          <label className="mb-1.5 block font-label text-label-md text-fg-muted" htmlFor="status">
            Situação
          </label>
          <select
            className="field-focus w-full rounded-field border border-line bg-field px-3 py-2.5 font-body text-body-sm text-fg focus:outline-none"
            defaultValue={filters.status ?? ""}
            id="status"
            name="status"
          >
            <option value="">Todas as situações</option>
            {ORDER_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ORDER_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-3">
          <button className="os-press rounded-button bg-accent px-5 py-2.5 font-label text-label-md text-on-accent transition-colors hover:bg-accent-hover" type="submit">
            Filtrar
          </button>
          {hasFilters ? (
            <Link className="rounded-field border border-line px-5 py-2.5 text-center font-label text-label-md text-fg-muted transition-colors hover:border-fg-muted" href={hrefFor(scope, {})}>
              Limpar
            </Link>
          ) : null}
        </div>
      </form>

      <p className="font-body text-body-md text-fg-muted" data-testid="orders-total" data-total={result.total}>
        {result.total === 0 ? "Nenhum pedido encontrado." : `${result.total} pedido(s) encontrado(s)${scope === "todos" ? " em todos os canais" : ` em ${ORDER_SCOPE_LABELS[scope]}`}.`}
      </p>

      {partial ? (
        <p className="rounded-panel border border-critical/40 bg-critical-bg p-4 font-body text-body-sm text-critical" data-testid="orders-error" role="alert">
          Não deu para carregar {result.failedSources.map((s) => (s === "site" ? "os pedidos do site" : s === "balcao" ? "as vendas do balcão" : "os pedidos dos marketplaces")).join(", ")} agora. A lista abaixo pode estar incompleta; atualize a página em alguns instantes.
        </p>
      ) : null}

      {result.rows.length === 0 ? (
        partial ? null : (
          <PanelEmptyState
            description={hasFilters ? "Nenhum pedido corresponde à busca ou ao filtro atual." : "Quando a loja vender, os pedidos de todos os canais aparecem aqui."}
            icon="shopping_cart"
            title="Nenhum pedido encontrado"
          />
        )
      ) : (
        <>
          <div aria-label="Pedidos de todos os canais" className="hidden overflow-x-auto rounded-panel border border-line bg-panel md:block" data-testid="orders-table-scroll" role="region" tabIndex={0}>
            <table className="w-full min-w-[960px] border-collapse text-left xl:min-w-0">
              <thead>
                <tr className="border-b border-line bg-raised">
                  <th className="p-4 font-label text-label-sm text-fg-muted xl:px-3" scope="col">Pedido</th>
                  <th className="p-4 font-label text-label-sm text-fg-muted xl:px-3" scope="col">Canal</th>
                  <th className="p-4 font-label text-label-sm text-fg-muted xl:px-3" scope="col">Cliente</th>
                  <th className="p-4 text-right font-label text-label-sm text-fg-muted xl:px-3" scope="col">Total</th>
                  {showProfit ? <th className="p-4 text-right font-label text-label-sm text-fg-muted xl:px-3" scope="col">Sobrou</th> : null}
                  <th className="p-4 font-label text-label-sm text-fg-muted xl:px-3" scope="col">Situação</th>
                  <th className="p-4 font-label text-label-sm text-fg-muted xl:px-3" scope="col">Atalhos</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {result.rows.map((order) => (
                  <tr className="align-middle transition-colors hover:bg-raised/50" data-testid="order-row" key={order.key}>
                    <td className="p-4 xl:px-3">
                      <Link className="font-label text-label-md text-fg underline-offset-4 hover:underline" data-testid="order-row-detail" href={order.href}>
                        {order.reference}
                      </Link>
                      <div className="font-body text-body-sm text-fg-muted">{formatBrasilia(order.orderedAt, "date")}</div>
                    </td>
                    <td className="p-4 xl:px-3">
                      <ChannelCell order={order} />
                    </td>
                    <td className="max-w-56 truncate p-4 font-body text-body-sm text-fg xl:px-3" title={order.customer}>
                      {order.customer}
                    </td>
                    <td className="p-4 text-right font-label text-label-md tabular-nums text-fg xl:px-3">{amount(order)}</td>
                    {showProfit ? (
                      <td className="p-4 text-right xl:px-3">
                        <ProfitCellView order={order} />
                      </td>
                    ) : null}
                    <td className="p-4 xl:px-3">
                      <StatusBadge badge="status" tone={order.statusTone}>
                        {order.statusLabel}
                      </StatusBadge>
                    </td>
                    <td className="p-4 xl:px-3">
                      <Shortcuts order={order} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="flex flex-col gap-3 md:hidden">
            {result.rows.map((order) => (
              <li className="flex flex-col gap-2 rounded-panel border border-line bg-panel p-4" key={order.key}>
                <div className="flex items-start justify-between gap-2">
                  <Link className="font-label text-label-md text-fg underline-offset-4 hover:underline" href={order.href}>
                    {order.reference}
                  </Link>
                  <StatusBadge badge="status" tone={order.statusTone}>
                    {order.statusLabel}
                  </StatusBadge>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <ChannelCell order={order} />
                  <span className="font-label text-label-md tabular-nums text-fg">{amount(order)}</span>
                </div>
                <div className="font-body text-body-sm text-fg-muted">
                  {order.customer} · {formatBrasilia(order.orderedAt, "date")}
                </div>
                {showProfit ? (
                  <div className="flex items-center gap-2 font-body text-body-sm text-fg-muted">
                    Sobrou <ProfitCellView order={order} />
                  </div>
                ) : null}
                <Shortcuts order={order} />
              </li>
            ))}
          </ul>

          {result.pageCount > 1 ? (
            <div className="flex items-center justify-between">
              <Link
                aria-disabled={page <= 1}
                className={`rounded-field border border-line px-4 py-2 font-label text-label-sm text-fg-muted transition-colors ${page <= 1 ? "pointer-events-none opacity-40" : "hover:border-fg-muted"}`}
                href={hrefFor(scope, filters, page - 1)}
              >
                ← Anterior
              </Link>
              <span className="font-body text-body-sm text-fg-muted">
                Página {page} de {result.pageCount}
              </span>
              <Link
                aria-disabled={page >= result.pageCount}
                className={`rounded-field border border-line px-4 py-2 font-label text-label-sm text-fg-muted transition-colors ${page >= result.pageCount ? "pointer-events-none opacity-40" : "hover:border-fg-muted"}`}
                href={hrefFor(scope, filters, page + 1)}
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
