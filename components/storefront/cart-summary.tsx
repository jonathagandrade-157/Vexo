"use client";

import Link from "next/link";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { CartCouponField } from "@/components/storefront/coupon-field";
import { clearCartAction } from "@/features/cart/actions";
import type { CouponFieldError } from "@/features/coupons/coupon-link";
import type { AppliedCouponView } from "@/features/coupons/coupon-view";
import { formatPrice } from "@/features/products/format-price";

/** Botão de checkout real a partir da Etapa 10 (era desabilitado "em breve" na Etapa 9). */
export function CartSummary({
  storeSlug,
  itemCount,
  subtotal,
  coupon = null,
  couponNotice = null,
  couponFieldError = null,
}: {
  storeSlug: string;
  itemCount: number;
  subtotal: number;
  /** Cupom gravado no carrinho, conferido contra o subtotal atual. */
  coupon?: AppliedCouponView | null;
  /** Cupom do link que não entrou no carrinho, com o motivo (features/coupons/coupon-link.ts). */
  couponNotice?: string | null;
  /** Erro do campo do cupom num envio sem JavaScript, trazido pelo redirect. */
  couponFieldError?: CouponFieldError | null;
}) {
  const discount = coupon?.ok ? coupon.discount : 0;
  return (
    <div className="sticky bottom-0 flex flex-col gap-4 border-t border-outline-variant/30 bg-surface/95 p-4 backdrop-blur-md md:static md:rounded-xl md:border md:border-outline-variant/20 md:bg-surface-container-low md:p-6">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between font-body text-body-sm text-on-surface-variant">
          <span>{itemCount} {itemCount === 1 ? "item" : "itens"}</span>
          <span className={discount > 0 ? undefined : "font-label text-label-lg text-on-surface"}>{formatPrice(subtotal)}</span>
        </div>
        {discount > 0 && coupon ? (
          <>
            <div className="flex items-center justify-between font-body text-body-sm text-on-surface-variant" data-testid="cart-discount">
              <span>Desconto ({coupon.code})</span>
              <span>-{formatPrice(discount)}</span>
            </div>
            <div className="flex items-center justify-between font-label text-label-lg text-on-surface">
              <span>Total</span>
              <span data-testid="cart-total">{formatPrice(subtotal - discount)}</span>
            </div>
          </>
        ) : null}
        {coupon?.ok && coupon.kind === "free_shipping" ? (
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="cart-free-shipping">
            Frete grátis com o cupom {coupon.code} na entrega com frete, calculado no checkout. Não vale para retirada.
          </p>
        ) : null}
      </div>

      {couponNotice ? (
        <p className="rounded-lg border border-error/30 bg-error-container/10 px-3 py-2 font-body text-body-sm text-error" data-testid="coupon-link-notice" role="status">
          {couponNotice}
        </p>
      ) : null}

      <CartCouponField applied={coupon} initialError={couponFieldError} storeSlug={storeSlug} />

      <div className="flex flex-col gap-2">
        <Link
          className="w-full rounded-lg bg-[var(--store-primary)] px-6 py-3 text-center font-label text-label-md text-[var(--store-on-primary)] transition-colors hover:brightness-95"
          href={`/loja/${storeSlug}/checkout`}
        >
          Finalizar compra
        </Link>

        <div className="flex items-center justify-between gap-3">
          <Link
            className="font-label text-label-sm text-on-surface-variant transition-colors hover:text-[var(--store-primary-text)]"
            href={`/loja/${storeSlug}`}
          >
            Continuar comprando
          </Link>
          <ConfirmDialog
            confirmLabel="Limpar"
            description="Tem certeza que deseja remover todos os itens do carrinho?"
            onConfirm={() => clearCartAction(storeSlug)}
            title="Limpar carrinho"
            trigger={
              <span className="font-label text-label-sm text-on-surface-variant transition-colors hover:text-error">
                Limpar carrinho
              </span>
            }
          />
        </div>
      </div>
    </div>
  );
}
