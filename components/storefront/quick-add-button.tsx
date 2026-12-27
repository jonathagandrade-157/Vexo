"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import { PhaseLabels } from "@/components/ui/phase-labels";
import { addToCartAction } from "@/features/cart/actions";
import { ADD_CONNECTION_ERROR } from "@/features/cart/connection-guard";
import { initialCartActionState } from "@/features/cart/schema";

import { ActionErrorBoundary } from "./action-error-boundary";

function Submit({ productName, className }: { productName: string; className: string }) {
  const { pending } = useFormStatus();
  return (
    <button aria-label={`Adicionar ${productName} ao carrinho`} className={`${className} disabled:cursor-wait disabled:opacity-70`} disabled={pending} type="submit">
      <PhaseLabels pendingLabel="Adicionando…" phase={pending ? "working" : "ready"}>
        Adicionar
      </PhaseLabels>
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
export function QuickAddButton(props: { productId: string; productName: string; storeSlug: string; className: string; withQuantity?: boolean }) {
  return (
    <ActionErrorBoundary message={ADD_CONNECTION_ERROR}>
      <QuickAddForm {...props} />
    </ActionErrorBoundary>
  );
}

const MAX_CARD_QUANTITY = 99;
const STEP_BUTTON =
  "flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-neutral-300 bg-white text-neutral-900 transition-colors hover:bg-neutral-100 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--store-primary)]";

/** JON-222 visual 4 (modelo Mercado) — quantidade no card; sem JavaScript o campo numérico envia sozinho. O servidor revalida o estoque. */
/**
 * Guarda o texto digitado (apagar o "1" deixa vazio; digitar 2 vira "2", não
 * "12") e só normaliza (1 a 99) ao sair do campo; o que vai para o carrinho
 * é sempre o valor normalizado, num campo escondido.
 */
function CardQuantity({ productName }: { productName: string }) {
  const [text, setText] = useState("1");
  const clamp = (value: number) => Math.min(MAX_CARD_QUANTITY, Math.max(1, Number.isFinite(value) ? Math.trunc(value) : 1));
  const quantity = clamp(Number.parseInt(text, 10) || 1);
  return (
    <div className="flex items-center gap-1" data-testid="card-quantity">
      <input name="quantity" type="hidden" value={quantity} />
      <button aria-label={`Diminuir quantidade de ${productName}`} className={STEP_BUTTON} disabled={quantity <= 1} onClick={() => setText(String(clamp(quantity - 1)))} type="button">
        <span aria-hidden className="material-symbols-outlined text-[18px]">remove</span>
      </button>
      <input
        aria-label={`Quantidade de ${productName}`}
        className="min-h-11 w-full min-w-0 flex-1 rounded-lg border border-neutral-300 bg-white text-center font-label text-label-md text-neutral-900 focus:outline-none focus:ring-2 focus:ring-[var(--store-primary)]/40"
        inputMode="numeric"
        maxLength={2}
        onBlur={() => setText(String(quantity))}
        onChange={(event) => setText(event.target.value.replace(/\D/g, "").slice(0, 2))}
        pattern="[0-9]*"
        type="text"
        value={text}
      />
      <button aria-label={`Aumentar quantidade de ${productName}`} className={STEP_BUTTON} disabled={quantity >= MAX_CARD_QUANTITY} onClick={() => setText(String(clamp(quantity + 1)))} type="button">
        <span aria-hidden className="material-symbols-outlined text-[18px]">add</span>
      </button>
    </div>
  );
}

function QuickAddForm({
  productId,
  productName,
  storeSlug,
  className,
  withQuantity,
}: {
  productId: string;
  productName: string;
  storeSlug: string;
  className: string;
  withQuantity?: boolean;
}) {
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
      {withQuantity ? <CardQuantity productName={productName} /> : <input name="quantity" type="hidden" value="1" />}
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
