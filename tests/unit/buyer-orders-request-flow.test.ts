/**
 * JON-222 "Meus pedidos", revisão de 90ded7e: a ordem dos limites com o
 * contador guardando estado (não só respostas simuladas). A ação e
 * ./limits.ts são os reais; só o limiter do Postgres vira um mapa em
 * memória com o mesmo comportamento (janela fixa em check_rate_limit;
 * espera que começa num instante em rate_limit_cooldown_*), num relógio
 * controlado pelo teste.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

let now = 0;
const windows = new Map<string, number>();
const cooldowns = new Map<string, number>();
const rateLimitFake = {
  checkRateLimit: async (key: string, windowSeconds: number, max: number) => {
    const start = Math.floor(now / windowSeconds) * windowSeconds;
    const slot = `${key}@${start}`;
    const count = (windows.get(slot) ?? 0) + 1;
    windows.set(slot, count);
    return { allowed: count <= max, retryAfterSeconds: start + windowSeconds - now };
  },
  cooldownRemaining: async (key: string, seconds: number) => Math.max(0, Math.ceil((cooldowns.get(key) ?? -Infinity) + seconds - now)),
  startCooldown: async (key: string) => {
    cooldowns.set(key, now);
    return true;
  },
};
const counted = (prefix: string) => [...windows].filter(([slot]) => slot.startsWith(prefix)).reduce((sum, [, count]) => sum + count, 0);

const rpc = vi.fn();
const turnstile = { verdict: "failed" as "ok" | "failed" };
const tenant = { id: "11111111-1111-4111-8111-111111111111", name: "Loja Sintética", slug: "loja" };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/security/rate-limit", () => ({ ...rateLimitFake, getClientIp: () => "203.0.113.7" }));
vi.mock("@/features/auth/rate-limit", () => ({ isDisposableBrowserLab: () => false }));
vi.mock("@/features/buyer-orders/crypto", () => ({
  rateLimitKey: (value: string) => `k(${value.replace(/\n/g, "|")})`,
  generateLoginCode: () => "123456",
  hashLoginCode: () => "c".repeat(64),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", () => ({ after: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: () => ({ rpc }) }));
vi.mock("@/features/storefront/resolve-tenant", () => ({ resolveStorefrontTenant: async () => ({ status: "ready", tenant }) }));
vi.mock("@/features/storefront/own-domain", () => ({ isOwnDomainRequest: async () => false, storePagePath: (_s: string, path: string) => path }));
vi.mock("@/lib/security/turnstile-verify", () => ({ turnstileServerConfigured: () => true, verifyTurnstileToken: async () => turnstile.verdict }));
vi.mock("@/features/buyer-orders/send-code", () => ({ sendBuyerLoginCode: vi.fn() }));
vi.mock("@/features/buyer-orders/session", () => ({
  BUYER_CODE_TTL_SECONDS: 600,
  BUYER_SESSION_DAYS: 30,
  browserBinding: async () => "b".repeat(43),
  currentBrowserHash: async () => "b".repeat(43),
  newSessionToken: () => ({ token: "t", hash: "d".repeat(64) }),
  storeSession: vi.fn(),
  endBuyerSession: vi.fn(),
}));

const { RESEND_WAIT } = await import("@/features/buyer-orders/state");
const { buyerAccessAction } = await import("@/features/buyer-orders/actions");

const ask = (intent: "request" | "resend" = "request", email = "ana@example.test") => {
  const data = new FormData();
  data.set("email", email);
  data.set("intent", intent);
  return buyerAccessAction("loja", { step: "email" }, data);
};

beforeEach(() => {
  now = 1_800_000_000 - (1_800_000_000 % 86_400); // começo de um dia, de uma hora e de uma janela de 15 min
  windows.clear();
  cooldowns.clear();
  rpc.mockReset().mockResolvedValue({ data: true, error: null });
  turnstile.verdict = "failed";
  vi.stubEnv("RESEND_API_KEY", "re_sintetica");
  vi.stubEnv("EMAIL_FROM", "loja@example.test");
});

describe("Meus pedidos: pedir código com o contador guardando estado", () => {
  it("4º pedido pede o Turnstile; resolvido em 10 s, o código sai (não cai em espera); reenvio antes de 60 s mostra o que falta", async () => {
    for (let i = 0; i < 3; i++) {
      expect(await ask()).toMatchObject({ step: "code", resendIn: 60 });
      now += 61;
    }
    expect(rpc).toHaveBeenCalledTimes(3);

    // 4º pedido em 15 min: o e-mail passou do suave; Turnstile não resolvido. Nada emitido, nenhuma espera começou.
    expect(await ask()).toMatchObject({ step: "email", captcha: true });
    expect(rpc).toHaveBeenCalledTimes(3);

    // A pessoa resolve em 10 s e envia de novo: o código sai.
    now += 10;
    turnstile.verdict = "ok";
    expect(await ask()).toEqual({ step: "code", email: "ana@example.test", maskedEmail: expect.any(String), resendIn: 60 });
    expect(rpc).toHaveBeenCalledTimes(4);

    // Reenvio 18 s depois: espera com os segundos que faltam de verdade, sem emitir nem contar o e-mail.
    now += 18;
    const softBefore = counted("buyer:code:email:k(");
    expect(await ask("resend")).toMatchObject({ step: "code", notice: RESEND_WAIT, resendIn: 42 });
    expect(rpc).toHaveBeenCalledTimes(4);
    expect(counted("buyer:code:email:k(")).toBe(softBefore);

    // Passados os 60 s, o reenvio emite (o suave ainda pede Turnstile, já resolvido).
    now += 42;
    expect(await ask("resend")).toMatchObject({ step: "code", resendIn: 60 });
    expect(rpc).toHaveBeenCalledTimes(5);
  });

  it("barrado no Turnstile não gasta o teto de hora nem de dia do e-mail", async () => {
    for (let i = 0; i < 3; i++) {
      await ask();
      now += 61;
    }
    const hourBefore = counted("buyer:code:email:hour:");
    const dayBefore = counted("buyer:code:email:day:");
    for (let i = 0; i < 10; i++) expect(await ask()).toMatchObject({ step: "email", captcha: true });
    expect(counted("buyer:code:email:hour:")).toBe(hourBefore);
    expect(counted("buyer:code:email:day:")).toBe(dayBefore);

    // A dona do e-mail resolve o Turnstile e recebe o código: o teto dela não foi gasto.
    turnstile.verdict = "ok";
    expect(await ask()).toMatchObject({ step: "code", resendIn: 60 });
  });

  it("banco fora do ar na emissão: nenhuma espera; o próximo pedido emite", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    expect(await ask()).toMatchObject({ step: "email", error: expect.any(String) });
    now += 5;
    expect(await ask()).toMatchObject({ step: "code", resendIn: 60 });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("e-mail com e sem pedido: a mesma espera depois da emissão", async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null });
    await ask("request", "sem@example.test");
    await ask("request", "ana@example.test");
    now += 30;
    expect(await ask("resend", "sem@example.test")).toMatchObject({ notice: RESEND_WAIT, resendIn: 30 });
    expect(await ask("resend", "ana@example.test")).toMatchObject({ notice: RESEND_WAIT, resendIn: 30 });
  });
});
