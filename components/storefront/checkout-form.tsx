"use client";

import Link from "next/link";
import { type FormEvent, startTransition, useActionState, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useFormStatus } from "react-dom";

import { CouponFieldBody, useCartCouponAction } from "@/components/storefront/coupon-field";
import { OrderSummary, OrderSummaryItems, type OrderSummaryLine } from "@/components/storefront/order-summary";
import type { CouponFieldError } from "@/features/coupons/coupon-link";
import type { AppliedCouponView } from "@/features/coupons/coupon-view";
import { createOrderAction } from "@/features/checkout/actions";
import { resolveCheckoutAvailability } from "@/features/checkout/checkout-availability";
import { withConnectionRecovery } from "@/features/checkout/connection-recovery";
import { BRAZILIAN_STATES, initialCheckoutState } from "@/features/checkout/schema";
import type { StorePixSettings } from "@/features/checkout/pix-settings";
import type { StoreAddress } from "@/features/checkout/store-address";
import { createOrderForWhatsappAction } from "@/features/checkout/whatsapp-actions";
import { initialCheckoutWhatsappState } from "@/features/checkout/whatsapp-schema";
import type { CheckoutMode } from "@/features/settings/checkout-schema";
import { PIX_KEY_TYPE_LABELS } from "@/features/settings/pix-schema";
import { REQUESTED_PAYMENT_METHODS, REQUESTED_PAYMENT_METHOD_LABELS, type RequestedPaymentMethod } from "@/lib/whatsapp/message";
import { buttonClassName } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { SelectField } from "@/components/ui/select-field";
import { PhaseLabels } from "@/components/ui/phase-labels";
import { TextField } from "@/components/ui/text-field";
import { AbandonedCartConsent } from "@/components/storefront/abandoned-cart-consent";
import { DeliverySchedulePicker, type ScheduleChoice } from "@/components/storefront/delivery-schedule-picker";
import { OwnDeliveryNoticeLine } from "@/components/storefront/shipping-option-parts";
import type { StorefrontSchedule } from "@/features/shipping/delivery-schedule-data";
import { SCHEDULE_REFUSAL_TEXT } from "@/features/shipping/delivery-schedule";
import { describeOption } from "@/features/shipping/options-view";
import type { OwnDeliveryNotice } from "@/lib/shipping/provider";
import { businessDaysLabel } from "@/lib/br/business-days";
import { formatPrice } from "@/features/products/format-price";
import { checkoutShippingSummary, type CheckoutShippingStatus } from "@/features/storefront/checkout-shipping-summary";
import { checkoutItemCount, itemCountLabel } from "@/features/storefront/checkout-mini-summary";
import { IconCore as Icon } from "@/components/ui/icon-core";

const STATE_OPTIONS = BRAZILIAN_STATES.map((uf) => ({ value: uf, label: uf }));

interface ShippingOption {
  id: string;
  name: string;
  price: number;
  estimatedDays: number | null;
  /** D3.1: `pickup` não representa uma entrega no endereço do cliente — decide o ícone e se o formulário de endereço é exigido. */
  type: "flat_rate" | "own_delivery" | "pickup";
  /** F-1a — só na entrega própria: zona atendida, frete grátis atingido e quanto falta para ele. */
  zoneName?: string | null;
  free?: boolean;
  missingForFree?: number | null;
}

/** Espelha ShippingQuoteResult (lib/shipping/provider.ts) — o Route Handler devolve o mesmo shape em JSON. */
type ShippingQuoteResponse =
  | { status: "disabled" }
  | { status: "unavailable"; ownDelivery?: OwnDeliveryNotice }
  | { status: "invalid_zip" }
  /** D15-S.2 — rate limit do endpoint (app/api/shipping/quote/route.ts), nunca um estado de negócio. */
  | { status: "rate_limited" }
  | { status: "ok"; options: ShippingOption[]; ownDelivery?: OwnDeliveryNotice };

type ShippingQuoteState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "loaded"; result: ShippingQuoteResponse };

function checkoutShippingStatus(shippingConfigured: boolean, quote: ShippingQuoteState, selected: ShippingOption | null): CheckoutShippingStatus {
  if (!shippingConfigured) return { kind: "not_configured" };
  if (quote.kind === "idle") return { kind: "no_zip" };
  if (quote.kind === "loading") return { kind: "calculating" };
  if (quote.kind === "error") return { kind: "unavailable" };
  const { result } = quote;
  if (result.status === "disabled") return { kind: "not_configured" };
  if (result.status !== "ok" || result.options.length === 0) return { kind: "unavailable" };
  return selected ? { kind: "chosen", price: selected.price } : { kind: "needs_choice" };
}

/**
 * D3.2-A — espelha a resposta de `/api/address/cep` (que só repassa
 * `CepLookupResult` de lib/address/cep-lookup.ts). D15-S.2: `rate_limited`
 * cai naturalmente no mesmo tratamento de erro que qualquer outro
 * `status !== "ok"` já recebe abaixo (nunca precisou de um branch próprio).
 */
type CepAutofillResponse =
  | { status: "invalid_cep" }
  | { status: "not_found" }
  | { status: "rate_limited" }
  | { status: "ok"; street: string; neighborhood: string; city: string; state: string };

/**
 * D3.2-A — nunca bloqueia o checkout nem apaga o que o cliente já digitou:
 * "error" só liga um aviso amigável, os campos continuam exatamente como
 * estavam (edição manual sempre possível, em qualquer estado).
 */
const subscribeNever = () => () => {};

type CepAutofillState = "idle" | "loading" | "error" | "done";

function SubmitButton({ disabled, label, submitting }: { disabled: boolean; label: string; submitting: boolean }) {
  // `useFormStatus` cobre o envio nativo (antes de hidratar); `submitting`
  // cobre o envio direto à Action feito depois da hidratação (JON-222).
  const { pending: nativePending } = useFormStatus();
  const pending = submitting || nativePending;
  return (
    <>
      {/* JON-222 visual 6 — botão base da loja; trabalhando com spinner, largura fixa entre os rótulos. */}
      <button
        className={buttonClassName({ surface: "store", fullWidth: true, className: "min-h-12" })}
        data-phase={pending ? "working" : "ready"}
        data-testid="checkout-submit"
        disabled={disabled || pending}
        type="submit"
      >
        <PhaseLabels pendingLabel="Finalizando…" phase={pending ? "working" : "ready"}>
          {label}
        </PhaseLabels>
      </button>
      <span aria-live="polite" className="sr-only" role="status">
        {pending ? "Finalizando…" : ""}
      </span>
    </>
  );
}

function formatBRL(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/**
 * Seção de entrega (Etapa 12) — dispara a cotação (`/api/shipping/quote`)
 * quando o CEP chega a 8 dígitos, mesmo campo já existente no endereço
 * (não duplica um segundo campo de CEP). O preço nunca é calculado aqui:
 * só exibido a partir do que o servidor devolveu — o valor final é
 * sempre revalidado de novo no servidor ao criar o pedido
 * (features/checkout/actions.ts / whatsapp-actions.ts). Compartilhada
 * pelos dois caminhos (pagar online / WhatsApp) — entrega não muda com o
 * canal de pagamento.
 */
function ShippingSection({
  quote,
  selectedId,
  onSelect,
}: {
  quote: ShippingQuoteState;
  selectedId: string | null;
  onSelect: (option: ShippingOption) => void;
}) {
  if (quote.kind === "idle") {
    return <p className="font-body text-body-sm text-on-surface-variant">Informe o CEP acima para calcular o frete.</p>;
  }
  if (quote.kind === "loading") {
    return <p className="font-body text-body-sm text-on-surface-variant">Calculando frete…</p>;
  }
  if (quote.kind === "error") {
    return (
      <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error">
        Não foi possível calcular o frete agora. Tente novamente em instantes.
      </p>
    );
  }

  const { result } = quote;

  if (result.status === "invalid_zip") {
    return <p className="font-body text-body-sm text-error">CEP inválido.</p>;
  }
  if (result.status === "disabled") {
    return (
      <p className="font-body text-body-sm text-on-surface-variant">
        Esta loja não configura frete pelo checkout — a entrega será combinada diretamente com o vendedor.
      </p>
    );
  }
  if (result.status === "unavailable") {
    return (
      <div className="flex flex-col gap-2">
        {result.ownDelivery ? <OwnDeliveryNoticeLine notice={result.ownDelivery} /> : null}
        <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error">
          Nenhuma opção de entrega disponível para este CEP no momento.
        </p>
      </div>
    );
  }
  if (result.status === "rate_limited") {
    return (
      <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error">
        Muitas tentativas em pouco tempo. Aguarde um instante e tente novamente.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {result.options.map((option) => (
        <label
          className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-4 py-3 transition-colors ${
            selectedId === option.id ? "border-[var(--store-primary)]/50 bg-[var(--store-primary)]/10" : "border-outline-variant/40 bg-surface-container-lowest"
          }`}
          key={option.id}
        >
          <span className="flex items-center gap-3">
            <input
              checked={selectedId === option.id}
              className="h-4 w-4 accent-[var(--store-primary)]"
              name="shippingOption"
              onChange={() => onSelect(option)}
              type="radio"
            />
            <OptionText option={option} />
          </span>
          <span className="font-label text-label-md text-on-surface" data-free={option.free ? "true" : undefined}>{formatShippingPrice(option.price)}</span>
        </label>
      ))}
      {result.ownDelivery ? <OwnDeliveryNoticeLine notice={result.ownDelivery} /> : null}
    </div>
  );
}

/** Descrição da opção: a entrega própria mostra prazo ("hoje", "amanhã"), zona e quanto falta para o frete grátis; as demais mantêm o texto de sempre. */
function OptionText({ option }: { option: ShippingOption }) {
  const own = option.type === "own_delivery" && option.zoneName !== undefined ? describeOption(option, businessDaysLabel) : null;
  return (
    <span className="flex min-w-0 flex-col">
      <span className="font-body text-body-sm text-on-surface [overflow-wrap:anywhere]">
        {SHIPPING_TYPE_ICON[option.type]} {option.name}
      </span>
      {own ? (
        <>
          {own.detail ? <span className="font-body text-body-sm text-on-surface-variant" data-testid="shipping-option-detail">{own.detail}</span> : null}
          {own.hint ? <span className="font-body text-body-sm text-on-surface-variant" data-testid="shipping-option-hint">{own.hint}</span> : null}
        </>
      ) : option.type === "pickup" ? (
        <span className="font-body text-body-sm text-on-surface-variant">Retirada em: endereço da loja</span>
      ) : option.estimatedDays ? (
        <span className="font-body text-body-sm text-on-surface-variant">Até {businessDaysLabel(option.estimatedDays)}</span>
      ) : null}
    </span>
  );
}

/** D3.1 §9: ícone por modalidade — 🚚 entrega (flat_rate/own_delivery, mesma aparência), 🏪 retirada na loja. */
const SHIPPING_TYPE_ICON: Record<ShippingOption["type"], string> = {
  flat_rate: "🚚",
  own_delivery: "🚚",
  pickup: "🏪",
};

function formatShippingPrice(price: number): string {
  return price === 0 ? "Grátis" : formatBRL(price);
}

const PAYMENT_METHOD_ICON: Record<RequestedPaymentMethod, string> = {
  pix: "bolt",
  cash: "payments",
  card: "credit_card",
};

/** Copia a chave PIX para a área de transferência — nenhum dado sai do navegador, é só um utilitário de UX. */
/**
 * Fase D2-B (revisão final). Bloco exibido quando PIX é escolhido — a
 * chave/nome do recebedor vêm sempre de `pixSettings` (prop resolvida no
 * servidor, `features/checkout/pix-settings.ts`), nunca digitados/
 * aceitos aqui. Se a loja não configurou PIX, avisa em vez de deixar o
 * cliente escolher uma opção sem chave nenhuma (prompt §32).
 */
function PixInstructions({ pixSettings, total }: { pixSettings: StorePixSettings | null; total: number }) {
  if (!pixSettings) {
    return (
      <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error">
        Esta loja ainda não configurou uma chave Pix. Escolha outra forma de pagamento.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-4">
      <p className="font-label text-label-md text-on-surface">💠 Pagamento via Pix</p>
      <div>
        <p className="font-body text-body-sm text-on-surface-variant">Total do pedido</p>
        <p className="font-headline text-headline-sm text-on-surface">{formatBRL(total)}</p>
      </div>
      <div>
        <p className="font-body text-body-sm text-on-surface-variant">
          Chave Pix da loja ({PIX_KEY_TYPE_LABELS[pixSettings.pixKeyType]}) — {pixSettings.recipientName}
        </p>
        <p className="break-all font-label text-label-md text-on-surface">{pixSettings.pixKey}</p>
      </div>
      <CopyButton
        copiedAnnouncement="Chave Pix copiada."
        copiedLabel="Chave copiada"
        data-testid="checkout-pix-copy"
        failedNotice="Não deu para copiar. Selecione a chave acima e copie."
        label="Copiar chave Pix"
        surface="store"
        value={pixSettings.pixKey}
      />
      <ol className="list-decimal space-y-1 pl-5 font-body text-body-sm text-on-surface-variant">
        <li>Copie a chave Pix.</li>
        <li>Faça o pagamento pelo aplicativo do seu banco.</li>
        <li>Clique em finalizar para enviar o pedido pelo WhatsApp.</li>
        <li>Anexe o comprovante diretamente na conversa do WhatsApp.</li>
      </ol>
    </div>
  );
}

/**
 * Fase D2-B (revisão final). "Precisa de troco?" — quando "Sim", exige o
 * valor que o cliente vai pagar (nunca o troco em si, calculado só para
 * exibição). A validação de verdade (cobre o total real) é sempre
 * refeita no servidor antes de criar o pedido — isto aqui é só UX.
 */
function CashChangeSection({ total, error }: { total: number; error?: string }) {
  const [wantsChange, setWantsChange] = useState<"no" | "yes">("no");
  const [changeFor, setChangeFor] = useState("");
  const changeForNumber = Number(changeFor.replace(",", "."));
  const changeDue = wantsChange === "yes" && changeForNumber > 0 ? changeForNumber - total : null;

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-4">
      <p className="font-label text-label-md text-on-surface">Precisa de troco?</p>
      <div className="flex gap-4">
        <label className="flex items-center gap-2">
          <input
            checked={wantsChange === "no"}
            className="h-4 w-4 accent-[var(--store-primary)]"
            onChange={() => setWantsChange("no")}
            type="radio"
          />
          <span className="font-body text-body-sm text-on-surface">Não</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            checked={wantsChange === "yes"}
            className="h-4 w-4 accent-[var(--store-primary)]"
            onChange={() => setWantsChange("yes")}
            type="radio"
          />
          <span className="font-body text-body-sm text-on-surface">Sim</span>
        </label>
      </div>

      {wantsChange === "yes" ? (
        <div className="flex flex-col gap-2">
          <TextField
            error={error}
            icon="payments"
            id="cashChangeFor"
            label="Troco para quanto?"
            name="cashChangeFor"
            onChange={setChangeFor}
            placeholder="R$ 0,00"
          />
          {changeDue !== null && changeDue >= 0 ? (
            <p className="font-body text-body-sm text-on-surface-variant">
              Troco necessário: <strong className="text-on-surface">{formatBRL(changeDue)}</strong>
            </p>
          ) : null}
        </div>
      ) : (
        // name="cashChangeFor" só existe no DOM quando "Sim" é escolhido —
        // "Não" nunca envia nenhum valor de troco (o servidor trata a
        // ausência do campo como "sem troco", nunca lê um valor de um
        // campo desabilitado/oculto).
        <p className="font-body text-body-sm text-on-surface-variant">Você pagará o valor exato do pedido.</p>
      )}
    </div>
  );
}

/**
 * Fase D2-B (revisão final). Seleção obrigatória entre PIX/Dinheiro/
 * Cartão — nunca "combinar com a loja"/texto livre. Só aparece no
 * caminho WhatsApp.
 */
function PaymentPreferenceSection({
  pixSettings,
  total,
  paymentError,
  cashChangeError,
}: {
  pixSettings: StorePixSettings | null;
  total: number;
  paymentError?: string;
  cashChangeError?: string;
}) {
  const [selected, setSelected] = useState<RequestedPaymentMethod | null>(null);

  return (
    <section className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
      <h2 className="mb-4 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
        <Icon name="payments" size={24} className="text-[var(--store-primary-text)]" />
        Como deseja pagar?
      </h2>
      <div className="flex flex-col gap-2">
        {REQUESTED_PAYMENT_METHODS.map((method) => (
          <label
            className="flex cursor-pointer items-center gap-3 rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-4 py-3 transition-colors has-[:checked]:border-[var(--store-primary)]/50 has-[:checked]:bg-[var(--store-primary)]/10"
            key={method}
          >
            <input
              className="h-4 w-4 accent-[var(--store-primary)]"
              name="paymentPreference"
              onChange={() => setSelected(method)}
              type="radio"
              value={method}
            />
            <Icon name={PAYMENT_METHOD_ICON[method]} size={20} className="text-[var(--store-primary-text)]" />
            <span className="font-body text-body-sm text-on-surface">{REQUESTED_PAYMENT_METHOD_LABELS[method]}</span>
          </label>
        ))}
      </div>
      {paymentError ? (
        <p className="mt-2 font-body text-body-sm text-error" role="alert">
          {paymentError}
        </p>
      ) : null}

      {selected === "pix" ? (
        <div className="mt-4">
          <PixInstructions pixSettings={pixSettings} total={total} />
        </div>
      ) : null}
      {selected === "cash" ? (
        <div className="mt-4">
          <CashChangeSection error={cashChangeError} total={total} />
        </div>
      ) : null}

      <p className="mt-3 font-body text-body-sm text-on-surface-variant">
        Essa é apenas uma preferência de pagamento. A confirmação será combinada diretamente com a loja pelo WhatsApp.
      </p>
    </section>
  );
}

/** Alterna entre os dois caminhos, só quando os dois estão disponíveis (checkout_mode='both' com Mercado Pago conectado). */
function PathToggle({ selected, onSelect }: { selected: "online" | "whatsapp"; onSelect: (path: "online" | "whatsapp") => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {(
        [
          { path: "online" as const, icon: "credit_card", title: "Pagar online", description: "Finalize o pagamento agora, direto na loja." },
          { path: "whatsapp" as const, icon: "chat", title: "Pedir pelo WhatsApp", description: "Envie seu pedido e combine o pagamento com a loja." },
        ]
      ).map((option) => (
        <button
          className={`flex flex-col items-start gap-1 rounded-xl border px-4 py-3 text-left transition-colors ${
            selected === option.path ? "border-[var(--store-primary)]/50 bg-[var(--store-primary)]/10" : "border-outline-variant/40 bg-surface-container-lowest"
          }`}
          key={option.path}
          onClick={() => onSelect(option.path)}
          type="button"
        >
          <span className="flex items-center gap-2 font-label text-label-md text-on-surface">
            <Icon name={option.icon} size={20} className="text-[var(--store-primary-text)]" />
            {option.title}
          </span>
          <span className="font-body text-body-sm text-on-surface-variant">{option.description}</span>
        </button>
      ))}
    </div>
  );
}

/** Formulário único com seções (não um wizard) — mesmo padrão já usado em product-form.tsx (painel), não um design novo (prompt Etapa 10 §3/§18). */
export function CheckoutForm({
  storeSlug,
  items,
  subtotal,
  hasUnavailableItems,
  checkoutMode,
  gatewayConnected,
  pixSettings,
  storeAddress,
  whatsappPhone,
  shippingConfigured,
  coupon = null,
  couponFieldError = null,
  abandonedCartRecovery = false,
  deliverySchedule = null,
}: {
  storeSlug: string;
  items: OrderSummaryLine[];
  subtotal: number;
  hasUnavailableItems: boolean;
  checkoutMode: CheckoutMode;
  gatewayConnected: boolean;
  pixSettings: StorePixSettings | null;
  storeAddress: StoreAddress | null;
  /** D14.1 — mesmo dado já público no rodapé da loja (link de contato `wa.me`), usado aqui só para decidir, junto com `resolveCheckoutAvailability`, se o fallback WhatsApp existe. */
  whatsappPhone: string | null;
  /** Frete ligado no checkout (`shipping_settings.enabled`); desligado = "A combinar com a loja" no resumo. */
  shippingConfigured: boolean;
  /** Cupom gravado no carrinho, conferido contra o subtotal atual (o pedido confere de novo). */
  coupon?: AppliedCouponView | null;
  /** Erro do campo do cupom num envio sem JavaScript, trazido pelo redirect. */
  couponFieldError?: CouponFieldError | null;
  /** K5 — o plano da loja inclui o lembrete de carrinho: mostra a caixa de aceite (começa desmarcada). */
  abandonedCartRecovery?: boolean;
  /** F-1b — a loja agenda a entrega própria: dia e faixa obrigatórios quando esta modalidade é escolhida (`null` = não agenda). */
  deliverySchedule?: StorefrontSchedule | null;
}) {
  const couponFormId = useId();
  const [couponState, couponFormAction, couponPending] = useCartCouponAction(storeSlug);
  // D14.1 — o que a loja realmente oferece AGORA, sempre pela mesma
  // função pura da página de checkout (features/checkout/
  // checkout-availability.ts) — nunca uma segunda conta feita aqui à
  // parte. Decisão espelhada só para UI — a autoridade real está nas
  // Actions (createOrderAction/createOrderForWhatsappAction), que
  // revalidam tudo de novo no servidor.
  const { onlineAllowed, whatsappAllowed, isWhatsappFallback } = resolveCheckoutAvailability(
    checkoutMode,
    gatewayConnected,
    whatsappPhone,
  );
  const showToggle = onlineAllowed && whatsappAllowed;

  const [selectedPath, setSelectedPath] = useState<"online" | "whatsapp">(onlineAllowed ? "online" : "whatsapp");

  // JON-222 — o HTML do servidor mantém a Server Action pura (o formulário
  // continua enviando sem JavaScript); depois de hidratar, a mesma Action
  // passa por `withConnectionRecovery`, que troca a tela genérica de erro
  // por um aviso em linha quando a resposta se perde, mantendo os dados.
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);

  const onlineAction = useMemo(() => createOrderAction.bind(null, storeSlug), [storeSlug]);
  const guardedOnlineAction = useMemo(() => withConnectionRecovery(onlineAction), [onlineAction]);
  const [onlineState, onlineFormAction, onlinePending] = useActionState(hydrated ? guardedOnlineAction : onlineAction, initialCheckoutState);

  const whatsappAction = useMemo(() => createOrderForWhatsappAction.bind(null, storeSlug), [storeSlug]);
  const guardedWhatsappAction = useMemo(() => withConnectionRecovery(whatsappAction), [whatsappAction]);
  const [whatsappState, whatsappFormAction, whatsappPending] = useActionState(
    hydrated ? guardedWhatsappAction : whatsappAction,
    initialCheckoutWhatsappState,
  );

  const activeState = selectedPath === "online" ? onlineState : whatsappState;
  const activeFormAction = selectedPath === "online" ? onlineFormAction : whatsappFormAction;
  const submitting = selectedPath === "online" ? onlinePending : whatsappPending;

  // JON-222 — com JavaScript, o envio chama a Action direto numa transição
  // em vez de passar pela Action de formulário do React 19, que limpa os
  // campos não controlados ao terminar. Assim, num erro (estoque, validação
  // ou resposta perdida) o comprador mantém tudo o que digitou e pode
  // reenviar. Sem JavaScript, o `<form action>` nativo segue igual.
  function handleHydratedSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const formData = new FormData(event.currentTarget);
    // F-1b — entrega própria com agendamento: sem dia e faixa escolhidos não envia (o servidor recusa do mesmo jeito).
    if (selectedOption?.type === "own_delivery" && deliverySchedule && !formData.get("scheduledSlot")) {
      setScheduleError(SCHEDULE_REFUSAL_TEXT.required ?? null);
      document.querySelector<HTMLElement>("[data-testid=delivery-schedule]")?.scrollIntoView({ block: "center" });
      return;
    }
    startTransition(() => activeFormAction(formData));
  }

  const [quote, setQuote] = useState<ShippingQuoteState>({ kind: "idle" });
  const [selectedOption, setSelectedOption] = useState<ShippingOption | null>(null);
  const [scheduleChoice, setScheduleChoice] = useState<ScheduleChoice | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const requestZipRef = useRef<string | null>(null);
  // F-1b — recusa do servidor sobre dia/horário (lotou, já passou…): aparece junto do seletor, não duas vezes.
  const schedulePickerShown = selectedOption?.type === "own_delivery" && deliverySchedule !== null;
  const serverScheduleMessage =
    activeState.status === "error" && activeState.message && Object.values(SCHEDULE_REFUSAL_TEXT).includes(activeState.message) ? activeState.message : null;

  // D3.2-A — autofill de endereço pelo CEP. Estado controlado só para
  // estes 4 campos (os únicos preenchíveis automaticamente); o resto do
  // formulário continua não controlado, como sempre. Nunca são limpos em
  // caso de falha — só atualizados quando a consulta realmente encontra
  // um endereço, preservando o que o cliente já tiver digitado.
  const [addressAutofill, setAddressAutofill] = useState({ street: "", neighborhood: "", city: "", state: "" });
  const [cepAutofillStatus, setCepAutofillStatus] = useState<CepAutofillState>("idle");
  const autofillZipRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      requestZipRef.current = null;
      autofillZipRef.current = null;
    };
  }, []);

  function handleZipChange(rawValue: string) {
    const digits = rawValue.replace(/\D/g, "");
    setSelectedOption(null);

    if (digits.length !== 8) {
      requestZipRef.current = null;
      autofillZipRef.current = null;
      setQuote({ kind: "idle" });
      setCepAutofillStatus("idle");
      return;
    }

    requestZipRef.current = digits;
    setQuote({ kind: "loading" });

    fetch(`/api/shipping/quote?slug=${encodeURIComponent(storeSlug)}&zip=${digits}`)
      .then((res) => res.json() as Promise<ShippingQuoteResponse>)
      .then((result) => {
        if (requestZipRef.current !== digits) return; // resposta de um CEP já substituído — ignora (evita corrida CEP A/B).
        setQuote({ kind: "loaded", result });
        if (result.status === "ok" && result.options.length > 0) {
          setSelectedOption(result.options[0]!);
        }
      })
      .catch(() => {
        if (requestZipRef.current !== digits) return;
        setQuote({ kind: "error" });
      });

    // Independente da cotação de frete acima — uma falha aqui nunca deve
    // afetar a seleção de modalidade, e vice-versa (D3.2-A: "sem
    // regressão no sistema de frete atual").
    autofillZipRef.current = digits;
    setCepAutofillStatus("loading");

    fetch(`/api/address/cep?cep=${digits}`)
      .then((res) => res.json() as Promise<CepAutofillResponse>)
      .then((result) => {
        if (autofillZipRef.current !== digits) return;
        if (result.status !== "ok") {
          setCepAutofillStatus("error");
          return;
        }
        setAddressAutofill({ street: result.street, neighborhood: result.neighborhood, city: result.city, state: result.state });
        setCepAutofillStatus("done");
      })
      .catch(() => {
        if (autofillZipRef.current !== digits) return;
        setCepAutofillStatus("error");
      });
  }

  const isPickupSelected = selectedOption?.type === "pickup";
  const shippingBlocksSubmit =
    quote.kind === "loading" ||
    (quote.kind === "loaded" &&
      (quote.result.status === "unavailable" || (quote.result.status === "ok" && !selectedOption)));
  // JON-222 visual 1: o resumo só afirma o frete que se sabe (ver checkout-shipping-summary.ts).
  const shippingStatus = checkoutShippingStatus(shippingConfigured, quote, selectedOption);
  const baseShippingSummary = checkoutShippingSummary(shippingStatus, formatPrice);
  // Cupom: a mesma conta do pedido (checkout_cart_secure_v2). Desconto nos
  // produtos; frete grátis zera o frete escolhido. O servidor é quem decide.
  // Frete grátis com retirada ou entrega sem custo: não há frete a zerar, e o
  // pedido recusaria o cupom (coupon_no_shipping). Avisa antes do envio e não
  // manda o código; o pedido segue sem ele.
  const freeShippingUnusable = coupon?.ok === true && coupon.kind === "free_shipping" && shippingStatus.kind === "chosen" && shippingStatus.price <= 0;
  const appliedCoupon = coupon?.ok && !freeShippingUnusable ? coupon : null;
  const couponView =
    coupon && freeShippingUnusable
      ? { ...coupon, ok: false, tone: "error" as const, warning: `O cupom ${coupon.code} é de frete grátis, e a entrega escolhida não tem frete a pagar. O pedido segue sem o cupom.` }
      : coupon;
  const discountTotal = appliedCoupon && appliedCoupon.kind !== "free_shipping" ? appliedCoupon.discount : 0;
  const shippingSummary =
    appliedCoupon?.kind === "free_shipping" && shippingStatus.kind === "chosen" && shippingStatus.price > 0
      ? { ...baseShippingSummary, shippingText: `Grátis (cupom ${appliedCoupon.code})`, shippingTotal: 0 }
      : baseShippingSummary;
  const total = subtotal - discountTotal + shippingSummary.shippingTotal;
  const submitDisabled = hasUnavailableItems || shippingBlocksSubmit;
  const itemCount = checkoutItemCount(items);

  return (
    <>
    <form action={activeFormAction} className="grid grid-cols-1 gap-8 lg:grid-cols-3" onSubmit={hydrated ? handleHydratedSubmit : undefined}>
      {appliedCoupon ? <input name="couponCode" type="hidden" value={appliedCoupon.code} /> : null}
      {/*
        JON-222 ordem visual 2 (C) — no celular o comprador vê o que compra e
        quanto custa desde o topo. <details> nativo: abre sem JavaScript e o
        leitor de tela anuncia aberto/fechado. Total e rótulo são os mesmos
        valores do resumo completo do fim (uma conta só, logo acima).
      */}
      <details className="group rounded-xl border border-outline-variant/20 bg-surface-container-low lg:hidden" data-testid="checkout-mini-summary">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-xl px-4 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)] [&::-webkit-details-marker]:hidden">
          <span className="flex min-w-0 items-center gap-2 font-body text-body-sm text-on-surface">
            <Icon name="expand_more" size={22} className="text-on-surface-variant transition-transform group-open:rotate-180" />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate">Resumo do pedido</span>
              <span className="text-on-surface-variant" data-testid="checkout-mini-summary-count">
                {itemCountLabel(itemCount)}
              </span>
            </span>
          </span>
          <span className="flex flex-shrink-0 flex-col items-end leading-tight">
            <span className="whitespace-nowrap font-body text-body-sm text-on-surface-variant" data-testid="checkout-mini-summary-total-label">
              {shippingSummary.totalLabel}
            </span>
            <span className="whitespace-nowrap font-label text-label-lg text-on-surface" data-testid="checkout-mini-summary-total">
              {formatPrice(total)}
            </span>
          </span>
        </summary>
        <div className="border-t border-outline-variant/20 px-4 py-3">
          <OrderSummaryItems items={items} showThumbnails />
        </div>
      </details>

      <div className="flex flex-col gap-6 lg:col-span-2">
        {/*
          D14.1 — só aparece quando o WhatsApp está sendo oferecido como
          substituto do checkout online (loja `vexo` sem gateway
          conectado), nunca nos modos `whatsapp`/`both` (onde pedir pelo
          WhatsApp já é um caminho normal, não uma exceção que precisa
          de explicação). Contexto, não bloqueio — o cliente já está no
          único formulário disponível.
        */}
        {isWhatsappFallback ? (
          <p className="rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-4 py-3 font-body text-body-sm text-on-surface-variant">
            Pagamento online indisponível no momento. Você pode finalizar seu pedido pelo WhatsApp — a loja confirma o
            pagamento diretamente com você.
          </p>
        ) : null}

        {showToggle ? <PathToggle onSelect={setSelectedPath} selected={selectedPath} /> : null}

        <section className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
          <h2 className="mb-4 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
            <Icon name="person" size={24} className="text-[var(--store-primary-text)]" />
            Identificação
          </h2>
          <div className="flex flex-col gap-4">
            <TextField
              autoComplete="name"
              error={activeState.fieldErrors?.customerName}
              icon="person"
              id="customerName"
              label="Nome completo"
              name="customerName"
              placeholder="Seu nome completo"
            />
            <TextField
              autoComplete="email"
              error={activeState.fieldErrors?.customerEmail}
              icon="mail"
              id="customerEmail"
              label="E-mail"
              name="customerEmail"
              placeholder="voce@email.com"
              type="email"
            />
            <TextField
              autoComplete="tel"
              error={activeState.fieldErrors?.customerPhone}
              icon="call"
              id="customerPhone"
              label="Telefone / WhatsApp"
              name="customerPhone"
              placeholder="(11) 91234-5678"
              type="tel"
            />
            {abandonedCartRecovery ? <AbandonedCartConsent storeSlug={storeSlug} /> : null}
          </div>
        </section>

        <section className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
          <h2 className="mb-4 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
            <Icon name="local_shipping" size={24} className="text-[var(--store-primary-text)]" />
            {isPickupSelected ? "Endereço de retirada" : "Endereço de entrega"}
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField
              autoComplete="postal-code"
              error={activeState.fieldErrors?.zip}
              icon="pin_drop"
              id="zip"
              label="CEP"
              name="zip"
              onChange={handleZipChange}
              placeholder="00000-000"
              required={!isPickupSelected}
            />
          </div>

          {/*
            D3.2-A: nunca bloqueia o checkout — só um aviso amigável, sem
            apagar nada que o cliente já tenha digitado. "loading" não tem
            texto próprio (não vale a pena um "Buscando endereço…" para
            uma consulta tipicamente instantânea, mesmo padrão de
            silêncio já usado no autofill do CEP da loja em Configurações).
          */}
          {!isPickupSelected && cepAutofillStatus === "error" ? (
            <p className="mt-2 font-body text-body-sm text-on-surface-variant">
              Não conseguimos preencher o endereço automaticamente. Preencha os campos abaixo manualmente.
            </p>
          ) : null}

          {/*
            D3.1 §2/§7: retirada na loja não pede endereço do cliente — os
            5 campos abaixo somem do DOM (não só ficam desabilitados),
            então nada é enviado por engano; o endereço mostrado é sempre
            o da loja (tenants.address_*), nunca digitado aqui. O CEP
            continua visível: é só o gatilho da cotação de frete, nunca é
            enviado como endereço do cliente quando a modalidade é pickup
            (o Server Action descarta esse campo por completo nesse caso).
          */}
          {isPickupSelected ? (
            <div className="mt-4 rounded-lg border border-outline-variant/40 bg-surface-container-lowest p-4">
              {storeAddress ? (
                <p className="font-body text-body-sm text-on-surface">
                  {storeAddress.street}, {storeAddress.number}
                  {storeAddress.complement ? ` — ${storeAddress.complement}` : ""}
                  <br />
                  {storeAddress.neighborhood} — {storeAddress.city}/{storeAddress.state}
                  <br />
                  CEP {storeAddress.zip.replace(/^(\d{5})(\d{3})$/, "$1-$2")}
                </p>
              ) : (
                <p className="font-body text-body-sm text-error">
                  Esta loja ainda não configurou o endereço de retirada. Escolha outra opção de entrega.
                </p>
              )}
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField
                autoComplete="address-line2"
                error={activeState.fieldErrors?.number}
                icon="tag"
                id="number"
                label="Número"
                name="number"
                placeholder="123"
              />
              <div className="sm:col-span-2">
                <TextField
                  autoComplete="address-line1"
                  error={activeState.fieldErrors?.street}
                  icon="signpost"
                  id="street"
                  label="Endereço"
                  name="street"
                  onChange={(v) => setAddressAutofill((prev) => ({ ...prev, street: v }))}
                  placeholder="Rua, avenida…"
                  value={addressAutofill.street}
                />
              </div>
              <div className="sm:col-span-2">
                <TextField
                  error={activeState.fieldErrors?.complement}
                  icon="apartment"
                  id="complement"
                  label="Complemento (opcional)"
                  name="complement"
                  placeholder="Apto, bloco…"
                  required={false}
                />
              </div>
              <TextField
                error={activeState.fieldErrors?.neighborhood}
                icon="location_city"
                id="neighborhood"
                label="Bairro"
                name="neighborhood"
                onChange={(v) => setAddressAutofill((prev) => ({ ...prev, neighborhood: v }))}
                placeholder="Bairro"
                value={addressAutofill.neighborhood}
              />
              <TextField
                autoComplete="address-level2"
                error={activeState.fieldErrors?.city}
                icon="location_city"
                id="city"
                label="Cidade"
                name="city"
                onChange={(v) => setAddressAutofill((prev) => ({ ...prev, city: v }))}
                placeholder="Cidade"
                value={addressAutofill.city}
              />
              <SelectField
                error={activeState.fieldErrors?.state}
                id="state"
                label="Estado"
                name="state"
                onChange={(v) => setAddressAutofill((prev) => ({ ...prev, state: v }))}
                options={STATE_OPTIONS}
                placeholder="UF"
                value={addressAutofill.state}
              />
            </div>
          )}
        </section>

        <section className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
          <h2 className="mb-4 flex items-center gap-2 font-headline text-headline-sm text-on-surface">
            <Icon name="local_shipping" size={24} className="text-[var(--store-primary-text)]" />
            Entrega
          </h2>
          <ShippingSection onSelect={setSelectedOption} quote={quote} selectedId={selectedOption?.id ?? null} />
          {selectedOption?.type === "own_delivery" && deliverySchedule ? (
            <DeliverySchedulePicker
              choice={scheduleChoice}
              error={scheduleError ?? serverScheduleMessage}
              onChange={(choice) => {
                setScheduleChoice(choice);
                setScheduleError(null);
              }}
              schedule={deliverySchedule}
            />
          ) : null}
        </section>

        {selectedOption ? (
          <>
            <input name="shippingMethodId" type="hidden" value={selectedOption.id} />
            <input name="shippingPrice" type="hidden" value={selectedOption.price} />
          </>
        ) : null}

        {selectedPath === "whatsapp" ? (
          <PaymentPreferenceSection
            cashChangeError={whatsappState.fieldErrors?.cashChangeFor}
            paymentError={whatsappState.fieldErrors?.paymentPreference}
            pixSettings={pixSettings}
            total={total}
          />
        ) : null}

        {activeState.status === "error" && activeState.message && !(serverScheduleMessage && schedulePickerShown) ? (
          <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error" role="alert">
            {activeState.message}
          </p>
        ) : null}
      </div>

      {/*
        JON-222 ordem visual 2 (B) — a partir de lg, resumo e botão acompanham a
        rolagem abaixo do cabeçalho fixo; se forem mais altos que a tela, a
        coluna rola sozinha e o botão continua alcançável.
      */}
      <div
        className="flex flex-col gap-4 lg:sticky lg:top-28 lg:-mx-1 lg:max-h-[calc(100dvh-8rem)] lg:self-start lg:overflow-y-auto lg:px-1 lg:pb-1"
        data-testid="checkout-summary-column"
      >
        <OrderSummary
          discountLabel={appliedCoupon ? `Desconto (${appliedCoupon.code})` : undefined}
          discountTotal={discountTotal}
          items={items}
          showThumbnails
          shippingText={shippingSummary.shippingText}
          shippingTotal={shippingSummary.shippingTotal}
          subtotal={subtotal}
          total={total}
          totalLabel={shippingSummary.totalLabel}
          footer={<CouponFieldBody applied={couponView} formId={couponFormId} initialError={couponFieldError} pending={couponPending} state={couponState} />}
        />

        {hasUnavailableItems ? (
          <p className="rounded-lg border border-error/30 bg-error-container/10 px-4 py-3 font-body text-body-sm text-error">
            Alguns produtos do seu carrinho não estão mais disponíveis.{" "}
            <Link className="underline" href={`/loja/${storeSlug}/carrinho`}>
              Volte ao carrinho
            </Link>{" "}
            para removê-los antes de continuar.
          </p>
        ) : null}

        <SubmitButton disabled={submitDisabled} label={selectedPath === "whatsapp" ? "Continuar no WhatsApp" : "Finalizar pedido"} submitting={submitting} />
      </div>
    </form>
    {/* Formulário do cupom, fora do formulário do pedido; os controles apontam para ele por `form`. */}
    <form action={couponFormAction} hidden id={couponFormId} />
    </>
  );
}
