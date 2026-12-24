"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";

import { addToCartAction } from "@/features/cart/actions";
import { ADD_CONNECTION_ERROR } from "@/features/cart/connection-guard";
import { initialCartActionState } from "@/features/cart/schema";

import { ActionErrorBoundary } from "./action-error-boundary";

function Submit({ productName, className }: { productName: string; className: string }) {
  const { pending } = useFormStatus();
  return (
    <button aria-label={`Adicionar ${productName} ao carrinho`} className={`${className} disabled:cursor-wait disabled:opacity-70`} disabled={pending} type="submit">
      {pending ? "Adicionando…" : "Adicionar"}
    </button>
  );
}

/**
 * JON-222 etapa 7 — "Adicionar" direto do card, só para produto simples
 * disponível. Envia 1 unidade pela mesma Action da página do produto
 * (revalida produto, loja e variante no servidor). O botão fica desabilitado
 * enquanto envia, então toque duplo não repete; sem JavaScript, o envio
 * nativo termina no carrinho.
 */
export function QuickAddButton(props: { productId: string; productName: string; storeSlug: string; className: string }) {
  return (
    <ActionErrorBoundary message={ADD_CONNECTION_ERROR}>
      <QuickAddForm {...props} />
    </ActionErrorBoundary>
  );
}

function QuickAddForm({ productId, productName, storeSlug, className }: { productId: string; productName: string; storeSlug: string; className: string }) {
  const [state, formAction] = useActionState(addToCartAction.bind(null, storeSlug), initialCartActionState);
  // A Action enfileira envios: um segundo toque antes de o botão desabilitar viraria 2 unidades.
  const busy = useRef(false);
  useEffect(() => {
    busy.current = false;
  }, [state]);
  return (
    <form
      action={formAction}
      className="flex flex-col gap-1"
      data-testid="card-quick-add"
      onSubmit={(event) => {
        if (busy.current) event.preventDefault();
        busy.current = true;
      }}
    >
      <input name="productId" type="hidden" value={productId} />
      <input name="quantity" type="hidden" value="1" />
      <Submit className={className} productName={productName} />
      <div aria-live="polite" className="min-h-0 text-center font-body text-body-sm" role="status">
        {state.status === "success" ? (
          <span>
            Adicionado.{" "}
            <Link className="underline" href={`/loja/${storeSlug}/carrinho`}>
              Ver carrinho
            </Link>
          </span>
        ) : null}
        {state.status === "error" ? <span className="text-error">{state.message}</span> : null}
      </div>
    </form>
  );
}
