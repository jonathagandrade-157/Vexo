import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * CAPTCHA Turnstile nos formulários públicos de Auth. O Supabase Auth é
 * quem verifica o token; o VEXO só (1) barra sem rede o envio sem token
 * quando a site key está configurada e (2) repassa o token em
 * `options.captchaToken`. Sem site key, o comportamento é o de antes.
 */
vi.mock("@/features/auth/rate-limit", () => ({ isAuthAttemptLimited: vi.fn(async () => false), AUTH_RATE_LIMIT_MESSAGE: "limited", authEmailKey: (email: string) => email }));
vi.mock("@/lib/env", () => ({
  getPublicEnv: () => ({ NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3100" }),
  getServerEnv: () => ({ TRIAL_HASH_SECRET: "synthetic-captcha-secret-not-production" }),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(), createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`REDIRECT:${path}`); } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }), headers: async () => new Headers() }));
vi.mock("next/server", () => ({ after: (task: () => unknown) => void task() }));
vi.mock("@/features/auth/lockout", async () => ({
  ...(await import("@/features/auth/lockout/policy")),
  beginLockoutCheck: vi.fn(async () => ({ kind: "go", attempt: 1, role: "merchant", userId: null, emailKey: "k", ip: null })),
  finishLockoutCheck: vi.fn(async () => ({ locked: null, lastAttempt: false })),
}));
vi.mock("@/features/auth/lockout/notify", () => ({ notifyAccountLocked: vi.fn(async () => undefined) }));
vi.mock("@/features/auth/recovery/guard", () => ({
  resendWaitRemaining: vi.fn(async () => 0),
  markCodeIssued: vi.fn(async () => undefined),
  countCodeAttempt: vi.fn(async () => ({ count: 1, burned: false })),
  clearCodeAttempts: vi.fn(async () => undefined),
}));
vi.mock("@/features/auth/recovery/after-change", () => ({ unlockAfterPasswordChange: vi.fn(async () => undefined), announcePasswordChanged: vi.fn(async () => undefined) }));
vi.mock("@/features/auth/post-login-destination", () => ({ resolvePostLoginDestination: vi.fn(async () => "/painel") }));

import { TurnstileWidget } from "@/components/auth/turnstile-widget";
import {
  resendConfirmationAction,
  resetPasswordRequestAction,
  signInAction,
  signUpAction,
} from "@/features/auth/actions";
import { isAuthAttemptLimited } from "@/features/auth/rate-limit";
import { initialResetPasswordRequestState, initialSignInState, initialSignUpState } from "@/features/auth/schema";
import {
  CAPTCHA_REQUIRED_MESSAGE,
  TURNSTILE_RESPONSE_FIELD,
  isCaptchaFailure,
  readCaptchaToken,
} from "@/lib/security/turnstile";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { buildCspReportOnly } from "@/lib/security/csp";

const SITE_KEY = "1x00000000000000000000AA"; // chave pública de teste da Cloudflare
const TOKEN = "XXXX.DUMMY.TOKEN.XXXX";
const CAPTCHA_FAILED = { code: "captcha_failed", message: "captcha protection: request disallowed" };

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}

const SIGN_UP_FIELDS = {
  storeName: "Loja sintética",
  fullName: "Conta sintética",
  email: "captcha@example.test",
  phone: "11999999999",
  document: "11144477735",
  password: "Synthetic-password-A9!",
  acceptTerms: "on",
};

function mockAuth(errors: { signIn?: unknown; signUp?: unknown; reset?: unknown; resend?: unknown } = {}) {
  const auth = {
    signInWithPassword: vi.fn().mockResolvedValue({ data: {}, error: errors.signIn ?? null }),
    signUp: vi.fn().mockResolvedValue(
      errors.signUp
        ? { data: { user: null, session: null }, error: errors.signUp }
        : { data: { user: { id: "11111111-1111-4111-8111-111111111111" }, session: null }, error: null },
    ),
    resetPasswordForEmail: vi.fn().mockResolvedValue({ data: {}, error: errors.reset ?? null }),
    resend: vi.fn().mockResolvedValue({ data: {}, error: errors.resend ?? null }),
    getUser: vi.fn().mockResolvedValue({ data: { user: null }, error: null }),
  };
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ auth, from: vi.fn(), rpc: vi.fn() } as never);
  return auth;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());

describe("readCaptchaToken", () => {
  it("sem site key não exige nem repassa token", () => {
    expect(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: TOKEN }), undefined)).toEqual({ ok: true });
  });

  it("com site key recusa token ausente, vazio ou longo demais", () => {
    expect(readCaptchaToken(form({}), SITE_KEY)).toEqual({ ok: false });
    expect(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: "   " }), SITE_KEY)).toEqual({ ok: false });
    expect(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: "x".repeat(2049) }), SITE_KEY)).toEqual({ ok: false });
  });

  it("com site key devolve o token aparado", () => {
    expect(readCaptchaToken(form({ [TURNSTILE_RESPONSE_FIELD]: ` ${TOKEN} ` }), SITE_KEY)).toEqual({ ok: true, captchaToken: TOKEN });
  });

  it("lê a site key do ambiente e ignora valor em branco", () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "  ");
    expect(readCaptchaToken(form({}))).toEqual({ ok: true });
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", SITE_KEY);
    expect(readCaptchaToken(form({}))).toEqual({ ok: false });
  });

  it("reconhece só o código captcha_failed do Supabase", () => {
    expect(isCaptchaFailure(CAPTCHA_FAILED)).toBe(true);
    expect(isCaptchaFailure({ code: "invalid_credentials" })).toBe(false);
    expect(isCaptchaFailure(null)).toBe(false);
  });
});

describe("Server Actions sem site key (comportamento atual preservado)", () => {
  it("login chama signInWithPassword só com e-mail e senha", async () => {
    const auth = mockAuth();
    await expect(signInAction(initialSignInState, form({ email: "a@example.test", password: "x" }))).rejects.toThrow("REDIRECT:/painel");
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "a@example.test", password: "x" });
  });

  it("recuperação de senha não envia captchaToken", async () => {
    const auth = mockAuth();
    await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: "a@example.test" }));
    expect(auth.resetPasswordForEmail.mock.calls[0]?.[1]).not.toHaveProperty("captchaToken");
  });
});

describe("Server Actions com site key", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", SITE_KEY));

  it("sem token, recusa antes do limitador e sem criar cliente Supabase", async () => {
    const results = [
      await signInAction(initialSignInState, form({ email: "a@example.test", password: "x" })),
      await signUpAction(initialSignUpState, form(SIGN_UP_FIELDS)),
      await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: "a@example.test" })),
      await resendConfirmationAction(initialResetPasswordRequestState, form({ email: "a@example.test" })),
    ];
    for (const result of results) expect(result).toMatchObject({ status: "error", message: CAPTCHA_REQUIRED_MESSAGE });
    expect(isAuthAttemptLimited).not.toHaveBeenCalled();
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("campos inválidos continuam mostrando os erros dos campos", async () => {
    const result = await signInAction(initialSignInState, form({ email: "inválido", password: "" }));
    expect(result.status).toBe("error");
    expect(result.fieldErrors?.email).toBeDefined();
  });

  it("login repassa o token em options.captchaToken", async () => {
    const auth = mockAuth();
    await expect(
      signInAction(initialSignInState, form({ email: "a@example.test", password: "x", [TURNSTILE_RESPONSE_FIELD]: TOKEN })),
    ).rejects.toThrow("REDIRECT:/painel");
    expect(auth.signInWithPassword).toHaveBeenCalledWith({ email: "a@example.test", password: "x", options: { captchaToken: TOKEN } });
  });

  it("login recusado pelo CAPTCHA não vira 'senha inválida'", async () => {
    mockAuth({ signIn: CAPTCHA_FAILED });
    const result = await signInAction(initialSignInState, form({ email: "a@example.test", password: "x", [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(result).toEqual({ status: "error", message: CAPTCHA_REQUIRED_MESSAGE, challenge: true });
  });

  it("credenciais erradas continuam com a mensagem genérica", async () => {
    mockAuth({ signIn: { code: "invalid_credentials", message: "Invalid login credentials" } });
    const result = await signInAction(initialSignInState, form({ email: "a@example.test", password: "x", [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(result).toEqual({ status: "error", message: "E-mail ou senha inválidos.", challenge: true });
  });

  it("cadastro repassa o token e trata a recusa do CAPTCHA", async () => {
    const auth = mockAuth();
    await expect(signUpAction(initialSignUpState, form({ ...SIGN_UP_FIELDS, [TURNSTILE_RESPONSE_FIELD]: TOKEN }))).rejects.toThrow(
      "REDIRECT:/cadastro",
    );
    expect(auth.signUp.mock.calls[0]?.[0].options).toMatchObject({ captchaToken: TOKEN });

    mockAuth({ signUp: CAPTCHA_FAILED });
    const refused = await signUpAction(initialSignUpState, form({ ...SIGN_UP_FIELDS, [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(refused).toEqual({ status: "error", message: CAPTCHA_REQUIRED_MESSAGE, values: { email: SIGN_UP_FIELDS.email, acceptTerms: "on" } });
  });

  it("recuperação de senha repassa o token e só avisa quando o CAPTCHA recusa", async () => {
    const auth = mockAuth();
    const ok = await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: "a@example.test", [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(auth.resetPasswordForEmail.mock.calls[0]?.[1]).toMatchObject({ captchaToken: TOKEN });
    expect(ok.status).toBe("success");

    mockAuth({ reset: CAPTCHA_FAILED });
    const refused = await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: "a@example.test", [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(refused).toEqual({ status: "error", message: CAPTCHA_REQUIRED_MESSAGE, email: "a@example.test" });

    // Outros erros seguem sem revelar se o e-mail existe.
    mockAuth({ reset: { code: "user_not_found", message: "not found" } });
    const hidden = await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: "a@example.test", [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(hidden).toEqual(ok);
  });

  it("reenvio de confirmação repassa o token e trata a recusa do CAPTCHA", async () => {
    const auth = mockAuth();
    const ok = await resendConfirmationAction(initialResetPasswordRequestState, form({ email: "a@example.test", [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(auth.resend.mock.calls[0]?.[0].options).toMatchObject({ captchaToken: TOKEN });
    expect(ok.status).toBe("success");

    mockAuth({ resend: CAPTCHA_FAILED });
    const refused = await resendConfirmationAction(initialResetPasswordRequestState, form({ email: "a@example.test", [TURNSTILE_RESPONSE_FIELD]: TOKEN }));
    expect(refused).toEqual({ status: "error", message: CAPTCHA_REQUIRED_MESSAGE });
  });
});

describe("TurnstileWidget", () => {
  it("não renderiza nada sem site key", () => {
    expect(renderToString(createElement(TurnstileWidget, { action: "sign_in" }))).toBe("");
  });

  it("renderiza o contêiner do widget com site key", () => {
    vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", SITE_KEY);
    expect(renderToString(createElement(TurnstileWidget, { action: "sign_in" }))).toContain('data-testid="turnstile-widget"');
  });
});

describe("CSP report-only", () => {
  it("libera o script e o iframe do Turnstile, sem abrir connect-src", () => {
    const template = buildCspReportOnly({ NODE_ENV: "production", NEXT_PUBLIC_SENTRY_DSN: "https://k@o1.ingest.us.sentry.io/2" });
    const directive = (name: string) => template.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";
    expect(directive("script-src")).toContain("https://challenges.cloudflare.com");
    expect(directive("frame-src")).toContain("https://challenges.cloudflare.com");
    expect(directive("connect-src")).not.toContain("cloudflare");
  });
});
