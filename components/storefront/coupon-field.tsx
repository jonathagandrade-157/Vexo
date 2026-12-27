"use client";

import { useActionState, useId } from "react";

import { buttonClassName } from "@/components/ui/button";
import { PhaseLabels } from "@/components/ui/phase-labels";
import { cartCouponAction } from "@/features/coupons/storefront-actions";
import type { CouponFieldError } from "@/features/coupons/coupon-link";
import { COUPON_FIELD_IDLE, type AppliedCouponView, type CouponFieldState } from "@/features/coupons/coupon-view";

/**
 * Campo do cupom (carrinho e checkout). Recolhido em "Tem um cupom?" para
 * não competir com o botão de compra; abre sozinho quando há erro. Com
 * `formId`, os controles pertencem a um <form> declarado fora (o checkout
 * já é um formulário, e formulário dentro de formulário não existe em HTML).
 * Funciona sem JavaScript: <details> nativo e envio normal do formulário.
 */
export function CouponFieldBody({
  applied,
  state,
  pending,
  formId,
  initialError = null,
}: {
  applied: AppliedCouponView | null;
  state: CouponFieldState;
  pending: boolean;
  formId?: string;
  /** Erro de um envio sem JavaScript, trazido pelo redirect (features/coupons/pending-coupon.ts). */
  initialError?: CouponFieldError | null;
}) {
  const inputId = useId();
  const errorId = `${inputId}-error`;
  const shown: CouponFieldState = state.status === "idle" && initialError ? { status: "error", message: initialError.message, code: initialError.code } : state;
  const error = shown.status === "error" ? shown.message : null;
  // Depois do envio o React limpa o formulário e devolve cada campo ao seu
  // defaultValue: com o código digitado aqui, a mensagem de erro não fica
  // pedindo para conferir um campo vazio (sem JavaScript, vem no HTML).
  const typed = shown.status === "error" ? (shown.code ?? "") : "";
  // Página de volta do envio sem JavaScript (a ação termina em 303).
  const from = <input form={formId} name="from" type="hidden" value={formId ? "checkout" : "carrinho"} />;
  // Checkout sem JavaScript: o cupom é outro formulário, então aplicar ou
  // remover recarrega a página sem os dados já digitados. Avisa antes.
  const noScriptNotice = formId ? (
    <noscript>
      <p className="font-body text-body-sm text-on-surface-variant" data-testid="coupon-noscript-notice">
        Sem JavaScript, aplicar ou remover o cupom recarrega a página e apaga os dados já preenchidos. Use o cupom antes de preencher.
      </p>
    </noscript>
  ) : null;

  if (applied) {
    return (
      <div className="flex flex-col gap-2" data-testid="coupon-field">
        {from}
        {noScriptNotice}
        <div className="flex items-center justify-between gap-3 rounded-lg border border-outline-variant/40 bg-surface px-3 py-2">
          <p className="flex min-w-0 items-center gap-2 font-body text-body-sm text-on-surface" data-testid="coupon-applied">
            <span aria-hidden className="material-symbols-outlined text-lg text-on-surface-variant">
              sell
            </span>
            <span className="min-w-0 break-words">
              Cupom <strong className="break-all font-label">{applied.code}</strong>{" "}
              {applied.ok ? "aplicado" : applied.tone === "neutral" ? "guardado" : "não aplicado"}
            </span>
          </p>
          <button
            className="min-h-11 flex-shrink-0 px-1 font-label text-label-sm text-on-surface-variant underline underline-offset-2 transition-colors hover:text-error disabled:opacity-60"
            data-testid="coupon-remove"
            disabled={pending}
            form={formId}
            name="intent"
            type="submit"
            value="remove"
          >
            Remover
          </button>
        </div>
        {applied.warning ? (
          applied.tone === "neutral" ? (
            <p
              className="flex items-start gap-2 rounded-lg border border-outline-variant/40 bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface"
              data-testid="coupon-warning"
              data-tone="neutral"
              role="status"
            >
              <span aria-hidden className="material-symbols-outlined text-lg text-[var(--store-primary-text)]">
                add_shopping_cart
              </span>
              <span>{applied.warning}</span>
            </p>
          ) : (
            <p
              className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error"
              data-testid="coupon-warning"
              data-tone="error"
              role="status"
            >
              {applied.warning}
            </p>
          )
        ) : null}
        {error ? (
          <p className="font-body text-body-sm text-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <details className="group" data-testid="coupon-field" open={error !== null || undefined}>
      <summary
        className="flex min-h-11 cursor-pointer list-none items-center gap-1 font-label text-label-md text-on-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)] [&::-webkit-details-marker]:hidden"
        data-testid="coupon-toggle"
      >
        <span aria-hidden className="material-symbols-outlined text-lg text-on-surface-variant">
          sell
        </span>
        Tem um cupom?
        <span aria-hidden className="material-symbols-outlined ml-auto text-xl text-on-surface-variant transition-transform group-open:rotate-180">
          expand_more
        </span>
      </summary>
      <div className="flex flex-col gap-2 pt-2">
        {from}
        {noScriptNotice}
        <label className="font-body text-body-sm text-on-surface-variant" htmlFor={inputId}>
          Código do cupom
        </label>
        <div className="flex gap-2">
          <input
            aria-describedby={error ? errorId : undefined}
            aria-invalid={error ? true : undefined}
            autoCapitalize="characters"
            autoComplete="off"
            className="min-h-11 w-full min-w-0 rounded-lg border border-outline-variant/60 bg-surface px-3 py-2 font-body text-body-md uppercase text-on-surface placeholder:normal-case placeholder:text-on-surface-variant aria-[invalid=true]:border-error"
            data-testid="coupon-input"
            defaultValue={typed}
            form={formId}
            id={inputId}
            maxLength={30}
            name="couponCode"
            spellCheck={false}
          />
          <button
            className={buttonClassName({ surface: "store", variant: "secondary", className: "flex-shrink-0 border-[var(--store-primary)] text-[var(--store-primary-text)]" })}
            data-testid="coupon-apply"
            disabled={pending}
            form={formId}
            name="intent"
            type="submit"
            value="apply"
          >
            <PhaseLabels pendingLabel="Aplicando…" phase={pending ? "working" : "ready"}>
              Aplicar
            </PhaseLabels>
          </button>
        </div>
        {error ? (
          <p className="font-body text-body-sm text-error" data-testid="coupon-error" id={errorId} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </details>
  );
}

export function useCartCouponAction(storeSlug: string) {
  return useActionState(cartCouponAction.bind(null, storeSlug), COUPON_FIELD_IDLE);
}

/** Carrinho: o campo com o próprio formulário. */
export function CartCouponField({
  storeSlug,
  applied,
  initialError = null,
}: {
  storeSlug: string;
  applied: AppliedCouponView | null;
  initialError?: CouponFieldError | null;
}) {
  const [state, dispatch, pending] = useCartCouponAction(storeSlug);
  return (
    <form action={dispatch}>
      <CouponFieldBody applied={applied} initialError={initialError} pending={pending} state={state} />
    </form>
  );
}
