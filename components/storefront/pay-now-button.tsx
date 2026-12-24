"use client";

import { useRef, useState, useTransition } from "react";

import { resumePaymentAction, type ResumePaymentState } from "@/features/checkout/resume-payment-action";
import { emailLink, whatsappLink } from "@/features/storefront/contact-links";

/**
 * JON-222 — retoma o pagamento de um pedido online pendente. Um envio por
 * vez (clique duplo não dispara outro); em erro, permite tentar de novo; com
 * 409 sem link recuperável, orienta e mostra o contato da loja.
 */
export function PayNowButton({
  storeSlug,
  orderId,
  accessToken,
  whatsappPhone,
  contactEmail,
}: {
  storeSlug: string;
  orderId: string;
  accessToken: string;
  whatsappPhone: string | null;
  contactEmail: string | null;
}) {
  const [state, setState] = useState<ResumePaymentState>({ status: "idle" });
  const [pending, start] = useTransition();
  const inFlight = useRef(false);

  function pay() {
    if (inFlight.current) return;
    inFlight.current = true;
    setState({ status: "idle" });
    start(async () => {
      try {
        // Sucesso redireciona para o Mercado Pago (a Action nunca volta nesse caso).
        setState(await resumePaymentAction(storeSlug, orderId, accessToken));
      } catch (error) {
        // O redirecionamento do Next chega aqui como erro especial: deixa seguir.
        if (error && typeof error === "object" && "digest" in error && String((error as { digest: unknown }).digest).startsWith("NEXT_REDIRECT")) throw error;
        setState({ status: "error", message: "Não recebemos a resposta. Toque de novo: nenhuma cobrança é criada em dobro." });
      } finally {
        inFlight.current = false;
      }
    });
  }

  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-2" data-testid="pay-now">
      <button
        aria-busy={pending}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--store-primary)] px-6 py-3 font-label text-label-md text-[var(--store-on-primary)] transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"
        data-testid="pay-now-button"
        disabled={pending}
        onClick={pay}
        type="button"
      >
        <span aria-hidden className="material-symbols-outlined text-[20px]">
          {pending ? "progress_activity" : "payments"}
        </span>
        {pending ? "Abrindo o pagamento…" : state.status === "error" ? "Tentar pagar de novo" : "Pagar agora"}
      </button>
      <div aria-live="polite" className="w-full text-center" role="status">
        {state.status === "error" ? (
          <p className="font-body text-body-sm text-error" data-testid="pay-now-error">
            {state.message}
          </p>
        ) : null}
        {state.status === "notice" ? (
          <p className="font-body text-body-sm text-on-surface" data-testid="pay-now-notice">
            {state.message}
          </p>
        ) : null}
        {state.status === "conflict" ? (
          <div className="flex flex-col items-center gap-2" data-testid="pay-now-conflict">
            <p className="font-body text-body-sm text-on-surface">{state.message}</p>
            <div className="flex flex-wrap justify-center gap-3">
              {whatsappPhone ? (
                <a className="font-label text-label-md text-[var(--store-primary-text)] underline" href={whatsappLink(whatsappPhone)} rel="noopener noreferrer" target="_blank">
                  WhatsApp da loja
                </a>
              ) : null}
              {contactEmail ? (
                <a className="font-label text-label-md text-[var(--store-primary-text)] underline" href={emailLink(contactEmail)}>
                  E-mail da loja
                </a>
              ) : null}
              {!whatsappPhone && !contactEmail ? (
                <span className="font-body text-body-sm text-on-surface-variant">Use o contato da loja no rodapé desta página.</span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
