/**
 * JON-222 "Meus pedidos": a resposta não revela quem é cliente. Pedir código
 * com e sem pedido devolve o mesmo estado; código errado, vencido, travado
 * ou pedido em outro navegador devolve a mesma frase, no mesmo passo. Os
 * limites seguem a ordem de ./limits.ts: IP primeiro, e um IP barrado não
 * chega a contar nada do e-mail.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const afterTasks: (() => unknown)[] = [];
const sendBuyerLoginCode = vi.fn(async () => true);
let browserHash: string | null = "b".repeat(64);
let resolution: { status: string; tenant?: unknown } = { status: "ready" };
let ownDomain = false;
const redirect = vi.fn((path: string) => {
  throw new Error(`NEXT_REDIRECT ${path}`);
});
const limits = {
  checkIpCodeRequestLimit: vi.fn(async () => "ok"),
  resendWaitRemaining: vi.fn(async (): Promise<number | "unavailable"> => 0),
  startResendWait: vi.fn(async () => true),
  checkEmailSoftLimit: vi.fn(async () => "ok"),
  checkEmailHardLimit: vi.fn(async () => "ok"),
  checkCodeVerifyLimit: vi.fn(async () => "ok"),
};
const turnstile = { configured: false, verdict: "ok" as "ok" | "failed" | "unavailable" };
const tenant = { id: "11111111-1111-4111-8111-111111111111", name: "Loja Sintética", slug: "loja" };

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }) }));
vi.mock("next/server", () => ({ after: (task: () => unknown) => afterTasks.push(task) }));
vi.mock("next/navigation", () => ({ redirect }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServiceRoleClient: () => ({ rpc }) }));
vi.mock("@/features/storefront/resolve-tenant", () => ({ resolveStorefrontTenant: async () => resolution }));
vi.mock("@/features/storefront/own-domain", () => ({
  isOwnDomainRequest: async () => ownDomain,
  storePagePath: (storeSlug: string, path: string, own: boolean) => (own ? path : `/loja/${storeSlug}${path}`),
}));
vi.mock("@/lib/security/turnstile-verify", () => ({
  turnstileServerConfigured: () => turnstile.configured,
  verifyTurnstileToken: async () => turnstile.verdict,
}));
vi.mock("@/features/buyer-orders/limits", () => limits);
vi.mock("@/features/buyer-orders/send-code", () => ({ sendBuyerLoginCode }));
vi.mock("@/features/buyer-orders/crypto", () => ({ generateLoginCode: () => "123456", hashLoginCode: () => "c".repeat(64) }));
vi.mock("@/features/buyer-orders/session", () => ({
  BUYER_CODE_TTL_SECONDS: 600,
  BUYER_SESSION_DAYS: 30,
  browserBinding: async () => "b".repeat(64),
  currentBrowserHash: async () => browserHash,
  newSessionToken: () => ({ token: "t", hash: "d".repeat(64) }),
  storeSession: vi.fn(),
  endBuyerSession: vi.fn(),
}));

const { CODE_REJECTED, NEW_CODE_REQUESTED, RESEND_WAIT } = await import("@/features/buyer-orders/state");
const { buyerAccessAction, requestBuyerCodeAction, signOutBuyerAction, verifyBuyerCodeAction } = await import("@/features/buyer-orders/actions");

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const codeStep = { step: "code", email: "ana@example.test", maskedEmail: "an***@example.test" };

beforeEach(() => {
  rpc.mockReset();
  sendBuyerLoginCode.mockClear();
  redirect.mockClear();
  afterTasks.length = 0;
  browserHash = "b".repeat(64);
  resolution = { status: "ready", tenant };
  ownDomain = false;
  turnstile.configured = false;
  turnstile.verdict = "ok";
  for (const fn of Object.values(limits)) (fn as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue("ok");
  limits.resendWaitRemaining.mockReset().mockResolvedValue(0);
  limits.startResendWait.mockReset().mockResolvedValue(true);
  vi.stubEnv("RESEND_API_KEY", "re_sintetica");
  vi.stubEnv("EMAIL_FROM", "loja@example.test");
});

describe("Meus pedidos: respostas iguais com e sem pedido", () => {
  it("pedir código: mesmo estado com e sem pedido; o e-mail só sai depois da resposta e só com pedido", async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null });
    const without = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(afterTasks).toHaveLength(0);

    rpc.mockResolvedValueOnce({ data: true, error: null });
    const withOrder = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(withOrder).toEqual(without);
    expect(withOrder).toEqual({ ...codeStep, resendIn: 60 });
    expect(sendBuyerLoginCode).not.toHaveBeenCalled();
    expect(afterTasks).toHaveLength(1);
    await afterTasks[0]!();
    expect(sendBuyerLoginCode).toHaveBeenCalledTimes(1);
  });

  it("Resend fora do ar: a resposta já saiu igual; a falha do envio não muda nada", async () => {
    sendBuyerLoginCode.mockResolvedValueOnce(false);
    rpc.mockResolvedValueOnce({ data: true, error: null });
    const result = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(result).toEqual({ ...codeStep, resendIn: 60 });
    await expect(afterTasks[0]!()).resolves.toBe(false);
  });

  it.each(["invalid", "expired", "locked"])("código %s: mesma frase e mesmo passo, sem tentativas restantes", async (status) => {
    rpc.mockResolvedValueOnce({ data: { status }, error: null });
    const result = await verifyBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test", code: "000000" }));
    expect(result).toEqual({ ...codeStep, error: CODE_REJECTED });
  });

  it("sem o cookie do navegador: a mesma resposta, sem chamar o banco", async () => {
    browserHash = null;
    const result = await verifyBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test", code: "000000" }));
    expect(result).toEqual({ ...codeStep, error: CODE_REJECTED });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("sem RESEND_API_KEY ou EMAIL_FROM: indisponível, sem tocar no banco", async () => {
    vi.stubEnv("EMAIL_FROM", "");
    const result = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(result.step).toBe("email");
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("Meus pedidos: limites e Turnstile", () => {
  it("IP barrado: recusa sem contar nada do e-mail nem tocar no banco", async () => {
    limits.checkIpCodeRequestLimit.mockResolvedValueOnce("blocked");
    const result = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(result).toMatchObject({ step: "email", error: expect.stringContaining("15 minutos") });
    expect(limits.resendWaitRemaining).not.toHaveBeenCalled();
    expect(limits.checkEmailSoftLimit).not.toHaveBeenCalled();
    expect(limits.checkEmailHardLimit).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("IP acima do limite suave e sem TURNSTILE_SECRET_KEY: recusa até a janela passar, sem contar o e-mail", async () => {
    limits.checkIpCodeRequestLimit.mockResolvedValueOnce("captcha");
    const result = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(result).toMatchObject({ step: "email", error: expect.stringContaining("15 minutos") });
    expect(result).not.toHaveProperty("captcha");
    expect(limits.checkEmailSoftLimit).not.toHaveBeenCalled();
  });

  it("IP acima do limite suave, Turnstile configurado e não resolvido: pede a verificação, sem contar o e-mail", async () => {
    turnstile.configured = true;
    turnstile.verdict = "failed";
    limits.checkIpCodeRequestLimit.mockResolvedValueOnce("captcha");
    const result = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(result).toMatchObject({ step: "email", captcha: true });
    expect(limits.checkEmailSoftLimit).not.toHaveBeenCalled();
  });

  it("Turnstile resolvido no passo do IP vale também para o limite suave do e-mail", async () => {
    turnstile.configured = true;
    limits.checkIpCodeRequestLimit.mockResolvedValueOnce("captcha");
    limits.checkEmailSoftLimit.mockResolvedValueOnce("captcha");
    rpc.mockResolvedValueOnce({ data: false, error: null });
    const result = await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(result).toEqual({ ...codeStep, resendIn: 60 });
  });

  it("e-mail acima do limite suave sem Turnstile: recusa sem contar hora nem dia; acima do teto: recusa mesmo com Turnstile", async () => {
    limits.checkEmailSoftLimit.mockResolvedValueOnce("captcha");
    expect(await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }))).toMatchObject({ step: "email" });
    expect(limits.checkEmailHardLimit).not.toHaveBeenCalled();
    turnstile.configured = true;
    turnstile.verdict = "failed";
    limits.checkEmailSoftLimit.mockResolvedValueOnce("captcha");
    expect(await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }))).toMatchObject({ step: "email", captcha: true });
    expect(limits.checkEmailHardLimit).not.toHaveBeenCalled();
    turnstile.verdict = "ok";
    limits.checkEmailHardLimit.mockResolvedValueOnce("blocked");
    expect(await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }))).toMatchObject({ step: "email" });
    expect(rpc).not.toHaveBeenCalled();
    expect(limits.startResendWait).not.toHaveBeenCalled();
  });

  it("novo pedido antes de 60 s no mesmo navegador: passo do código com os segundos que faltam, sem gastar a cota do e-mail", async () => {
    limits.resendWaitRemaining.mockResolvedValueOnce(42);
    const result = await buyerAccessAction("loja", { ...codeStep, step: "code" }, form({ email: "ana@example.test", intent: "resend" }));
    expect(result).toEqual({ ...codeStep, notice: RESEND_WAIT, resendIn: 42 });
    expect(limits.checkEmailSoftLimit).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a espera só começa com o código emitido: banco fora do ar não faz ninguém esperar", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    expect(await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }))).toMatchObject({ step: "email" });
    expect(limits.startResendWait).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: false, error: null });
    await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }));
    expect(limits.startResendWait).toHaveBeenCalledTimes(1);
  });
});

describe("Meus pedidos: passos e loja", () => {
  it("pedir um novo código: avisa que foi pedido, com a mesma resposta com e sem pedido", async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null });
    const without = await buyerAccessAction("loja", { ...codeStep, step: "code" }, form({ email: "ana@example.test", intent: "resend" }));
    rpc.mockResolvedValueOnce({ data: true, error: null });
    const withOrder = await buyerAccessAction("loja", { ...codeStep, step: "code" }, form({ email: "ana@example.test", intent: "resend" }));
    expect(withOrder).toEqual(without);
    expect(withOrder).toEqual({ ...codeStep, resendIn: 60, notice: NEW_CODE_REQUESTED });
  });

  it("usar outro e-mail: volta ao passo do e-mail sem tocar no servidor", async () => {
    const result = await buyerAccessAction("loja", { ...codeStep, step: "code" }, form({ email: "ana@example.test", intent: "change-email" }));
    expect(result).toEqual({ step: "email", email: "ana@example.test" });
    expect(limits.checkIpCodeRequestLimit).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("loja bloqueada por cobrança: a ação aceita, como a página", async () => {
    resolution = { status: "billing_blocked", tenant };
    rpc.mockResolvedValueOnce({ data: false, error: null });
    expect(await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }))).toEqual({ ...codeStep, resendIn: 60 });
  });

  it.each(["not_found", "not_configured"])("loja %s: indisponível", async (status) => {
    resolution = { status };
    expect(await requestBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test" }))).toMatchObject({ step: "email", error: expect.any(String) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("código certo: abre a sessão e leva a /loja/<loja>/meus-pedidos no endereço da VEXO", async () => {
    rpc.mockResolvedValueOnce({ data: { status: "ok" }, error: null });
    await expect(verifyBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test", code: "123456" }))).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/loja/loja/meus-pedidos");
  });

  it("código certo no domínio próprio da loja: leva a /meus-pedidos", async () => {
    ownDomain = true;
    rpc.mockResolvedValueOnce({ data: { status: "ok" }, error: null });
    await expect(verifyBuyerCodeAction("loja", { step: "email" }, form({ email: "ana@example.test", code: "123456" }))).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/meus-pedidos");
  });

  it("sair no domínio próprio: volta a /meus-pedidos", async () => {
    ownDomain = true;
    await expect(signOutBuyerAction("loja")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirect).toHaveBeenCalledWith("/meus-pedidos");
  });
});
