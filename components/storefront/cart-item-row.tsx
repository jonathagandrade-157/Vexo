"use client";

import Image from "next/image";
import { useActionState } from "react";

import type { CartItemView } from "@/features/cart/data";
import { removeCartItemFormAction, updateCartItemQuantityFormAction } from "@/features/cart/actions";
import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { effectivePrice } from "@/features/cart/pricing";
import { UPDATE_CONNECTION_ERROR } from "@/features/cart/connection-guard";
import type { CartStyle } from "@/features/storefront/templates/model-style";
import { CART_ITEM_MAX_QUANTITY, initialCartActionState } from "@/features/cart/schema";

import { ActionErrorBoundary } from "./action-error-boundary";
import { IconCore as Icon } from "@/components/ui/icon-core";

/** Mobile uses two grid rows so the image, quantity and subtotal cannot shrink the product name to zero width. Desktop keeps the same single row. */
export function CartItemRow(props: { item: CartItemView; storeSlug: string; style?: CartStyle }) {
  // JON-222 etapa 9 — quantidade e remoção enviam o valor final: repetir depois de uma falha de conexão é seguro.
  return (
    <ActionErrorBoundary message={UPDATE_CONNECTION_ERROR}>
      <CartItemRowForm {...props} />
    </ActionErrorBoundary>
  );
}

function CartItemRowForm({ item, storeSlug, style }: { item: CartItemView; storeSlug: string; style?: CartStyle }) {
  const [quantityState, quantityAction, quantityPending] = useActionState(
    updateCartItemQuantityFormAction.bind(null, storeSlug, item.id), initialCartActionState,
  );
  const [removeState, removeAction, removePending] = useActionState(
    removeCartItemFormAction.bind(null, storeSlug, item.id), initialCartActionState,
  );
  const isPending = quantityPending || removePending;
  const error = quantityState.status === "error" ? quantityState.message : removeState.status === "error" ? removeState.message : null;

  return (
    <div data-testid="cart-item" className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-outline-variant/20 py-4 last:border-b-0 md:flex md:gap-4">
      <div className={`relative row-span-2 ${style?.thumbSize ?? "h-16 w-16"} flex-shrink-0 self-start overflow-hidden ${style?.thumb ?? "rounded-lg"} border border-outline-variant/20 bg-surface-container-low md:self-auto`}>
        {item.product.main_image ? (
          <Image alt={item.product.name} className="object-cover" fill sizes="64px" src={getProductImagePublicUrl(item.product.main_image)} />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <Icon name="image" size={22} className="text-outline" />
          </div>
        )}
      </div>

      <div className="col-start-2 row-start-1 min-w-0 flex-1">
        <p className={`break-words md:truncate ${style?.name ?? "font-label text-label-md text-on-surface"}`}>{item.product.name}</p>
        {/* D20.6 Fase 3.5 — rótulo da variante ("Preto / M"), mesmo padrão já usado em order-summary.tsx (D20.5) para checkout/confirmação. */}
        {item.variant?.label ? <p className="break-words font-body text-body-sm text-on-surface-variant md:truncate">{item.variant.label}</p> : null}
        {item.available ? (
          <p className="font-body text-body-sm text-on-surface-variant">{formatPrice(effectivePrice(item.product, item.variant))}</p>
        ) : (
          <p className="font-body text-body-sm text-error">Produto não está mais disponível</p>
        )}
      </div>

      {item.available ? (
        <form action={quantityAction} className="col-start-2 row-start-2 flex items-center justify-self-start rounded-lg border border-outline-variant/50">
          <button
            aria-label="Diminuir quantidade"
            className="flex h-9 w-8 shrink-0 items-center justify-center text-on-surface-variant transition-colors hover:text-on-surface disabled:opacity-40"
            disabled={isPending}
            name="quantity"
            value={item.quantity - 1}
            type="submit"
          >
            <Icon name="remove" size={16} />
          </button>
          <span className="w-8 shrink-0 text-center font-label text-label-sm text-on-surface" data-testid="cart-item-quantity">
            <span className="sr-only">Quantidade: </span>
            {item.quantity}
          </span>
          <button
            aria-label="Aumentar quantidade"
            className="flex h-9 w-8 shrink-0 items-center justify-center text-on-surface-variant transition-colors hover:text-on-surface disabled:opacity-40"
            disabled={isPending || item.quantity >= CART_ITEM_MAX_QUANTITY}
            name="quantity"
            value={item.quantity + 1}
            type="submit"
          >
            <Icon name="add" size={16} />
          </button>
        </form>
      ) : null}

      <p className="col-start-3 row-start-2 w-20 text-right font-label text-label-md text-on-surface">
        {item.available ? formatPrice(effectivePrice(item.product, item.variant) * item.quantity) : "—"}
      </p>

      <form action={removeAction} className="col-start-3 row-start-1 justify-self-end">
        <button
          aria-label="Remover"
          className="rounded p-1.5 text-on-surface-variant transition-colors hover:bg-error-container/20 hover:text-error disabled:opacity-40"
          disabled={isPending}
          type="submit"
        >
          <Icon name="delete" size={20} />
        </button>
      </form>
      {error ? <p className="col-span-3 text-body-sm text-error" role="alert">{error}</p> : null}

    </div>
  );
}
