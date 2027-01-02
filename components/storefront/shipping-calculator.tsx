"use client";

import { useId, useRef, useState } from "react";

import { OwnDeliveryNoticeLine, ShippingOptionPrice, ShippingOptionText } from "@/components/storefront/shipping-option-parts";
import { sortByPrice } from "@/features/shipping/options-view";
import type { OwnDeliveryNotice, ShippingQuoteOption } from "@/lib/shipping/provider";

type Quote =
  | { status: "disabled" }
  | { status: "unavailable"; ownDelivery?: OwnDeliveryNotice }
  | { status: "invalid_zip" }
  | { status: "rate_limited" }
  | { status: "ok"; options: ShippingQuoteOption[]; ownDelivery?: OwnDeliveryNotice };

type State = { kind: "idle" } | { kind: "loading" } | { kind: "error" } | { kind: "loaded"; quote: Quote };

function maskZip(raw: string): string {
  const d = raw.replace(/\D/g, "").slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

/**
 * F-1a — "Calcular frete" da página do produto e do carrinho: o cliente digita o CEP e vê as opções lado a lado, por preço
 * (entrega própria com zona, prazo e frete grátis; retirada; Melhor Envio). Só exibe o que o servidor respondeu
 * (`/api/shipping/quote`); o valor final é recalculado no servidor ao finalizar.
 */
export function ShippingCalculator({ storeSlug, productSlug }: { storeSlug: string; productSlug?: string }) {
  const inputId = useId();
  const [zip, setZip] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });
  const latest = useRef<string | null>(null);

  function onChange(raw: string) {
    const masked = maskZip(raw);
    setZip(masked);
    const digits = masked.replace(/\D/g, "");
    if (digits.length !== 8) {
      latest.current = null;
      setState({ kind: "idle" });
      return;
    }
    latest.current = digits;
    setState({ kind: "loading" });
    const product = productSlug ? `&product=${encodeURIComponent(productSlug)}` : "";
    fetch(`/api/shipping/quote?slug=${encodeURIComponent(storeSlug)}&zip=${digits}${product}`)
      .then((res) => res.json() as Promise<Quote>)
      .then((quote) => {
        if (latest.current === digits) setState({ kind: "loaded", quote });
      })
      .catch(() => {
        if (latest.current === digits) setState({ kind: "error" });
      });
  }

  const quote = state.kind === "loaded" ? state.quote : null;
  // Lado a lado, a mais barata primeiro (a ordem do checkout não muda).
  const options = quote?.status === "ok" ? sortByPrice(quote.options) : [];
  const notice = quote && (quote.status === "ok" || quote.status === "unavailable") ? quote.ownDelivery : undefined;

  return (
    <section aria-labelledby={`${inputId}-title`} className="flex flex-col gap-3 rounded-xl border border-outline-variant/40 bg-surface-container-low p-4" data-testid="shipping-calculator">
      <h2 className="font-body text-body-md font-semibold text-on-surface" id={`${inputId}-title`}>
        Calcular frete
      </h2>
      <div className="flex flex-col gap-1.5">
        <label className="font-body text-body-sm text-on-surface-variant" htmlFor={inputId}>
          CEP de entrega
        </label>
        <input
          autoComplete="postal-code"
          className="min-h-11 w-full max-w-[12rem] rounded-lg border border-outline-variant/60 bg-surface-container-lowest px-3 font-body text-body-md text-on-surface"
          data-testid="shipping-calculator-zip"
          id={inputId}
          inputMode="numeric"
          maxLength={9}
          onChange={(event) => onChange(event.target.value)}
          placeholder="00000-000"
          type="text"
          value={zip}
        />
      </div>
      <div aria-live="polite" className="flex flex-col gap-2" data-testid="shipping-calculator-result">
        {state.kind === "loading" ? <p className="font-body text-body-sm text-on-surface-variant">Calculando frete…</p> : null}
        {state.kind === "error" ? <p className="font-body text-body-sm text-error">Não foi possível calcular o frete agora. Tente novamente em instantes.</p> : null}
        {quote?.status === "invalid_zip" ? <p className="font-body text-body-sm text-error">CEP inválido.</p> : null}
        {quote?.status === "rate_limited" ? <p className="font-body text-body-sm text-error">Muitas tentativas em pouco tempo. Aguarde um instante.</p> : null}
        {quote?.status === "disabled" ? <p className="font-body text-body-sm text-on-surface-variant">Esta loja combina a entrega diretamente com você.</p> : null}
        {quote?.status === "unavailable" && !notice ? <p className="font-body text-body-sm text-on-surface-variant">Nenhuma opção de entrega para este CEP.</p> : null}
        {options.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {options.map((option) => (
              <li className="flex items-start justify-between gap-3 rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-3 py-2.5" data-testid="shipping-calculator-option" key={option.id}>
                <ShippingOptionText option={option} />
                <ShippingOptionPrice option={option} />
              </li>
            ))}
          </ul>
        ) : null}
        {notice ? <OwnDeliveryNoticeLine notice={notice} /> : null}
      </div>
    </section>
  );
}
