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
    <section
      aria-label="Entrega e pagamento"
      className="flex flex-col gap-3 rounded-xl border border-outline-variant/40 bg-surface-container-low p-4"
      data-testid="product-purchase-info"
    >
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
    </section>
  );
}
