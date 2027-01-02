"use client";

import { useActionState } from "react";

import { forgetAbandonedCartAction } from "@/features/abandoned-carts/actions";

type State = { status: "idle" } | { status: "deleted" | "invalid" | "expired" | "failed" };

/** Confirmação explícita (um clique): abrir o link, ou uma prévia dele no WhatsApp, nunca apaga nada sozinho. */
export function ForgetCartForm({ storeSlug, recordId, token }: { storeSlug: string; recordId: string; token: string }) {
  const [state, action, pending] = useActionState<State>(async () => forgetAbandonedCartAction(storeSlug, recordId, token), { status: "idle" });

  if (state.status === "deleted") {
    return (
      <p className="rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-4 py-3 font-body text-body-md text-on-surface" data-testid="forget-cart-done" role="status">
        Pronto. Apagamos seu e-mail, seu WhatsApp e seu carrinho guardado. Você não receberá mais lembretes.
      </p>
    );
  }
  return (
    <form action={action} className="flex flex-col items-start gap-3">
      {state.status === "failed" ? (
        <p className="font-body text-body-sm text-error" data-testid="forget-cart-failed" role="alert">
          Não conseguimos apagar agora. Seus dados continuam guardados. Tente de novo em alguns minutos.
        </p>
      ) : null}
      {state.status === "invalid" || state.status === "expired" ? (
        <p className="font-body text-body-sm text-error" role="alert">
          Não foi possível apagar por este link. Fale com a loja e ela apaga para você.
        </p>
      ) : null}
      <button
        className="min-h-11 rounded-lg bg-[var(--store-primary)] px-5 py-2.5 font-label text-label-md text-[var(--store-on-primary)] transition-colors hover:brightness-95 disabled:opacity-60"
        data-testid="forget-cart-confirm"
        disabled={pending}
        type="submit"
      >
        {pending ? "Apagando..." : state.status === "failed" ? "Tentar de novo" : "Apagar meus dados"}
      </button>
    </form>
  );
}
