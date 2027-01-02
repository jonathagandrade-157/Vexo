import Link from "next/link";

import { MissingCostForm } from "@/components/painel/margin/margin-forms";
import { formatCents } from "@/features/finance/finance-schema";
import { missingCostMessage, profitHeadline, type ProfitRow } from "@/features/margin/sale-profit-logic";
import type { SaleProfitView } from "@/features/margin/sale-profit";

const card = "rounded-panel border border-line bg-raised p-4 md:p-6";
const quiet = "font-body text-body-sm text-on-surface-variant";

/** Só o que tem valor entra na conta aberta; receita líquida, custo e o resultado ficam sempre. */
const visibleRows = (rows: ProfitRow[]) => rows.filter((r) => !r.hideWhenZero || r.cents !== 0);

/**
 * Lucro desta venda (JON-259), para quem tem `margin.view`. Mostra quanto sobrou,
 * a conta aberta e os itens que ainda estão sem custo. Fica separado do recibo:
 * é conta da loja, nunca do cliente, e não sai na impressão.
 */
export function SaleProfitBlock({
  view,
  canManage,
  retryHref,
  pendingHint,
}: {
  view: SaleProfitView;
  canManage: boolean;
  retryHref: string;
  pendingHint: string;
}) {
  if (view.kind === "error") {
    return (
      <section aria-labelledby="sale-profit-title" className={`${card} print:hidden`} data-testid="sale-profit" data-state="error">
        <h2 className="font-headline text-headline-sm text-on-surface" id="sale-profit-title">
          Lucro desta venda
        </h2>
        <p className="mt-2 font-body text-body-md text-on-surface" data-testid="sale-profit-error" role="alert">
          Não consegui calcular o lucro desta venda agora.
        </p>
        <Link className="mt-3 inline-flex min-h-11 items-center font-label text-label-md text-primary underline" href={retryHref}>
          Tentar de novo
        </Link>
      </section>
    );
  }

  if (view.kind === "pending") {
    return (
      <section aria-labelledby="sale-profit-title" className={`${card} print:hidden`} data-testid="sale-profit" data-state="pending">
        <h2 className="font-headline text-headline-sm text-on-surface" id="sale-profit-title">
          Lucro desta venda
        </h2>
        <p className={`mt-2 ${quiet}`} data-testid="sale-profit-pending">
          {pendingHint}
        </p>
        {canManage ? (
          <Link className="mt-1 inline-flex min-h-11 items-center font-label text-label-md text-primary underline" href="/painel/financeiro/margem">
            Calcular vendas anteriores
          </Link>
        ) : null}
      </section>
    );
  }

  const { profit } = view;
  const counted = profit.status === "active";
  const missing = missingCostMessage(profit.missingCostCount);

  return (
    <section
      aria-labelledby="sale-profit-title"
      className={`${card} print:hidden`}
      data-outcome={counted ? profit.outcome : profit.status}
      data-state="ready"
      data-testid="sale-profit"
    >
      <p className="font-label text-label-sm text-on-surface-variant">Visível só para a equipe · {profit.channelLabel}</p>
      <h2 className="mt-1 font-headline text-headline-sm text-on-surface" data-testid="sale-profit-headline" id="sale-profit-title">
        {profitHeadline(profit, formatCents)}
      </h2>
      {counted && profit.marginPercent ? (
        <p className={`mt-1 ${quiet}`} data-testid="sale-profit-percent">
          {profit.marginPercent} da receita líquida
        </p>
      ) : null}

      {counted && missing ? (
        <div className="mt-4 rounded-field border border-warning/40 bg-warning-bg p-3" data-testid="sale-profit-missing">
          <p className="font-label text-label-lg text-warning" role="status">
            {missing}
          </p>
          <p className={`mt-1 ${quiet}`}>O lucro acima conta esses itens sem custo, então o lucro real é menor.</p>
          <ul className="mt-2 flex flex-col gap-3">
            {profit.missingCostItems.map((item) => (
              <li className="flex min-w-0 flex-col gap-2" data-testid="sale-profit-missing-item" key={item.lineId}>
                <span className="min-w-0 break-words font-body text-body-sm text-on-surface">
                  {item.label}
                  {item.sku ? ` · ${item.sku}` : ""} · {item.quantity} un.
                </span>
                {item.productId ? (
                  <Link
                    className="inline-flex min-h-11 w-fit items-center font-label text-label-md text-primary underline"
                    data-testid="sale-profit-product-link"
                    href={`/painel/produtos/${item.productId}/editar`}
                  >
                    Abrir o produto
                  </Link>
                ) : null}
                {canManage ? <MissingCostForm lineId={item.lineId} testId={`sale-profit-cost-${item.lineId}`} /> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {counted ? (
        <dl className="mt-4 flex flex-col gap-1.5 border-t border-line pt-4 font-body text-body-sm" data-testid="sale-profit-account">
          {visibleRows(profit.rows).map((row) => {
            const strong = row.key === "net_revenue" || row.key === "profit";
            return (
              <div
                className={`flex items-baseline justify-between gap-3 ${strong ? "border-t border-line pt-1.5 font-label text-label-lg text-on-surface" : "text-on-surface-variant"}`}
                data-testid={`sale-profit-row-${row.key}`}
                key={row.key}
              >
                <dt className="min-w-0">
                  <span aria-hidden="true" className="inline-block w-4">
                    {row.sign}
                  </span>
                  {row.label}
                </dt>
                <dd className="whitespace-nowrap tabular-nums" data-cents={row.cents}>
                  {formatCents(row.cents)}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}

      {counted && profit.withoutFeeRule ? (
        <div className="mt-4 rounded-field border border-warning/40 bg-warning-bg p-3" data-testid="sale-profit-no-rule">
          <p className="font-label text-label-lg text-warning" role="status">
            Sem regra de taxa para este canal
          </p>
          <p className={`mt-1 ${quiet}`}>
            O lucro acima não desconta as taxas de {profit.channelLabel}, então o lucro real é menor. Cadastre a regra e o cálculo passa a usar a que valia na data da venda.
          </p>
          <Link className="mt-1 inline-flex min-h-11 w-fit items-center font-label text-label-md text-primary underline" data-testid="sale-profit-rule-link" href="/painel/financeiro/margem">
            Abrir Financeiro → Margem
          </Link>
        </div>
      ) : null}

      {counted && profit.lateCapture ? (
        <ul className={`mt-3 flex list-disc flex-col gap-1 pl-5 ${quiet}`} data-testid="sale-profit-notes">
          <li>Calculado depois da venda, com o custo e as taxas de hoje.</li>
        </ul>
      ) : null}
    </section>
  );
}
