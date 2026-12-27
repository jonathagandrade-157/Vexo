"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import { addToCartAction } from "@/features/cart/actions";
import { ADD_CONNECTION_ERROR } from "@/features/cart/connection-guard";
import { CART_ITEM_MAX_QUANTITY, initialCartActionState } from "@/features/cart/schema";

import { ActionErrorBoundary } from "./action-error-boundary";

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <button
      className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[var(--store-primary)] px-4 py-2 font-label text-label-md text-[var(--store-on-primary)] transition-colors hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60 sm:px-6"
      disabled={pending}
      type="submit"
    >
      <span aria-hidden="true" className="material-symbols-outlined text-[18px]">
        shopping_cart
      </span>
      {/* JON-222 visual 4 — numa linha só a 360 px: o texto visível encurta, o nome acessível continua "Adicionar ao carrinho". */}
      {pending ? (
        "Adicionando…"
      ) : (
        <span>
          Adicionar<span className="sr-only sm:not-sr-only"> ao carrinho</span>
        </span>
      )}
    </button>
  );
}

/** Formulário real (prompt Etapa 9 §9: "não criar botões meramente visuais") — quantidade + submit, confirmação inline, sem navegar (o contador do header atualiza via revalidatePath da própria action). */
/** JON-222 etapa 9 — falha de conexão vira mensagem com nova tentativa, sem derrubar a página. */
export function AddToCartButton(props: React.ComponentProps<typeof AddToCartForm>) {
  return (
    <ActionErrorBoundary message={ADD_CONNECTION_ERROR}>
      <AddToCartForm {...props} />
    </ActionErrorBoundary>
  );
}

function AddToCartForm({
  productId,
  storeSlug,
  inStock = true,
  variantId,
  disabled = false,
  disabledLabel,
  formId,
  onResult,
}: {
  productId: string;
  storeSlug: string;
  /** D19.1.2 — `false` só quando o produto tem estoque controlado e zerado (D19.1.1 §8/§12): o produto continua visível, só a compra fica bloqueada. Nunca escondido. */
  inStock?: boolean;
  /**
   * D20.6 Fase 3.4 — variante já resolvida pela seleção do cliente
   * (ProductBuyBox). `undefined`/omitido preserva 100% o
   * comportamento de produto simples (Etapa 9/D20.4) — nenhum input
   * `variantId` é renderizado no form, exatamente como antes desta fase.
   * Nunca confiado como está: `addToCartAction` (D20.4) já revalida que a
   * variante existe, pertence a este tenant/produto e está ativa.
   */
  variantId?: string;
  /**
   * D20.6 Fase 3.4 — bloqueia o envio por um motivo que NÃO é falta de
   * estoque (ex.: seleção de opções incompleta, combinação inexistente) —
   * generaliza o mesmo tratamento visual (botão estático desabilitado) que
   * `!inStock` já usava, com rótulo customizável em vez de "Indisponível".
   */
  disabled?: boolean;
  disabledLabel?: string;
  /** JON-222 visual 3 — id do formulário, para a barra de compra do celular enviar este mesmo formulário (atributo `form`, sem JavaScript). */
  formId?: string;
  /** Avisa quem está fora do formulário (a barra de compra) do resultado do envio. */
  onResult?: (state: { status: string; message?: string }) => void;
}) {
  const action = addToCartAction.bind(null, storeSlug);
  const [state, formAction] = useActionState(action, initialCartActionState);
  const [quantity, setQuantity] = useState(1);
  // JON-222 etapa 9 — a Action enfileira envios: um segundo toque antes de o botão desabilitar somaria a quantidade de novo.
  const busy = useRef(false);
  useEffect(() => {
    busy.current = false;
    if (state.status !== "idle") onResult?.(state);
  }, [state, onResult]);

  if (!inStock || disabled) {
    return (
      <div className="flex flex-col gap-2">
        <button
          className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-surface-container-highest px-6 py-3 font-label text-label-md text-on-surface-variant"
          disabled
          type="button"
        >
          {!inStock ? "Indisponível" : (disabledLabel ?? "Selecione as opções")}
        </button>
      </div>
    );
  }

  return (
    <form
      action={formAction}
      className="flex flex-col gap-3"
      id={formId}
      onSubmit={(event) => {
        if (busy.current) event.preventDefault();
        busy.current = true;
      }}
    >
      <input name="productId" type="hidden" value={productId} />
      {variantId ? <input name="variantId" type="hidden" value={variantId} /> : null}
      <div className="flex items-center gap-3">
        <div className="flex items-center rounded-lg border border-outline-variant/50">
          <button
            aria-label="Diminuir quantidade"
            className="flex min-h-11 min-w-11 items-center justify-center text-on-surface-variant transition-colors hover:text-on-surface disabled:opacity-40"
            disabled={quantity <= 1}
            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            type="button"
          >
            <span className="material-symbols-outlined text-[18px]">remove</span>
          </button>
          <input
            aria-label="Quantidade"
            className="min-h-11 w-12 border-x border-outline-variant/50 bg-transparent py-2 text-center font-label text-label-md text-on-surface focus:outline-none"
            max={CART_ITEM_MAX_QUANTITY}
            min={1}
            name="quantity"
            onChange={(e) => {
              const next = Number(e.target.value);
              if (Number.isInteger(next) && next >= 1 && next <= CART_ITEM_MAX_QUANTITY) setQuantity(next);
            }}
            type="number"
            value={quantity}
          />
          <button
            aria-label="Aumentar quantidade"
            className="flex min-h-11 min-w-11 items-center justify-center text-on-surface-variant transition-colors hover:text-on-surface disabled:opacity-40"
            disabled={quantity >= CART_ITEM_MAX_QUANTITY}
            onClick={() => setQuantity((q) => Math.min(CART_ITEM_MAX_QUANTITY, q + 1))}
            type="button"
          >
            <span className="material-symbols-outlined text-[18px]">add</span>
          </button>
        </div>
        <SubmitButton />
      </div>
      {state.status === "success" ? (
        <p className="font-body text-body-sm text-[var(--store-primary-text)]" role="status">
          {state.message}
        </p>
      ) : null}
      {state.status === "error" ? (
        <p className="font-body text-body-sm text-error" role="alert">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
