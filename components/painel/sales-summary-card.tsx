import Link from "next/link";
import type { ReactNode } from "react";

import {
  SALES_CHANNEL_LABELS,
  SALES_PERIOD_LABELS,
  SALES_PERIODS,
  formatCents,
  salesPeriodParam,
  type SalesChannelKey,
  type SalesSummary,
} from "@/features/painel/sales-summary-logic";

const CHANNEL_LINKS: Record<SalesChannelKey, string> = {
  online: "/painel/pedidos",
  pdv: "/painel/pdv",
  mercadolivre: "/painel/canais/pedidos?channel=mercadolivre",
  shopee: "/painel/canais/pedidos?channel=shopee",
  tiktokshop: "/painel/canais/pedidos?channel=tiktokshop",
};

const DATE_TIME = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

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
      className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6"
      data-testid="sales-summary"
    >
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0">
          <h2 className="font-label text-label-md uppercase tracking-wider text-on-surface-variant" id="sales-summary-title">
            Vendas — todos os canais
          </h2>
          <p className="mt-2 font-headline text-headline-md text-on-surface md:text-display-lg" data-testid="sales-total">
            {formatCents(summary.totalCents)}
          </p>
          <p className="mt-1 font-body text-body-md text-on-surface-variant" data-testid="sales-total-count">
            {salesCount(summary.totalCount)} · {SALES_PERIOD_LABELS[summary.period].toLowerCase()}
            {summary.lastSaleAt ? ` · última às ${DATE_TIME.format(new Date(summary.lastSaleAt))}` : ""}
          </p>
          {live ? <div className="mt-2">{live}</div> : null}
        </div>
        <nav aria-label="Período" className="flex shrink-0 gap-1 rounded-lg border border-outline-variant/50 p-1">
          {SALES_PERIODS.map((period) => {
            const active = period === summary.period;
            return (
              <Link
                aria-current={active ? "page" : undefined}
                className={`rounded-md px-3 py-2 font-label text-label-md ${
                  active ? "bg-primary-container font-bold text-on-primary-container" : "text-on-surface-variant hover:bg-surface-container-low"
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
        <p className="mt-4 font-body text-body-md text-error" role="alert">
          Não foi possível carregar as vendas agora. Tentaremos de novo em instantes.
        </p>
      ) : (
        <ul className="mt-6 flex flex-col gap-3">
          {summary.channels.map((c) => (
            <li data-channel={c.channel} data-testid="sales-channel" key={c.channel}>
              <div className="flex items-baseline justify-between gap-3">
                <Link className="min-w-0 truncate font-body text-body-md text-on-surface hover:text-primary" href={CHANNEL_LINKS[c.channel]}>
                  {SALES_CHANNEL_LABELS[c.channel]}
                </Link>
                <span className="shrink-0 font-body text-body-md text-on-surface">
                  <span className="font-bold" data-testid="sales-channel-amount">
                    {formatCents(c.soldCents)}
                  </span>{" "}
                  <span className="text-on-surface-variant">({c.soldCount})</span>
                </span>
              </div>
              <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-container-high">
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((c.soldCents / max) * 100)}%` }} />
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
