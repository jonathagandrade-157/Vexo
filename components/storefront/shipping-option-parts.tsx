import { describeOption, ownDeliveryNoticeText } from "@/features/shipping/options-view";
import { businessDaysLabel } from "@/lib/br/business-days";
import type { OwnDeliveryNotice, ShippingQuoteOption } from "@/lib/shipping/provider";

/** F-1a — pedaços compartilhados por produto, carrinho e checkout: a mesma descrição da opção de entrega em todos. */

const TYPE_ICON: Record<ShippingQuoteOption["type"], string> = { flat_rate: "🚚", own_delivery: "🚚", pickup: "🏪", melhor_envio: "🚚" };

export function ShippingOptionText({ option }: { option: ShippingQuoteOption }) {
  const view = describeOption(option, businessDaysLabel);
  return (
    <span className="flex min-w-0 flex-col">
      <span className="font-body text-body-sm text-on-surface [overflow-wrap:anywhere]" data-testid="shipping-option-title">
        <span aria-hidden="true">{TYPE_ICON[option.type]}</span> {view.title}
      </span>
      {view.detail ? (
        <span className="font-body text-body-sm text-on-surface-variant [overflow-wrap:anywhere]" data-testid="shipping-option-detail">
          {view.detail}
        </span>
      ) : null}
      {view.hint ? (
        <span className="font-body text-body-sm text-on-surface-variant" data-testid="shipping-option-hint">
          {view.hint}
        </span>
      ) : null}
    </span>
  );
}

export function ShippingOptionPrice({ option }: { option: ShippingQuoteOption }) {
  const view = describeOption(option, businessDaysLabel);
  return (
    <span
      className={`shrink-0 font-label text-label-md ${view.highlightFree ? "rounded-full bg-[var(--store-primary)]/10 px-2.5 py-0.5 text-[var(--store-primary-text)]" : "text-on-surface"}`}
      data-free={view.highlightFree ? "true" : undefined}
      data-testid="shipping-option-price"
    >
      {view.highlightFree ? "Frete grátis" : view.priceLabel}
    </span>
  );
}

/** A loja tem entrega própria, mas ela não serve este CEP (ou o carrinho ainda não chega ao mínimo): linha neutra, sem botão. */
export function OwnDeliveryNoticeLine({ notice }: { notice: OwnDeliveryNotice }) {
  return (
    <p className="font-body text-body-sm text-on-surface-variant" data-testid="own-delivery-notice" data-kind={notice.kind}>
      {ownDeliveryNoticeText(notice)}
    </p>
  );
}
