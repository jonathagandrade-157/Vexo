import Link from "next/link";

import {
  PAID_AFTER_CANCEL_BADGE,
  PAID_AFTER_CANCEL_HREF,
  paidAfterCancelCopy,
  paidAfterCancelSummary,
  type PaidAfterCancelTiming,
  type SiteOrderFinanceState,
} from "@/features/orders/paid-after-cancel";

/**
 * JON-222 rev4/4b — avisos de pedido cancelado com pagamento aprovado
 * (pago antes ou depois de cancelar).
 * Componentes de servidor, sem estado: texto e ícone dizem o que é (não só
 * a cor), e as cores vêm dos tokens `error-container`, que acompanham o
 * tema claro e o escuro com contraste alto.
 */

/** Marcação na lista de pedidos (linha da tabela e card do celular). */
export function PaidAfterCancelBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-error/40 bg-error-container px-2 py-0.5 font-label text-label-sm text-on-error-container"
      data-testid="paid-after-cancel-badge"
    >
      <span aria-hidden="true" className="material-symbols-outlined text-[16px]">
        payments
      </span>
      {PAID_AFTER_CANCEL_BADGE}
    </span>
  );
}

/** Aviso destacado no topo do pedido. */
export function PaidAfterCancelAlert({
  timing,
  viaGateway,
  amountLabel,
  finance,
}: {
  timing: PaidAfterCancelTiming;
  viaGateway: boolean;
  amountLabel: string;
  finance: SiteOrderFinanceState;
}) {
  const copy = paidAfterCancelCopy(timing, viaGateway, finance);
  return (
    <section
      aria-labelledby="paid-after-cancel-title"
      className="rounded-xl border-2 border-error/50 bg-error-container p-4 text-on-error-container md:p-5"
      data-testid="paid-after-cancel-alert"
      role="alert"
    >
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className="material-symbols-outlined mt-0.5 shrink-0">
          warning
        </span>
        <h2 className="min-w-0 break-words font-headline text-headline-sm" id="paid-after-cancel-title">
          {copy.title}
        </h2>
      </div>
      <p className="mt-2 font-body text-body-md">
        Valor do pedido: <strong>{amountLabel}</strong>. {copy.facts}
      </p>
      <p className="mt-2 font-body text-body-md font-semibold">O que fazer: {copy.action}</p>
      <p className="mt-2 font-body text-body-sm">{copy.clears}</p>
    </section>
  );
}

/** Item no resumo do painel, com link para a lista filtrada. Só aparece com pelo menos 1 pedido. */
export function PaidAfterCancelDashboardCard({ count }: { count: number }) {
  return (
    <section
      aria-labelledby="paid-after-cancel-summary"
      className="flex flex-col gap-3 rounded-xl border-2 border-error/50 bg-error-container p-4 text-on-error-container sm:flex-row sm:items-center sm:justify-between"
      data-testid="paid-after-cancel-card"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span aria-hidden="true" className="material-symbols-outlined mt-0.5 shrink-0">
          warning
        </span>
        <div className="min-w-0">
          <h2 className="font-body text-body-lg font-bold" id="paid-after-cancel-summary">
            {paidAfterCancelSummary(count)}
          </h2>
          <p className="font-body text-body-sm">
            O dinheiro entrou, mas o pedido está cancelado. Confira e devolva o valor ao cliente ou combine com ele.
          </p>
        </div>
      </div>
      <Link
        className="shrink-0 rounded-lg border border-current px-4 py-2 text-center font-label text-label-md underline-offset-2 hover:underline"
        href={PAID_AFTER_CANCEL_HREF}
      >
        Ver pedidos
      </Link>
    </section>
  );
}
