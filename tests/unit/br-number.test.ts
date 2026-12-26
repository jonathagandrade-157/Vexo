import { describe, expect, it } from "vitest";

import { couponFormSchema, couponLimitsSchema, firstFieldErrors } from "@/features/coupons/coupon-rules";
import { parseBrNumber } from "@/lib/number/br-number";

describe("parseBrNumber", () => {
  it.each([
    ["12,5", 12.5],
    ["15,00", 15],
    ["1.500,00", 1500],
    ["1.500", 1500],
    ["1.234.567,89", 1234567.89],
    ["R$ 1.500,50", 1500.5],
    ["12.5", 12.5],
    ["12.50", 12.5],
    ["0,99", 0.99],
    ["50", 50],
    [" 7 ", 7],
  ])("%s → %d", (input, expected) => {
    expect(parseBrNumber(input)).toEqual({ ok: true, value: expected });
  });

  it("'1.500' nunca vira 1,50", () => {
    expect(parseBrNumber("1.500")).toEqual({ ok: true, value: 1500 });
  });

  it.each(["", "abc", "1,2,3", "1.50,00", "12,", ",5", "-5", "1e3", "12.5.1"])("%j é recusado (formato)", (input) => {
    expect(parseBrNumber(input)).toEqual({ ok: false, reason: "format" });
  });

  it("casas demais são recusadas, sem arredondar", () => {
    expect(parseBrNumber("12,345")).toEqual({ ok: false, reason: "decimals" });
    expect(parseBrNumber("1234.567")).toEqual({ ok: false, reason: "decimals" });
    expect(parseBrNumber("10,5", 0)).toEqual({ ok: false, reason: "decimals" });
    expect(parseBrNumber("1.000", 0)).toEqual({ ok: true, value: 1000 });
  });
});

describe("formulário do cupom no formato brasileiro", () => {
  const base = { code: "VERAO10", startsLocal: "", endsLocal: "", usageLimit: "", perCustomerLimit: "" };

  it("aceita vírgula no percentual, no valor fixo e no mínimo", () => {
    const percent = couponFormSchema.parse({ ...base, kind: "percent", percentOff: "12,5", amountOff: "", minSubtotal: "1.500,00" });
    expect(percent).toMatchObject({ percentOff: 12.5, amountOff: null, minSubtotal: 1500 });
    const fixed = couponFormSchema.parse({ ...base, kind: "fixed", percentOff: "", amountOff: "15,00", minSubtotal: "" });
    expect(fixed).toMatchObject({ amountOff: 15, minSubtotal: 0 });
  });

  it("mensagens em português para texto, casas demais e limites", () => {
    const result = couponFormSchema.safeParse({
      ...base,
      kind: "fixed",
      percentOff: "",
      amountOff: "15,999",
      minSubtotal: "abc",
      usageLimit: "2,5",
      perCustomerLimit: "x",
    });
    expect(result.success).toBe(false);
    const errors = firstFieldErrors(result.error!);
    expect(errors).toMatchObject({
      amountOff: "Use no máximo 2 casas decimais.",
      minSubtotal: "Use um número, como 12,5 ou 1.500,00.",
      usageLimit: "Use um número inteiro.",
      perCustomerLimit: "Use um número inteiro, como 50.",
    });
  });

  it("percentual acima de 100 e limites na alteração", () => {
    const over = couponFormSchema.safeParse({ ...base, kind: "percent", percentOff: "100,5", amountOff: "", minSubtotal: "" });
    expect(firstFieldErrors(over.error!).percentOff).toBe("O percentual vai até 100.");
    expect(couponLimitsSchema.parse({ usageLimit: "1.000", perCustomerLimit: "", endsLocal: "" })).toEqual({ usageLimit: 1000, perCustomerLimit: null, endsLocal: null });
    expect(firstFieldErrors(couponLimitsSchema.safeParse({ usageLimit: "0", perCustomerLimit: "", endsLocal: "" }).error!).usageLimit).toBe(
      "Use um número maior que zero.",
    );
  });
});
