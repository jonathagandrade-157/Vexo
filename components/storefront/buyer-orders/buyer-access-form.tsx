"use client";

import { useActionState, useEffect, useState } from "react";

import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import { buyerAccessAction } from "@/features/buyer-orders/actions";
import { BUYER_RESEND_WAIT_SECONDS, initialBuyerAccessState, type BuyerAccessState } from "@/features/buyer-orders/state";

// Foco visível além da cor da borda: anel na cor da loja, com espaço, em campos, botões e links.
const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)]";
const input = `min-h-12 w-full rounded-lg border border-outline-variant bg-surface px-4 font-body text-body-md text-on-surface focus:border-[var(--store-primary)] ${focusRing}`;
// Um campo só para o código (bom para colar e para leitor de tela), com os números grandes e centralizados;
// o recuo à esquerda compensa o espaço que o tracking deixa depois do último número.
const codeInput = `min-h-14 w-full rounded-lg border border-outline-variant bg-surface py-2 pl-[calc(1rem+0.5em)] pr-4 text-center font-headline text-headline-md tabular-nums tracking-[0.5em] text-on-surface focus:border-[var(--store-primary)] ${focusRing}`;
const primary = `inline-flex min-h-12 items-center justify-center rounded-lg bg-[var(--store-primary)] px-6 font-label text-label-md text-[var(--store-on-primary)] disabled:opacity-60 ${focusRing}`;
const secondary = `min-h-11 rounded-md font-label text-label-md text-[var(--store-primary-text)] underline disabled:no-underline disabled:opacity-60 ${focusRing}`;

type FormState = BuyerAccessState & { resendUntil?: number };

/** Segundos até poder pedir outro código (o servidor também confere a espera). */
function useSecondsUntil(until: number | undefined, max: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const timer = window.setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [until]);
  return until ? Math.min(max, Math.max(0, Math.ceil((until - now) / 1000))) : 0;
}

/**
 * Entrada do "Meus pedidos": e-mail, depois o código de 6 dígitos. O e-mail
 * segue de um passo para o outro no próprio formulário (não em cookie).
 */
export function BuyerAccessForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(async (previous, formData) => {
    const next = await buyerAccessAction(slug, previous, formData);
    if (next.step !== "code") return next;
    // O prazo conta a partir de quando a resposta chegou neste navegador; um código
    // errado (resposta sem prazo novo) mantém a espera que já estava correndo.
    if (next.resendIn) return { ...next, resendUntil: Date.now() + next.resendIn * 1000 };
    return previous.step === "code" && previous.email === next.email ? { ...next, resendUntil: previous.resendUntil } : next;
  }, initialBuyerAccessState);
  const resendLeft = useSecondsUntil(state.step === "code" ? state.resendUntil : undefined, BUYER_RESEND_WAIT_SECONDS);
  const error = (
    <p aria-live="polite" className="min-h-5 font-body text-body-sm text-error" data-testid="buyer-access-error" role="status">
      {state.error ?? ""}
    </p>
  );

  if (state.step === "code") {
    return (
      <form action={action} className="flex flex-col gap-4" data-testid="buyer-code-form" key={`code:${state.email}`}>
        <p className="font-body text-body-md text-on-surface">
          Se houver pedidos com <strong>{state.maskedEmail}</strong> nesta loja, o código de 6 números chega em instantes nesse e-mail. Ele vale por 10
          minutos, só neste navegador.
        </p>
        {state.notice ? (
          <p aria-live="polite" className="rounded-lg bg-surface-container-low px-4 py-3 font-body text-body-sm text-on-surface" data-testid="buyer-access-notice" role="status">
            {state.notice}
          </p>
        ) : null}
        <input name="email" type="hidden" value={state.email} />
        <label className="flex flex-col gap-2">
          <span className="font-label text-label-md text-on-surface">Código</span>
          <input
            autoComplete="one-time-code"
            className={codeInput}
            data-testid="buyer-code-input"
            inputMode="numeric"
            maxLength={6}
            name="code"
            pattern="[0-9]{6}"
            required
          />
        </label>
        {error}
        <button className={primary} disabled={pending} name="intent" type="submit" value="verify">
          {pending ? "Conferindo…" : "Ver meus pedidos"}
        </button>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <button
            className={secondary}
            data-testid="buyer-resend"
            disabled={pending || resendLeft > 0}
            formNoValidate
            name="intent"
            type="submit"
            value="resend"
          >
            {resendLeft > 0 ? `Pedir um novo código em ${resendLeft} s` : "Pedir um novo código"}
          </button>
          <button className={secondary} data-testid="buyer-change-email" disabled={pending} formNoValidate name="intent" type="submit" value="change-email">
            Usar outro e-mail
          </button>
        </div>
      </form>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-4" data-testid="buyer-email-form" key={`email:${state.email ?? ""}`}>
      <p className="font-body text-body-md text-on-surface-variant">Digite o e-mail que você usou na compra. Vamos enviar um código para você ver seus pedidos nesta loja.</p>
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
