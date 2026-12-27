import { describe, expect, it } from "vitest";

import { couponDisplayState, couponValueLabel, toBrasiliaLocalInput } from "@/features/coupons/coupon-display";
import { couponLimitsSchema } from "@/features/coupons/coupon-rules";

const base = { status: "active" as const, startsAt: null, endsAt: null, usageLimit: null, usesCount: 0 };
const now = new Date("2026-12-26T15:00:00Z");

describe("cupom no painel", () => {
  it("rótulo do valor por tipo", () => {
    expect(couponValueLabel("percent", 12.5, null)).toBe("12,5% de desconto");
    expect(couponValueLabel("fixed", null, 15)).toMatch(/^R\$\s15,00 de desconto$/);
    expect(couponValueLabel("free_shipping", null, null)).toBe("Frete grátis");
  });

  it("estado: pausado vence tudo; depois encerrado, agendado e esgotado", () => {
    expect(couponDisplayState(base, now)).toBe("active");
    expect(couponDisplayState({ ...base, status: "paused", usageLimit: 1, usesCount: 1 }, now)).toBe("paused");
    expect(couponDisplayState({ ...base, endsAt: "2026-12-26T15:00:00Z" }, now)).toBe("expired");
    expect(couponDisplayState({ ...base, startsAt: "2026-12-27T03:00:00Z" }, now)).toBe("scheduled");
    expect(couponDisplayState({ ...base, usageLimit: 3, usesCount: 3 }, now)).toBe("sold_out");
    expect(couponDisplayState({ ...base, usageLimit: 3, usesCount: 2 }, now)).toBe("active");
  });

  it("data de fim volta ao campo no horário de Brasília (o mesmo que o banco lê)", () => {
    expect(toBrasiliaLocalInput("2027-03-01T02:59:00Z")).toBe("2027-02-28T23:59");
    expect(toBrasiliaLocalInput(null)).toBe("");
  });

  it("limites: vazio é sem limite; zero, fração e data malformada são recusados", () => {
    expect(couponLimitsSchema.parse({ usageLimit: "", perCustomerLimit: "", endsLocal: "" })).toEqual({ usageLimit: null, perCustomerLimit: null, endsLocal: null });
    expect(couponLimitsSchema.parse({ usageLimit: "10", perCustomerLimit: "1", endsLocal: "2027-01-31T23:59" })).toEqual({
      usageLimit: 10,
      perCustomerLimit: 1,
      endsLocal: "2027-01-31T23:59",
    });
    expect(couponLimitsSchema.safeParse({ usageLimit: "0" }).success).toBe(false);
    expect(couponLimitsSchema.safeParse({ perCustomerLimit: "1.5" }).success).toBe(false);
    expect(couponLimitsSchema.safeParse({ endsLocal: "31/01/2027" }).success).toBe(false);
  });
});
