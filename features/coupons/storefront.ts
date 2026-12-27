import "server-only";

import { getOwnedActiveCart } from "@/features/cart/ownership";
import { isStorefrontShippingEnabled } from "@/features/storefront/purchase-info";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { quoteCoupon } from "./check";
import { cartCouponView } from "./cart-coupon-view";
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
  const shippingEnabled = result.kind === "free_shipping" ? await isStorefrontShippingEnabled(tenantId) : true;
  return cartCouponView(code, result, subtotal, shippingEnabled);
}
