import type { CouponCheckResult } from "./check";
import { couponFreeShippingMissingMessage, couponMissingMessage } from "./coupon-rules";
import type { AppliedCouponView } from "./coupon-view";

/**
 * Como o carrinho e o checkout mostram o cupom gravado, a partir da
 * conferência do banco (`quoteCoupon`) e de a loja cobrar frete pelo site.
 * Só promete frete grátis quando o cupom é de frete grátis, a loja tem
 * frete e o único motivo para ainda não valer é o mínimo. Recusado por
 * outro motivo (vencido, esgotado, limite), nada de frete grátis no texto.
 * `shippingEnabled` só precisa vir quando o cupom é de frete grátis.
 */
export function cartCouponView(code: string, result: CouponCheckResult, subtotal: number, shippingEnabled: boolean): AppliedCouponView {
  const freeShipping = result.kind === "free_shipping";
  if (freeShipping && !shippingEnabled && (result.ok || result.status === "minimum_not_met")) {
    // O pedido recusaria (coupon_no_shipping): a loja não cobra frete pelo site. Não prometer o que ela não oferece.
    const shown = result.ok ? result.code : code;
    return {
      code: shown,
      ok: false,
      kind: "free_shipping",
      discount: 0,
      warning: `O cupom ${shown} é de frete grátis, e esta loja combina a entrega sem cobrar frete pelo site. Ele não vale para este pedido.`,
      tone: "error",
    };
  }
  if (result.ok) return { code: result.code, ok: true, kind: result.kind, discount: result.discount, warning: null };
  if (result.status === "minimum_not_met" && result.minSubtotal !== undefined && result.minSubtotal > subtotal) {
    const missing = result.minSubtotal - subtotal;
    return freeShipping
      ? { code, ok: false, kind: "free_shipping", discount: 0, warning: couponFreeShippingMissingMessage(code, missing), tone: "neutral" }
      : { code, ok: false, kind: null, discount: 0, warning: couponMissingMessage(code, missing), tone: "neutral" };
  }
  return { code, ok: false, kind: null, discount: 0, warning: `O cupom ${code} não vale para o carrinho atual: ${result.message}`, tone: "error" };
}
