import { AnimatedMoney } from "@/components/ui/animated-number";
import Link from "next/link";
import type { ReactNode } from "react";

import {
  SALES_CHANNEL_LABELS,
  visibleSalesChannels,
  SALES_PERIOD_LABELS,
  SALES_PERIODS,
  formatCents,
  salesPeriodParam,
  type SalesChannelKey,
  type SalesSummary,
} from "@/features/painel/sales-summary-logic";
import { formatBrasilia } from "@/lib/date/brasilia";

const CHANNEL_LINKS: Record<SalesChannelKey, string> = {
  online: "/painel/pedidos",
  pdv: "/painel/pdv",
  mercadolivre: "/painel/pedidos?canal=marketplaces&channel=mercadolivre",
  shopee: "/painel/pedidos?canal=marketplaces&channel=shopee",
  tiktokshop: "/painel/pedidos?canal=marketplaces&channel=tiktokshop",
};


function salesCount(count: number): string {
  return count === 1 ? "1 venda" : `${count} vendas`;
}

/**
 * Valor vendido somando todos os canais: loja online, PDV, Mercado Livre,
 * Shopee e TikTok Shop. Pedido pago soma; cancelado sai; o que está em
 * revisão aparece à parte. Atualiza na hora pelo LiveRefresh da página.
 */
export function SalesSummaryCard({ summary, live }: { summary: SalesSummary; live?: ReactNode }) {
  const max = Math.max(1, ...summary.channels.map((c) => c.soldCents));

  return (
    <section
      aria-labelledby="sales-summary-title"
      className="rounded-panel border border-line bg-panel p-4 md:p-6"
      data-testid="sales-summary"
    >
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <h2 className="font-label text-label-md text-on-surface-variant" id="sales-summary-title">
            Vendas — todos os canais
          </h2>
          <p className="mt-2 font-headline text-headline-md text-on-surface" data-testid="sales-total">
            <AnimatedMoney cents={summary.totalCents} />
          </p>
          <p className="mt-1 font-body text-body-md text-on-surface-variant" data-testid="sales-total-count">
            {salesCount(summary.totalCount)} · {SALES_PERIOD_LABELS[summary.period].toLowerCase()}
            {summary.lastSaleAt ? ` · última em ${formatBrasilia(summary.lastSaleAt)}` : ""}
          </p>
          {live ? <div className="mt-2">{live}</div> : null}
        </div>
        <nav aria-label="Período" className="flex shrink-0 gap-1 rounded-lg border border-line p-1">
          {SALES_PERIODS.map((period) => {
            const active = period === summary.period;
            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={`rounded-md px-3 py-2 font-label text-label-md ${
                  active ? "bg-nav-active-bg font-semibold text-nav-active-fg" : "text-on-surface-variant hover:bg-raised"
                }`}
                href={`/painel?periodo=${salesPeriodParam(period)}`}
                key={period}
                scroll={false}
              >
                {SALES_PERIOD_LABELS[period]}
              </Link>
            );
          })}
        </nav>
      </div>

      {summary.failed ? (
        <p className="mt-4 font-body text-body-md text-critical" role="alert">
          Não foi possível carregar as vendas agora. Tentaremos de novo em instantes.
        </p>
      ) : (
        <ul className="mt-6 flex flex-col gap-3">
          {visibleSalesChannels(summary).map((c) => (
            <li data-channel={c.channel} data-testid="sales-channel" key={c.channel}>
              <div className="flex items-baseline justify-between gap-3">
                <Link className="min-w-0 truncate font-body text-body-md text-on-surface hover:text-primary" href={CHANNEL_LINKS[c.channel]}>
                  {SALES_CHANNEL_LABELS[c.channel]}
                </Link>
                <span className="shrink-0 font-body text-body-md text-on-surface">
                  <span className="font-semibold" data-testid="sales-channel-amount">
                    <AnimatedMoney cents={c.soldCents} />
                  </span>{" "}
                  <span className="text-on-surface-variant">({c.soldCount})</span>
                </span>
              </div>
              <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-container-high">
                <div className="h-full rounded-full bg-fg" style={{ width: `${Math.round((c.soldCents / max) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}

      {summary.reviewCount > 0 ? (
        <p className="mt-4 font-body text-body-sm text-on-surface-variant" data-testid="sales-review">
          Em análise (cancelamento pedido ou devolução, fora do total): {formatCents(summary.reviewCents)} em{" "}
          {salesCount(summary.reviewCount)}.
        </p>
      ) : null}
      {summary.otherCurrencyCount > 0 ? (
        <p className="mt-2 font-body text-body-sm text-on-surface-variant">
          {summary.otherCurrencyCount === 1 ? "1 pedido" : `${summary.otherCurrencyCount} pedidos`} em outra moeda não{" "}
          {summary.otherCurrencyCount === 1 ? "entrou" : "entraram"} na soma.
        </p>
      ) : null}
      <p className="mt-4 font-label text-label-sm text-on-surface-variant">
        Pedidos pagos somam; cancelados saem. Atualiza na hora a cada venda, em qualquer canal.
      </p>
    </section>
  );
}
