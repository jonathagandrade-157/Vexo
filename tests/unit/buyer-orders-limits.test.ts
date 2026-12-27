/**
 * JON-222 "Meus pedidos": chaves e veredictos dos limites de pedir código.
 * O IP vem primeiro; a espera só é lida; o suave do e-mail é contado antes
 * e separado dos tetos de hora e dia. A ordem com estado guardado está em
 * buyer-orders-request-flow.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let refuse: (key: string) => boolean = () => false;
let remaining: number | null = 0;
const checkRateLimit = vi.fn(async (key: string) => {
  calls.push(key);
  return { allowed: !refuse(key), retryAfterSeconds: 0 };
});
const cooldownRemaining = vi.fn(async (key: string) => {
  calls.push(`peek ${key}`);
  return remaining;
});
const startCooldown = vi.fn(async (key: string) => {
  calls.push(`start ${key}`);
  return true;
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/security/rate-limit", () => ({
  checkRateLimit: (key: string) => checkRateLimit(key),
  cooldownRemaining: (key: string) => cooldownRemaining(key),
  startCooldown: (key: string) => startCooldown(key),
}));
vi.mock("@/features/auth/rate-limit", () => ({ isDisposableBrowserLab: () => false }));
vi.mock("@/features/buyer-orders/crypto", () => ({ rateLimitKey: (value: string) => `k(${value.replace(/\n/g, "|")})` }));

const { BUYER_LIMITS, checkEmailHardLimit, checkEmailSoftLimit, checkIpCodeRequestLimit, resendWaitRemaining, startResendWait } = await import(
  "@/features/buyer-orders/limits"
);

describe("limites de pedir código", () => {
  beforeEach(() => {
    calls.length = 0;
    refuse = () => false;
    remaining = 0;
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
    remaining = null;
    expect(await resendWaitRemaining("t1", "ana@example.test", "b")).toBe("unavailable");
  });

  it("suave do e-mail: uma chave só, por loja e e-mail; acima pede captcha", async () => {
    expect(await checkEmailSoftLimit("t1", "ana@example.test")).toBe("ok");
    expect(calls).toEqual(["buyer:code:email:k(t1|ana@example.test)"]);
    refuse = () => true;
    expect(await checkEmailSoftLimit("t1", "ana@example.test")).toBe("captcha");
  });

  it("tetos do e-mail: hora e dia, sem tocar no suave; qualquer um acima bloqueia", async () => {
    expect(await checkEmailHardLimit("t1", "ana@example.test")).toBe("ok");
    expect(calls).toEqual(["buyer:code:email:hour:k(t1|ana@example.test)", "buyer:code:email:day:k(t1|ana@example.test)"]);
    refuse = (key) => key.startsWith("buyer:code:email:day:");
    expect(await checkEmailHardLimit("t1", "ana@example.test")).toBe("blocked");
  });

  it("espera por loja, e-mail e navegador: ler não gasta; começar é outra chamada", async () => {
    remaining = 37;
    expect(await resendWaitRemaining("t1", "ana@example.test", "b")).toBe(37);
    expect(await startResendWait("t1", "ana@example.test", "b")).toBe(true);
    expect(calls).toEqual(["peek buyer:code:cooldown:k(t1|ana@example.test|b)", "start buyer:code:cooldown:k(t1|ana@example.test|b)"]);
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});
