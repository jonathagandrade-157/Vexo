import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * K0 fase 3 — recuperação de senha por código de 6 dígitos.
 * Cobre o serviço (pedido, espera, 3 erros invalidam, código certo) e a
 * Server Action (resposta igual para conta que existe e que não existe;
 * nova senha desbloqueia a conta, encerra todas as sessões e avisa).
 */
vi.mock("server-only", () => ({}));
vi.mock("@/features/auth/rate-limit", () => ({ isAuthAttemptLimited: vi.fn(async () => false), AUTH_RATE_LIMIT_MESSAGE: "limited", authEmailKey: (email: string) => `h(${email})` }));
vi.mock("@/lib/env", () => ({ getPublicEnv: vi.fn(() => ({ NEXT_PUBLIC_SITE_URL: "https://loja.example.test" })), getServerEnv: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
  createSupabasePublicClient: vi.fn(),
  createSupabaseServiceRoleClient: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: vi.fn(), get: vi.fn(), delete: vi.fn() }), headers: async () => new Headers() }));
vi.mock("next/server", () => ({ after: (task: () => unknown) => void task() }));
vi.mock("@/features/auth/lockout", () => ({ unlockAccountByEmail: vi.fn(async () => undefined), beginLockoutCheck: vi.fn(), finishLockoutCheck: vi.fn() }));
vi.mock("@/features/auth/lockout/notify", () => ({ notifyAccountLocked: vi.fn() }));
vi.mock("@/features/auth/post-login-destination", () => ({ resolvePostLoginDestination: vi.fn() }));
vi.mock("@/lib/email/send-auth-notice", () => ({ sendAuthNotice: vi.fn(async () => true) }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));

// Contador em memória no lugar das RPCs de rate limit (semântica: conta antes, zera ao emitir).
const counters = new Map<string, number>();
const cooldowns = new Map<string, number>();
vi.mock("@/lib/security/rate-limit", () => ({
  countRateLimit: vi.fn(async (key: string) => {
    const next = (counters.get(key) ?? 0) + 1;
    counters.set(key, next);
    return { allowed: true, retryAfterSeconds: 0, count: next };
  }),
  cooldownRemaining: vi.fn(async (key: string, seconds: number) => Math.max(0, (cooldowns.get(key) ?? 0) + seconds - 0)),
  startCooldown: vi.fn(async (key: string) => {
    counters.delete(key);
    cooldowns.set(key, 0);
  }),
}));

import { resetPasswordRequestAction, resetPasswordWithCodeAction } from "@/features/auth/actions";
import { unlockAccountByEmail } from "@/features/auth/lockout";
import { initialResetPasswordRequestState, initialResetWithCodeState } from "@/features/auth/schema";
import { sendAuthNotice } from "@/lib/email/send-auth-notice";
import { createSupabaseServerClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { cooldownRemaining } from "@/lib/security/rate-limit";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

const USER = { id: "11111111-1111-1111-1111-111111111111", email: "dona@example.test" };

function mockClient(opts: { verifyError?: boolean; updateError?: { code?: string; message: string } | null } = {}) {
  const auth = {
    resetPasswordForEmail: vi.fn().mockResolvedValue({ error: null }),
    verifyOtp: vi.fn().mockResolvedValue(opts.verifyError ? { data: { user: null }, error: { message: "expired" } } : { data: { user: USER }, error: null }),
    updateUser: vi.fn().mockResolvedValue({ error: opts.updateError ?? null }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
  };
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ auth, rpc: vi.fn().mockResolvedValue({ data: null, error: null }) } as never);
  return auth;
}

const GOOD = { email: USER.email, code: "123456", password: "Nova-senha-123", confirmPassword: "Nova-senha-123" };

beforeEach(() => {
  counters.clear();
  cooldowns.clear();
  vi.mocked(cooldownRemaining).mockImplementation(async (key: string, seconds: number) => (cooldowns.has(key) ? seconds : 0));
  vi.mocked(unlockAccountByEmail).mockClear();
  vi.mocked(sendAuthNotice).mockClear();
});

describe("pedido do código", () => {
  it("responde igual para conta que existe e para e-mail sem conta, e devolve a espera de 60 s", async () => {
    const a = mockClient();
    const exists = await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: "dona@example.test" }));
    expect(a.resetPasswordForEmail).toHaveBeenCalledOnce();

    // Sem conta, o Auth também responde sucesso: o resultado não pode diferir no formato.
    mockClient();
    const none = await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: "ninguem@example.test" }));
    expect({ ...none, email: undefined }).toEqual({ ...exists, email: undefined });
    expect(exists).toMatchObject({ status: "success", waitSeconds: 60 });
  });

  it("segundo pedido antes de 60 s não chama o Auth e informa a espera (vale para qualquer e-mail)", async () => {
    const auth = mockClient();
    await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: USER.email }));
    const again = await resetPasswordRequestAction(initialResetPasswordRequestState, form({ email: USER.email }));
    expect(auth.resetPasswordForEmail).toHaveBeenCalledOnce();
    expect(again).toMatchObject({ status: "error", waitSeconds: 60, message: expect.stringMatching(/aguarde 60 s/i) });
  });
});

describe("troca por código", () => {
  it("código certo: troca a senha, desbloqueia, encerra todas as sessões e avisa", async () => {
    const auth = mockClient();
    const result = await resetPasswordWithCodeAction(initialResetWithCodeState, form(GOOD));
    expect(result.status).toBe("success");
    expect(auth.verifyOtp).toHaveBeenCalledWith({ email: USER.email, token: "123456", type: "recovery" });
    expect(auth.updateUser).toHaveBeenCalledWith({ password: GOOD.password });
    expect(unlockAccountByEmail).toHaveBeenCalledWith(USER.email);
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(sendAuthNotice).toHaveBeenCalledOnce();
  });

  it("código errado repete a mesma mensagem; o 3º invalida (generateLink) e o 4º nem chega ao Auth", async () => {
    const auth = mockClient({ verifyError: true });
    const generateLink = vi.fn().mockResolvedValue({ data: {}, error: null });
    vi.mocked(createSupabaseServiceRoleClient).mockReturnValue({ auth: { admin: { generateLink } } } as never);

    const first = await resetPasswordWithCodeAction(initialResetWithCodeState, form(GOOD));
    const second = await resetPasswordWithCodeAction(initialResetWithCodeState, form(GOOD));
    expect(first).toMatchObject({ status: "error", message: expect.stringMatching(/incorreto ou vencido/i) });
    expect(second.message).toBe(first.message);
    expect(generateLink).not.toHaveBeenCalled();

    const third = await resetPasswordWithCodeAction(initialResetWithCodeState, form(GOOD));
    expect(third).toMatchObject({ status: "error", burned: true });
    expect(generateLink).toHaveBeenCalledWith({ type: "recovery", email: USER.email });

    const calls = auth.verifyOtp.mock.calls.length;
    const fourth = await resetPasswordWithCodeAction(initialResetWithCodeState, form(GOOD));
    expect(fourth).toMatchObject({ status: "error", burned: true });
    expect(auth.verifyOtp.mock.calls.length).toBe(calls);
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(unlockAccountByEmail).not.toHaveBeenCalled();
  });

  it("código de menos de 6 dígitos ou senhas diferentes nem chegam ao Auth", async () => {
    const auth = mockClient();
    const shortCode = await resetPasswordWithCodeAction(initialResetWithCodeState, form({ ...GOOD, code: "12345" }));
    const mismatch = await resetPasswordWithCodeAction(initialResetWithCodeState, form({ ...GOOD, confirmPassword: "outra-senha-1" }));
    expect(shortCode.fieldErrors?.code).toMatch(/6 dígitos/);
    expect(mismatch.fieldErrors?.confirmPassword).toMatch(/não coincidem/);
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });

  it("aceita o código com espaços (colado do e-mail) e exige senha nova diferente da atual", async () => {
    const auth = mockClient({ updateError: { code: "same_password", message: "same" } });
    const result = await resetPasswordWithCodeAction(initialResetWithCodeState, form({ ...GOOD, code: "123 456" }));
    expect(auth.verifyOtp).toHaveBeenCalledWith(expect.objectContaining({ token: "123456" }));
    expect(result).toMatchObject({ status: "error", burned: true, message: expect.stringMatching(/diferente da atual/i) });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(unlockAccountByEmail).not.toHaveBeenCalled();
  });
});
