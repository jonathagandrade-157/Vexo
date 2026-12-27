"use client";

import { useActionState } from "react";

import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { buyerAccessAction } from "@/features/buyer-orders/actions";
import { initialBuyerAccessState } from "@/features/buyer-orders/state";

const input =
  "min-h-12 w-full rounded-lg border border-outline-variant bg-surface px-4 font-body text-body-md text-on-surface focus:border-[var(--store-primary)] focus:outline-none";
const primary =
  "inline-flex min-h-12 items-center justify-center rounded-lg bg-[var(--store-primary)] px-6 font-label text-label-md text-[var(--store-on-primary)] disabled:opacity-60";

/**
 * Entrada do "Meus pedidos": e-mail, depois o código de 6 dígitos. O e-mail
 * segue de um passo para o outro no próprio formulário (não em cookie).
 */
export function BuyerAccessForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState(buyerAccessAction.bind(null, slug), initialBuyerAccessState);
  const error = (
    <p aria-live="polite" className="min-h-5 font-body text-body-sm text-error" data-testid="buyer-access-error" role="status">
      {state.error ?? ""}
    </p>
  );

  if (state.step === "code") {
    return (
      <form action={action} className="flex flex-col gap-4" data-testid="buyer-code-form" key={`code:${state.email}`}>
        <p className="font-body text-body-md text-on-surface">
          Se houver pedidos com <strong>{state.maskedEmail}</strong> nesta loja, enviamos um código de 6 números para esse e-mail. Ele vale por 10 minutos,
          só neste navegador.
        </p>
        <input name="email" type="hidden" value={state.email} />
        <label className="flex flex-col gap-2">
          <span className="font-label text-label-md text-on-surface">Código</span>
          <input
            autoComplete="one-time-code"
            className={`${input} tracking-[0.4em]`}
            data-testid="buyer-code-input"
            inputMode="numeric"
            maxLength={6}
            name="code"
            pattern="[0-9]{6}"
          />
        </label>
        {error}
        <button className={primary} disabled={pending} name="intent" type="submit" value="verify">
          {pending ? "Conferindo…" : "Ver meus pedidos"}
        </button>
        <button className="min-h-11 font-label text-label-md text-[var(--store-primary-text)] underline" disabled={pending} name="intent" type="submit" value="request">
          Pedir um novo código
        </button>
      </form>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-4" data-testid="buyer-email-form">
      <label className="flex flex-col gap-2">
        <span className="font-label text-label-md text-on-surface">E-mail usado na compra</span>
        <input autoComplete="email" className={input} data-testid="buyer-email-input" defaultValue={state.email ?? ""} inputMode="email" name="email" required type="email" />
      </label>
      {state.captcha ? <TurnstileWidget action="buyer_orders" resetSignal={state} /> : null}
      {error}
      <button className={primary} disabled={pending} name="intent" type="submit" value="request">
        {pending ? "Enviando…" : "Receber código por e-mail"}
      </button>
    </form>
  );
}
