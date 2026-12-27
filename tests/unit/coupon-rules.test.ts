import { describe, expect, it } from "vitest";

import { friendlyCheckoutError } from "@/features/checkout/schema";
import { couponFormSchema, couponMissingMessage, couponStatusMessage, friendlyCouponError, isCouponCodeFormat, normalizeCouponCode } from "@/features/coupons/coupon-rules";

describe("cupom: código", () => {
  it("normaliza como o banco: maiúsculas, sem espaços nas pontas", () => {
    expect(normalizeCouponCode("  verao10 ")).toBe("VERAO10");
    expect(normalizeCouponCode(null)).toBe("");
  });

  it("aceita 3 a 30 letras, números, hífen e sublinhado, começando por letra ou número", () => {
    expect(isCouponCodeFormat("ab1")).toBe(true);
    expect(isCouponCodeFormat("BLACK-FRIDAY_2026")).toBe(true);
    expect(isCouponCodeFormat("ab")).toBe(false);
    expect(isCouponCodeFormat("-ABC")).toBe(false);
    expect(isCouponCodeFormat("DESCONTO 10")).toBe(false);
    expect(isCouponCodeFormat("A".repeat(31))).toBe(false);
  });
});

describe("cupom: mensagens ao comprador", () => {
  it("inválido não diz por quê (inexistente, pausado ou de outra loja respondem igual)", () => {
    expect(couponStatusMessage("invalid")).toBe("Cupom inválido. Confira o código.");
  });

  it("vencido, esgotado e mínimo com valor em reais", () => {
    expect(couponStatusMessage("expired")).toBe("Este cupom expirou.");
    expect(couponStatusMessage("sold_out")).toBe("Este cupom esgotou.");
    expect(couponStatusMessage("minimum_not_met", 150)).toBe("Este cupom vale para compras a partir de R$\u00a0150,00 em produtos.");
  });

  it("erros do checkout viram mensagem clara; erro que não é de cupom segue o mapeamento do checkout", () => {
    expect(friendlyCouponError("coupon_sold_out")).toBe("Este cupom esgotou.");
    expect(friendlyCouponError("coupon_no_shipping")).toBe("Este cupom é de frete grátis, e o pedido não tem frete a pagar.");
    expect(friendlyCouponError("coupon_desconhecido")).toBe("Cupom inválido. Confira o código.");
    expect(friendlyCouponError("insufficient stock for product Caneca")).toBeNull();
    expect(friendlyCheckoutError("coupon_expired")).toBe("Este cupom expirou. O pedido não foi criado. O resumo já mostra o total sem o desconto: confira e envie de novo.");
    expect(friendlyCheckoutError("insufficient stock for product Caneca")).toContain("não tem estoque suficiente");
  });
});

describe("cupom: formulário do painel", () => {
  const base = { code: "verao", kind: "percent", percentOff: "10", amountOff: "", minSubtotal: "", startsLocal: "", endsLocal: "", usageLimit: "", perCustomerLimit: "" };

  it("percentual válido: código normalizado, mínimo 0, campos vazios viram nulos", () => {
    const parsed = couponFormSchema.parse(base);
    expect(parsed).toEqual({
      code: "VERAO",
      kind: "percent",
      percentOff: 10,
      amountOff: null,
      minSubtotal: 0,
      startsLocal: null,
      endsLocal: null,
      usageLimit: null,
      perCustomerLimit: null,
    });
  });

  it("exige o valor do tipo escolhido e descarta o do outro tipo", () => {
    expect(couponFormSchema.safeParse({ ...base, percentOff: "" }).success).toBe(false);
    expect(couponFormSchema.safeParse({ ...base, kind: "fixed", percentOff: "10", amountOff: "" }).success).toBe(false);
    expect(couponFormSchema.parse({ ...base, kind: "fixed", amountOff: "15.5" })).toMatchObject({ amountOff: 15.5, percentOff: null });
    expect(couponFormSchema.parse({ ...base, kind: "free_shipping" })).toMatchObject({ amountOff: null, percentOff: null });
  });

  it("percentual acima de 100, limites não inteiros e fim antes do início são recusados", () => {
    expect(couponFormSchema.safeParse({ ...base, percentOff: "101" }).success).toBe(false);
    expect(couponFormSchema.safeParse({ ...base, usageLimit: "1.5" }).success).toBe(false);
    const period = couponFormSchema.safeParse({ ...base, startsLocal: "2026-12-31T10:00", endsLocal: "2026-12-31T09:00" });
    expect(period.success).toBe(false);
    expect(period.error?.issues[0]?.path).toEqual(["endsLocal"]);
  });

  it("abaixo do mínimo: diz quanto falta, em reais, sem tom de erro", () => {
    expect(couponMissingMessage("VERAO10", 80)).toMatch(/^Faltam R\$\s80,00 em produtos para usar o cupom VERAO10\.$/);
    expect(couponMissingMessage("VERAO10", 0.004)).toMatch(/R\$\s0,01/);
    expect(couponMissingMessage("VERAO10", 79.995)).toMatch(/R\$\s80,00/);
  });
});
