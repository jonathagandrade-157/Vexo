import type { PurchaseInfo } from "@/features/storefront/purchase-info-logic";

/**
 * JON-222 ordem visual 1 — bloco curto junto do botão de comprar: como o
 * cliente recebe e como paga, só com o que a loja já cadastrou
 * (`buildPurchaseInfo`). Sem dado, a linha não aparece; sem nenhuma das
 * duas, o bloco não aparece.
 */
export function ProductPurchaseInfo({ info }: { info: PurchaseInfo }) {
  if (!info.delivery && !info.payment) return null;
  return (
    // JON-222 visual 3 — bloco nativo que abre e fecha (aberto de início), sem JavaScript.
    <details className="group rounded-xl border border-outline-variant/40 bg-surface-container-low" data-testid="product-purchase-info" open>
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-3 font-body text-body-md font-semibold text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)] [&::-webkit-details-marker]:hidden">
        Entrega e pagamento
        <span aria-hidden="true" className="material-symbols-outlined text-[20px] transition-transform group-open:rotate-180">
          expand_more
        </span>
      </summary>
      <div className="flex flex-col gap-3 px-4 pb-4">
      {info.delivery ? (
        <div className="flex items-start gap-3" data-testid="product-purchase-delivery">
          <span aria-hidden="true" className="material-symbols-outlined mt-0.5 text-[20px] text-[var(--store-primary-text)]">
            local_shipping
          </span>
          <div className="min-w-0">
            <p className="font-body text-body-sm font-semibold text-on-surface">{info.delivery.title}</p>
            <ul className="font-body text-body-sm text-on-surface-variant">
              {info.delivery.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {info.delivery.more > 0 ? (
              <p className="font-body text-body-sm text-on-surface-variant">
                + {info.delivery.more} {info.delivery.more === 1 ? "opção" : "opções"} no checkout
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
      {info.payment ? (
        <div className="flex items-start gap-3" data-testid="product-purchase-payment">
          <span aria-hidden="true" className="material-symbols-outlined mt-0.5 text-[20px] text-[var(--store-primary-text)]">
            payments
          </span>
          <div className="min-w-0">
            <p className="font-body text-body-sm font-semibold text-on-surface">Pagamento</p>
            <p className="font-body text-body-sm text-on-surface-variant">{info.payment}</p>
          </div>
        </div>
      ) : null}
      </div>
    </details>
  );
}
