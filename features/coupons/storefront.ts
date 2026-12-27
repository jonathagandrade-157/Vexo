import "server-only";

import { getOwnedActiveCart } from "@/features/cart/ownership";
import { isStorefrontShippingEnabled } from "@/features/storefront/purchase-info";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { quoteCoupon } from "./check";
import { couponMissingMessage } from "./coupon-rules";
import type { AppliedCouponView } from "./coupon-view";

/**
 * Cupom gravado no carrinho do visitante, conferido de novo contra o
 * subtotal de agora. Se o carrinho mudou e o cupom deixou de valer (mínimo,
 * fim do prazo, esgotou), devolve `ok: false` com o motivo, e o cupom
 * continua gravado: volta a valer sozinho se o carrinho voltar a cumprir a regra.
 */
export async function getCartCoupon(storeSlug: string, tenantId: string, subtotal: number): Promise<AppliedCouponView | null> {
  const cart = await getOwnedActiveCart(storeSlug, tenantId);
  if (!cart) return null;
  const { data } = await createSupabaseServiceRoleClient()
    .from("carts")
    .select("coupon_code")
    .eq("id", cart.id)
    .eq("tenant_id", tenantId)
    .maybeSingle<{ coupon_code: string | null }>();
  const code = data?.coupon_code;
  if (!code) return null;

  const result = await quoteCoupon({ tenantId, code, subtotal });
  if (result.ok && result.kind === "free_shipping" && !(await isStorefrontShippingEnabled(tenantId))) {
    // O pedido recusaria (coupon_no_shipping): a loja não cobra frete pelo site. Não prometer o que ela não oferece.
    return {
      code: result.code,
      ok: false,
      kind: result.kind,
      discount: 0,
      warning: `O cupom ${result.code} é de frete grátis, e esta loja combina a entrega sem cobrar frete pelo site. Ele não vale para este pedido.`,
      tone: "error",
    };
  }
  if (result.ok) return { code: result.code, ok: true, kind: result.kind, discount: result.discount, warning: null };
  if (result.status === "minimum_not_met" && result.minSubtotal !== undefined && result.minSubtotal > subtotal) {
    return { code, ok: false, kind: null, discount: 0, warning: couponMissingMessage(code, result.minSubtotal - subtotal), tone: "neutral" };
  }
  return { code, ok: false, kind: null, discount: 0, warning: `O cupom ${code} não vale para o carrinho atual: ${result.message}`, tone: "error" };
}
