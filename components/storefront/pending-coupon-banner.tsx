import { applyPendingCouponAction } from "@/features/coupons/storefront-actions";
import { getPendingCouponCode } from "@/features/coupons/pending-coupon";
import { IconCore as Icon } from "@/components/ui/icon-core";

/**
 * Faixa do cupom guardado pelo link (features/coupons/coupon-link.ts).
 * Carrinho vazio: avisa que o desconto entra com o primeiro produto.
 * Carrinho com itens: oferece "Aplicar" (ação de servidor, funciona sem
 * JavaScript). Componente de servidor: entra na casca da loja pela prop
 * `notice`, só nas páginas que leem cookies.
 */
export async function PendingCouponBanner({ storeSlug, cartCount }: { storeSlug: string; cartCount: number }) {
  const code = await getPendingCouponCode(storeSlug);
  if (!code) return null;
  return (
    <div className="border-b border-outline-variant/30 bg-surface-container-low" data-testid="pending-coupon-banner">
      <div className="mx-auto flex max-w-container-max flex-wrap items-center gap-x-3 gap-y-1 px-margin-mobile py-2 font-body text-body-sm text-on-surface md:px-margin-desktop" role="status">
        <Icon name="sell" size={20} className="text-on-surface-variant" />
        {cartCount > 0 ? (
          <>
            <span className="min-w-0 flex-1">
              Cupom <strong className="break-all font-label">{code}</strong> guardado.
            </span>
            <form action={applyPendingCouponAction.bind(null, storeSlug)}>
              <button
                className="min-h-11 rounded-lg px-3 font-label text-label-md text-[var(--store-primary-text)] underline underline-offset-2 transition-colors hover:text-on-surface"
                data-testid="pending-coupon-apply"
                type="submit"
              >
                Aplicar ao carrinho
              </button>
            </form>
          </>
        ) : (
          <span className="min-w-0 flex-1">
            Cupom <strong className="break-all font-label">{code}</strong> guardado. O desconto entra quando você adicionar um produto.
          </span>
        )}
      </div>
    </div>
  );
}
