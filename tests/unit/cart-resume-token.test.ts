import { describe, expect, it } from "vitest";

import {
  CART_FORGET_TTL_SECONDS,
  CART_RESUME_TTL_SECONDS,
  createCartLinkToken,
  deriveCartResumeKey,
  verifyCartLinkToken,
} from "@/lib/security/cart-resume-token";

const key = deriveCartResumeKey("test-secret-with-enough-length");
const otherKey = deriveCartResumeKey("another-secret-with-enough-length");
const tenantId = "11111111-1111-4111-8111-111111111111";
const otherTenantId = "33333333-3333-4333-8333-333333333333";
const recordId = "22222222-2222-4222-8222-222222222222";
const otherRecordId = "44444444-4444-4444-8444-444444444444";
const now = Date.UTC(2027, 0, 2, 12, 0, 0);

const verify = (token: string | null | undefined, over: Partial<Parameters<typeof verifyCartLinkToken>[0]> = {}) =>
  verifyCartLinkToken({ key, purpose: "resume", tenantId, recordId, token, now, ...over });

describe("link assinado do carrinho abandonado", () => {
  it("vale para a mesma loja, o mesmo carrinho e a mesma finalidade", () => {
    const token = createCartLinkToken({ key, purpose: "resume", tenantId, recordId, now });
    expect(verify(token)).toBe("valid");
  });

  it("vale 7 dias para retomar e expira exatamente no limite", () => {
    const token = createCartLinkToken({ key, purpose: "resume", tenantId, recordId, now });
    const limit = now + CART_RESUME_TTL_SECONDS * 1000;
    expect(CART_RESUME_TTL_SECONDS).toBe(7 * 24 * 3600);
    expect(verify(token, { now: limit - 1000 })).toBe("valid");
    expect(verify(token, { now: limit })).toBe("expired");
  });

  it("o link de apagar dados vale 30 dias (o prazo de guarda)", () => {
    const token = createCartLinkToken({ key, purpose: "forget", tenantId, recordId, now });
    const limit = now + CART_FORGET_TTL_SECONDS * 1000;
    expect(verify(token, { purpose: "forget", now: limit - 1000 })).toBe("valid");
    expect(verify(token, { purpose: "forget", now: limit })).toBe("expired");
  });

  it("recusa link de outra loja, de outro carrinho e de outra chave", () => {
    const token = createCartLinkToken({ key, purpose: "resume", tenantId, recordId, now });
    expect(verify(token, { tenantId: otherTenantId })).toBe("invalid");
    expect(verify(token, { recordId: otherRecordId })).toBe("invalid");
    expect(verify(token, { key: otherKey })).toBe("invalid");
  });

  it("o link de retomar nunca serve para apagar, nem o de apagar para retomar", () => {
    const resume = createCartLinkToken({ key, purpose: "resume", tenantId, recordId, now });
    const forget = createCartLinkToken({ key, purpose: "forget", tenantId, recordId, now });
    expect(verify(resume, { purpose: "forget" })).toBe("invalid");
    expect(verify(forget, { purpose: "resume" })).toBe("invalid");
  });

  it("recusa adulteração da expiração, da assinatura e lixo", () => {
    const token = createCartLinkToken({ key, purpose: "resume", tenantId, recordId, now });
    const [expires, sig] = token.split(".") as [string, string];
    const later = (Number.parseInt(expires, 36) + 999_999).toString(36);
    expect(verify(`${later}.${sig}`)).toBe("invalid");
    expect(verify(`${expires}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`)).toBe("invalid");
    expect(verify(`0${expires}.${sig}`)).toBe("invalid");
    for (const garbage of [null, undefined, "", "abc", "a.b.c", `${expires}.`, "x".repeat(200)]) {
      expect(verify(garbage)).toBe("invalid");
    }
  });

  it("um link expirado adulterado continua 'invalid', não 'expired' (quem não tem a chave não distingue)", () => {
    const token = createCartLinkToken({ key, purpose: "resume", tenantId, recordId, now });
    const [expires, sig] = token.split(".") as [string, string];
    const tampered = `${(Number.parseInt(expires, 36) - 10).toString(36)}.${sig}`;
    expect(verify(tampered, { now: now + CART_RESUME_TTL_SECONDS * 2000 })).toBe("invalid");
  });

  it("não lança com identificadores que não são UUID", () => {
    expect(() => createCartLinkToken({ key, purpose: "resume", tenantId: "x", recordId, now })).toThrow();
    expect(verify("a.b", { tenantId: "x" })).toBe("invalid");
  });

  it("recusa segredo curto", () => {
    expect(() => deriveCartResumeKey("curto")).toThrow();
  });
});
