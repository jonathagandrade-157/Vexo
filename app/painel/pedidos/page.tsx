import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { OrderOriginBadge } from "@/components/painel/order-origin-badge";
import { OrderStatusBadge } from "@/components/painel/order-status-badge";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatPrice } from "@/features/products/format-price";
import { listOrders } from "@/features/orders/data";
import {
  getPaymentMethodLabel,
  ORDER_PAYMENT_FILTER_LABELS,
  ORDER_PAYMENT_FILTERS,
  ORDER_PERIOD_FILTER_LABELS,
  ORDER_PERIOD_FILTERS,
  ORDER_SOURCE_LABELS,
  ORDER_SOURCES,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  type OrderStatus,
} from "@/features/orders/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { PaidAfterCancelBadge } from "@/components/painel/paid-after-cancel";
import { AWAITING_STORE_PAYMENT_ALERT, parseOrderAlert, READY_TO_PREPARE_ALERT } from "@/features/orders/order-alerts";
import { isPaidAfterCancel, PAID_AFTER_CANCEL_ALERT, PAID_AFTER_CANCEL_FILTER_LABEL } from "@/features/orders/paid-after-cancel";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Pedidos — Only Seller" };

interface PageProps {
  searchParams: Promise<{ q?: string; status?: string; origin?: string; payment?: string; period?: string; alerta?: string; page?: string }>;
}

interface HrefParams {
  q?: string;
  status?: string;
  origin?: string;
  payment?: string;
  period?: string;
  alerta?: string;
  page?: number;
}

function buildHref(base: HrefParams): string {
  const params = new URLSearchParams();
  if (base.q) params.set("q", base.q);
  if (base.status) params.set("status", base.status);
  if (base.origin) params.set("origin", base.origin);
  if (base.payment) params.set("payment", base.payment);
  if (base.period) params.set("period", base.period);
  if (base.alerta) params.set("alerta", base.alerta);
  if (base.page && base.page > 1) params.set("page", String(base.page));
  const qs = params.toString();
  return qs ? `/painel/pedidos?${qs}` : "/painel/pedidos";
}

/**
 * Fase D2-B.3 — "Novos" agrupa PENDING+PAID (pedido recém-chegado, ainda
 * não em preparação) — puramente uma agrupação de UI sobre a máquina de
 * estados já existente (migration 20260817220051), nenhum status novo no
 * banco. As demais abas mapeiam 1:1 para um status real.
 */
const STATUS_TABS: { key: string; label: string; status?: string }[] = [
  { key: "all", label: "Todos" },
  { key: "new", label: "Novos", status: "PENDING,PAID" },
  { key: "PREPARING", label: "Preparando", status: "PREPARING" },
  { key: "SHIPPED", label: "Enviados", status: "SHIPPED" },
  { key: "DELIVERED", label: "Entregues", status: "DELIVERED" },
  { key: "CANCELLED", label: "Cancelados", status: "CANCELLED" },
];

function cashChangeSummary(total: number, cashChangeFor: number): string {
  const change = cashChangeFor - total;
  return `Cliente paga ${formatPrice(cashChangeFor)} · Troco ${formatPrice(change)}`;
}

/** Substitui o ComingSoon (Etapa 5) por dados reais — `/painel/pedidos` (Etapa 13), estendido na Fase D2-B.3 com origem/pagamento/filtros. */
export default async function PedidosPage({ searchParams }: PageProps) {
  const { q, status: statusParam, origin: originParam, payment: paymentParam, period: periodParam, alerta: alertParam, page: pageParam } =
    await searchParams;
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const { data: canView } = await supabase.rpc("has_permission", {
    p_tenant_id: tenant.id,
    p_permission_key: "orders.view",
  });

  if (!canView) {
    return (
      <div className="flex flex-col gap-8">
        <h1 className="font-headline text-headline-md text-on-surface">Pedidos</h1>
        <PanelEmptyState description="Sua função não tem acesso à visualização de pedidos." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  const page = pageParam ? Number(pageParam) : 1;
  const validOrigin = originParam && (ORDER_SOURCES as readonly string[]).includes(originParam) ? originParam : undefined;
  const validPayment =
    paymentParam && (ORDER_PAYMENT_FILTERS as readonly string[]).includes(paymentParam) ? paymentParam : undefined;
  const validPeriod = periodParam && (ORDER_PERIOD_FILTERS as readonly string[]).includes(periodParam) ? periodParam : undefined;
  const validAlert = parseOrderAlert(alertParam);

  const { orders, total, pageCount, failed } = await listOrders(tenant.id, {
    search: q,
    status: statusParam,
    origin: validOrigin,
    payment: validPayment,
    period: validPeriod,
    alert: validAlert,
    page: Number.isFinite(page) && page > 0 ? page : 1,
  });

  const hasFilters = Boolean(q || statusParam || validOrigin || validPayment || validPeriod || validAlert);
  const activeTabKey = STATUS_TABS.find((t) => t.status === statusParam)?.key ?? (statusParam ? undefined : "all");

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Pedidos</h1>
        {failed ? null : (
          <p className="mt-1 font-body text-body-md text-on-surface-variant" data-testid="orders-total" data-total={total}>
            {total === 0 ? "Nenhum pedido encontrado." : `${total} pedido(s) encontrado(s).`}
          </p>
        )}
      </div>

      <div className="flex flex-wrap gap-2" role="tablist">
        {STATUS_TABS.map((tab) => (
          <Link
            aria-current={activeTabKey === tab.key ? "page" : undefined}
            className={`rounded-full px-4 py-2 font-label text-label-sm transition-colors ${
              activeTabKey === tab.key
                ? "bg-primary-container text-on-primary-container"
                : "border border-outline-variant/50 text-on-surface-variant hover:border-primary/50"
            }`}
            href={buildHref({ q, status: tab.status, origin: validOrigin, payment: validPayment, period: validPeriod, alerta: validAlert })}
            key={tab.key}
          >
            {tab.label}
          </Link>
        ))}
      </div>

      <form className="flex flex-col gap-3" method="GET">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="q">
              Buscar
            </label>
            <input
              className="input-focus-glow w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
              defaultValue={q ?? ""}
              id="q"
              name="q"
              placeholder="Número do pedido, cliente, e-mail ou telefone"
              type="text"
            />
          </div>
          <div className="sm:w-52">
            <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="status">
              Status
            </label>
            <select
              className="input-focus-glow w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
              defaultValue={statusParam && (ORDER_STATUSES as readonly string[]).includes(statusParam) ? statusParam : ""}
              id="status"
              name="status"
            >
              <option value="">Todos os status</option>
              {ORDER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {ORDER_STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="sm:w-52">
            <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="origin">
              Origem
            </label>
            <select
              className="input-focus-glow w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
              defaultValue={validOrigin ?? ""}
              id="origin"
              name="origin"
            >
              <option value="">Todas as origens</option>
              {ORDER_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {ORDER_SOURCE_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:w-52">
            <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="payment">
              Pagamento
            </label>
            <select
              className="input-focus-glow w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
              defaultValue={validPayment ?? ""}
              id="payment"
              name="payment"
            >
              <option value="">Todos os pagamentos</option>
              {ORDER_PAYMENT_FILTERS.map((p) => (
                <option key={p} value={p}>
                  {ORDER_PAYMENT_FILTER_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:w-52">
            <label className="mb-1.5 block font-label text-label-md uppercase text-on-surface-variant" htmlFor="period">
              Período
            </label>
            <select
              className="input-focus-glow w-full rounded-lg border border-surface-container-highest bg-surface-container-lowest px-3 py-2.5 font-body text-body-sm text-on-surface focus:outline-none"
              defaultValue={validPeriod ?? ""}
              id="period"
              name="period"
            >
              <option value="">Qualquer período</option>
              {ORDER_PERIOD_FILTERS.map((p) => (
                <option key={p} value={p}>
                  {ORDER_PERIOD_FILTER_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
          <label className="flex items-center gap-2 font-body text-body-sm text-on-surface sm:pb-2.5" htmlFor="alerta">
            <input
              className="h-4 w-4 accent-[rgb(var(--color-error))]"
              defaultChecked={validAlert === PAID_AFTER_CANCEL_ALERT}
              id="alerta"
              name="alerta"
              type="checkbox"
              value={PAID_AFTER_CANCEL_ALERT}
            />
            {PAID_AFTER_CANCEL_FILTER_LABEL}
          </label>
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
                href="/painel/pedidos"
              >
                Limpar
              </Link>
            ) : null}
          </div>
        </div>
      </form>

      {validAlert === AWAITING_STORE_PAYMENT_ALERT ? (
        <p className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 font-body text-body-sm text-on-surface" data-testid="awaiting-payment-filter" role="status">
          Mostrando só pedidos com pagamento combinado com a loja que ainda não foi confirmado. Abra cada um, confira se o dinheiro
          chegou e confirme o pagamento.{" "}
          <Link className="font-semibold underline" href={buildHref({ q, status: statusParam, origin: validOrigin, payment: validPayment, period: validPeriod })}>
            Mostrar todos
          </Link>
        </p>
      ) : null}

      {validAlert === READY_TO_PREPARE_ALERT ? (
        <p className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 font-body text-body-sm text-on-surface" data-testid="ready-to-prepare-filter" role="status">
          Mostrando só pedidos pagos, com o pagamento aprovado, que ainda não começaram a ser preparados. Pedido reembolsado não entra.{" "}
          <Link className="font-semibold underline" href={buildHref({ q, status: statusParam, origin: validOrigin, payment: validPayment, period: validPeriod })}>
            Mostrar todos
          </Link>
        </p>
      ) : null}

      {validAlert === PAID_AFTER_CANCEL_ALERT ? (
        <p className="rounded-lg border border-error/40 bg-error-container px-4 py-3 font-body text-body-sm text-on-error-container" role="status">
          Mostrando só pedidos cancelados com pagamento recebido. Em cada um, confira o pagamento e devolva o valor ao cliente ou
          combine com ele.{" "}
          <Link className="font-semibold underline" href={buildHref({ q, status: statusParam, origin: validOrigin, payment: validPayment, period: validPeriod })}>
            Mostrar todos
          </Link>
        </p>
      ) : null}

      {failed ? (
        <p className="rounded-xl border border-error/30 bg-error-container/10 p-6 font-body text-body-md text-error" data-testid="orders-error" role="alert">
          Não deu para carregar os pedidos agora. Atualize a página em alguns instantes.
        </p>
      ) : orders.length === 0 ? (
        <PanelEmptyState
          description={hasFilters ? "Nenhum pedido corresponde à busca/filtro atual." : "Sua loja ainda não recebeu nenhum pedido."}
          icon="shopping_cart"
          title="Nenhum pedido encontrado"
        />
      ) : (
        <>
          {/* Desktop: tabela */}
          <div className="hidden overflow-x-auto rounded-xl border border-surface-container-highest bg-surface-container-lowest md:block" data-testid="orders-table-scroll">
            <table className="w-full min-w-[960px] border-collapse text-left xl:min-w-0">
              <thead>
                <tr className="border-b border-surface-container-highest bg-surface-container-low">
                  <th className="p-4 xl:px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Pedido</th>
                  <th className="p-4 xl:px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Cliente</th>
                  <th className="p-4 xl:px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Origem</th>
                  <th className="p-4 xl:px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Pagamento</th>
                  <th className="p-4 xl:px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Data</th>
                  <th className="p-4 xl:px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Total</th>
                  <th className="p-4 xl:px-3 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Status</th>
                  {/* A partir de 1280 a tabela cabe sem rolar; abaixo disso (tablet) ela rola e Ações fica fixa à direita. */}
                  <th className="sticky right-0 bg-surface-container-low p-4 xl:px-3 text-right font-label text-label-sm uppercase tracking-wider text-on-surface-variant shadow-[-8px_0_8px_-8px_rgb(0_0_0/0.25)]">
                    Ações
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {orders.map((order) => (
                  <tr className="transition-colors hover:bg-surface-container/50" key={order.id}>
                    <td className="p-4 xl:px-3 font-mono text-label-md text-on-surface">{order.order_number}</td>
                    <td className="p-4 xl:px-3">
                      <div className="font-body text-body-sm text-on-surface">{order.customer_name}</div>
                      <div className="break-all font-body text-body-sm text-on-surface-variant">{order.customer_email}</div>
                    </td>
                    <td className="p-4 xl:px-3">
                      <OrderOriginBadge source={order.order_source} />
                    </td>
                    <td className="p-4 xl:px-3">
                      <div className="font-body text-body-sm text-on-surface">{getPaymentMethodLabel(order)}</div>
                      {order.requested_payment_method === "cash" && order.cash_change_for !== null ? (
                        <div className="font-body text-body-sm text-on-surface-variant">
                          {cashChangeSummary(order.total, order.cash_change_for)}
                        </div>
                      ) : null}
                    </td>
                    <td className="p-4 xl:px-3 font-body text-body-sm text-on-surface-variant">
                      {formatBrasilia(order.created_at, "date")}
                    </td>
                    <td className="p-4 xl:px-3 font-label text-label-md text-on-surface">{formatPrice(order.total)}</td>
                    <td className="p-4 xl:px-3">
                      <div className="flex flex-col items-start gap-1">
                        <OrderStatusBadge status={order.status} />
                        {isPaidAfterCancel(order) ? <PaidAfterCancelBadge /> : null}
                      </div>
                    </td>
                    <td className="sticky right-0 bg-surface-container-lowest p-4 xl:px-3 text-right shadow-[-8px_0_8px_-8px_rgb(0_0_0/0.25)]">
                      <Link
                        className="whitespace-nowrap font-body text-body-sm font-semibold text-primary underline-offset-2 transition-colors hover:underline"
                        data-testid="order-row-detail"
                        href={`/painel/pedidos/${order.id}`}
                      >
                        Ver detalhe
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile: cards */}
          <div className="flex flex-col gap-3 md:hidden">
            {orders.map((order) => (
              <Link
                className="flex flex-col gap-2 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4"
                href={`/painel/pedidos/${order.id}`}
                key={order.id}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="font-mono text-label-md text-on-surface">{order.order_number}</span>
                  <OrderStatusBadge status={order.status} />
                </div>
                <div className="font-body text-body-sm text-on-surface-variant">{order.customer_name}</div>
                {isPaidAfterCancel(order) ? (
                  <div>
                    <PaidAfterCancelBadge />
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <OrderOriginBadge source={order.order_source} />
                  <span className="font-body text-body-sm text-on-surface-variant">{getPaymentMethodLabel(order)}</span>
                </div>
                {order.requested_payment_method === "cash" && order.cash_change_for !== null ? (
                  <div className="font-body text-body-sm text-on-surface-variant">
                    {cashChangeSummary(order.total, order.cash_change_for)}
                  </div>
                ) : null}
                <div className="flex items-center justify-between">
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {formatBrasilia(order.created_at, "date")}
                  </span>
                  <span className="font-label text-label-md text-on-surface">{formatPrice(order.total)}</span>
                </div>
              </Link>
            ))}
          </div>

          {pageCount > 1 ? (
            <div className="flex items-center justify-between">
              <Link
                aria-disabled={page <= 1}
                className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant transition-colors ${
                  page <= 1 ? "pointer-events-none opacity-40" : "hover:border-primary/50"
                }`}
                href={buildHref({ q, status: statusParam, origin: validOrigin, payment: validPayment, period: validPeriod, alerta: validAlert, page: page - 1 })}
              >
                ← Anterior
              </Link>
              <span className="font-body text-body-sm text-on-surface-variant">
                Página {page} de {pageCount}
              </span>
              <Link
                aria-disabled={page >= pageCount}
                className={`rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-sm text-on-surface-variant transition-colors ${
                  page >= pageCount ? "pointer-events-none opacity-40" : "hover:border-primary/50"
                }`}
                href={buildHref({ q, status: statusParam, origin: validOrigin, payment: validPayment, period: validPeriod, alerta: validAlert, page: page + 1 })}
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
