/**
 * JON-222 frete grátis, opção A (só texto, sem mudar preço): cupom de frete
 * grátis abaixo do mínimo diz quanto falta para ganhar o frete grátis. Só
 * promete com a loja cobrando frete pelo site e com o mínimo como único
 * motivo; cupom comum mantém o texto de antes.
 */
import { describe, expect, it } from "vitest";

import type { CouponCheckResult } from "@/features/coupons/check";
import { cartCouponView } from "@/features/coupons/cart-coupon-view";
import { couponFreeShippingMissingMessage } from "@/features/coupons/coupon-rules";

const below = (kind: "percent" | "fixed" | "free_shipping", minSubtotal: number): CouponCheckResult => ({
  ok: false,
  status: "minimum_not_met",
  message: "x",
  minSubtotal,
  kind,
});

describe("cupom de frete grátis no carrinho", () => {
  it("no valor exato do mínimo: vale (o banco devolve ok) e não há aviso de quanto falta", () => {
    const view = cartCouponView("FRETE", { ok: true, code: "FRETE", kind: "free_shipping", discount: 0 }, 150, true);
    expect(view).toEqual({ code: "FRETE", ok: true, kind: "free_shipping", discount: 0, warning: null });
  });

  it("um centavo abaixo: falta R$ 0,01 para ganhar frete grátis", () => {
    const view = cartCouponView("FRETE", below("free_shipping", 150), 149.99, true);
    expect(view).toMatchObject({ ok: false, kind: "free_shipping", discount: 0, tone: "neutral" });
    expect(view.warning).toMatch(/^Faltam R\$\s0,01 em produtos para ganhar frete grátis com o cupom FRETE\.$/);
  });

  it("cupom comum abaixo do mínimo: o texto de antes, sem falar de frete", () => {
    const view = cartCouponView("VERAO10", below("percent", 150), 70, true);
    expect(view).toMatchObject({ ok: false, kind: null, tone: "neutral" });
    expect(view.warning).toMatch(/^Faltam R\$\s80,00 em produtos para usar o cupom VERAO10\.$/);
    expect(cartCouponView("FIXO", below("fixed", 150), 70, true).warning).not.toMatch(/frete/i);
  });

  it("loja só com retirada (sem frete pelo site): nenhuma promessa, abaixo ou acima do mínimo", () => {
    const under = cartCouponView("FRETE", below("free_shipping", 150), 149.99, false);
    expect(under).toMatchObject({ ok: false, tone: "error" });
    expect(under.warning).not.toMatch(/Faltam|ganhar frete/);
    expect(under.warning).toContain("não vale para este pedido");
    const over = cartCouponView("FRETE", { ok: true, code: "FRETE", kind: "free_shipping", discount: 0 }, 200, false);
    expect(over).toMatchObject({ ok: false, tone: "error" });
  });

  it.each(["expired", "sold_out", "customer_limit", "not_started"] as const)("frete grátis recusado por %s: não promete frete grátis", (status) => {
    const view = cartCouponView("FRETE", { ok: false, status, message: "Este cupom expirou.", kind: "free_shipping", minSubtotal: 150 }, 100, true);
    expect(view).toMatchObject({ ok: false, kind: null, tone: "error" });
    expect(view.warning).not.toMatch(/frete grátis/i);
  });

  it("arredonda o que falta para o centavo, nunca abaixo de R$ 0,01", () => {
    expect(couponFreeShippingMissingMessage("FRETE", 0.004)).toMatch(/R\$\s0,01/);
    expect(couponFreeShippingMissingMessage("FRETE", 79.995)).toMatch(/R\$\s80,00/);
  });
});
