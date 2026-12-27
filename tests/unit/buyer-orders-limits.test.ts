/**
 * JON-222 "Meus pedidos": ordem dos limites de pedir código. O IP vem
 * primeiro e, recusado, para ali: um IP barrado não gasta a cota do e-mail
 * de ninguém. O limite suave do IP é 10; o do e-mail, 3.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let refuse: (key: string) => boolean = () => false;
const checkRateLimit = vi.fn(async (key: string) => {
  calls.push(key);
  return { allowed: !refuse(key), retryAfterSeconds: 0 };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/security/rate-limit", () => ({ checkRateLimit: (key: string) => checkRateLimit(key) }));
vi.mock("@/features/auth/rate-limit", () => ({ isDisposableBrowserLab: () => false }));
vi.mock("@/features/buyer-orders/crypto", () => ({ rateLimitKey: (value: string) => `k(${value.replace(/\n/g, "|")})` }));

const { BUYER_LIMITS, checkEmailCodeRequestLimit, checkIpCodeRequestLimit, checkResendWait } = await import("@/features/buyer-orders/limits");

describe("limites de pedir código", () => {
  beforeEach(() => {
    calls.length = 0;
    refuse = () => false;
  });

  it("IP: 10 sem verificação, 30 por hora; e-mail: 3 sem verificação, 10 por hora e 20 por dia", () => {
    expect(BUYER_LIMITS.requestSoftIp.max).toBe(10);
    expect(BUYER_LIMITS.requestHardIp.max).toBe(30);
    expect(BUYER_LIMITS.requestSoftEmail.max).toBe(3);
    expect(BUYER_LIMITS.requestHardEmail.max).toBe(10);
    expect(BUYER_LIMITS.requestDailyEmail.max).toBe(20);
    expect(BUYER_LIMITS.resendWait).toEqual({ windowSeconds: 60, max: 1 });
  });

  it("o passo do IP só conta chaves do IP", async () => {
    expect(await checkIpCodeRequestLimit("203.0.113.7")).toBe("ok");
    expect(calls).toEqual(["buyer:code:ip:k(203.0.113.7)", "buyer:code:ip:hour:k(203.0.113.7)"]);
  });

  it("IP acima do teto: blocked; acima do suave: captcha", async () => {
    refuse = (key) => key.startsWith("buyer:code:ip:hour:");
    expect(await checkIpCodeRequestLimit("203.0.113.7")).toBe("blocked");
    refuse = (key) => key === "buyer:code:ip:k(203.0.113.7)";
    expect(await checkIpCodeRequestLimit("203.0.113.7")).toBe("captcha");
  });

  it("limiter fora do ar: unavailable", async () => {
    checkRateLimit.mockResolvedValueOnce(null as never);
    expect(await checkIpCodeRequestLimit("203.0.113.7")).toBe("unavailable");
  });

  it("e-mail: chaves por loja e e-mail; teto por hora ou por dia bloqueia, o suave pede captcha", async () => {
    expect(await checkEmailCodeRequestLimit("t1", "ana@example.test")).toBe("ok");
    expect(calls.every((key) => key.includes("k(t1|ana@example.test)"))).toBe(true);
    refuse = (key) => key.startsWith("buyer:code:email:day:");
    expect(await checkEmailCodeRequestLimit("t1", "ana@example.test")).toBe("blocked");
    refuse = (key) => key.startsWith("buyer:code:email:k(");
    expect(await checkEmailCodeRequestLimit("t1", "ana@example.test")).toBe("captcha");
  });

  it("espera de 60 s por navegador e e-mail", async () => {
    expect(await checkResendWait("t1", "ana@example.test", "b".repeat(64))).toBe("ok");
    refuse = (key) => key.startsWith("buyer:code:wait:");
    expect(await checkResendWait("t1", "ana@example.test", "b".repeat(64))).toBe("wait");
  });
});
