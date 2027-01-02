import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * K0 fase 4 — trocar a senha com a sessão aberta.
 * A identidade é sempre a da sessão; a senha atual conta como tentativa
 * (mesmo bloqueio do login); o código vai para o e-mail da sessão; depois
 * da troca as outras sessões encerram e o aviso sai.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/server", () => ({ after: (task: () => unknown) => void task() }));
vi.mock("@/features/auth/rate-limit", () => ({ AUTH_RATE_LIMIT_MESSAGE: "limited", authEmailKey: (e: string) => e, isAuthAttemptLimited: vi.fn() }));
vi.mock("@/features/auth/lockout", () => ({
  beginLockoutCheck: vi.fn(),
  finishLockoutCheck: vi.fn(),
  LOCKED_MESSAGE: "bloqueado",
  LAST_ATTEMPT_MESSAGE: "E-mail ou senha inválidos. Resta 1 tentativa antes do bloqueio temporário.",
  LOCKOUT_UNAVAILABLE_MESSAGE: "indisponivel",
}));
vi.mock("@/features/auth/lockout/notify", () => ({ notifyAccountLocked: vi.fn(async () => undefined) }));
vi.mock("@/features/auth/recovery/after-change", () => ({ unlockAfterPasswordChange: vi.fn(async () => undefined), announcePasswordChanged: vi.fn(async () => undefined) }));
vi.mock("@/features/auth/recovery/service", () => ({ issueRecoveryCode: vi.fn(), consumeRecoveryCode: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(), createSupabasePublicClient: vi.fn(), createSupabaseServiceRoleClient: vi.fn() }));

import { beginLockoutCheck, finishLockoutCheck } from "@/features/auth/lockout";
import { announcePasswordChanged, unlockAfterPasswordChange } from "@/features/auth/recovery/after-change";
import { consumeRecoveryCode, issueRecoveryCode } from "@/features/auth/recovery/service";
import { changePasswordWithCodeAction, changePasswordWithCurrentAction, requestChangeCodeAction } from "@/features/auth/password-change/actions";
import { initialChangePasswordState } from "@/features/auth/schema";
import { createSupabasePublicClient, createSupabaseServerClient } from "@/lib/supabase/server";

const USER = { id: "11111111-1111-1111-1111-111111111111", email: "dona@example.test" };

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

function session(opts: { user?: typeof USER | null; updateError?: { code?: string; message: string } | null; signInError?: boolean } = {}) {
  const auth = {
    getUser: vi.fn().mockResolvedValue({ data: { user: "user" in opts ? opts.user : USER }, error: null }),
    updateUser: vi.fn().mockResolvedValue({ error: opts.updateError ?? null }),
    signOut: vi.fn().mockResolvedValue({ error: null }),
  };
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ auth } as never);
  const signInWithPassword = vi.fn().mockResolvedValue(opts.signInError ? { error: { message: "invalid login", code: "invalid_credentials" } } : { error: null });
  vi.mocked(createSupabasePublicClient).mockReturnValue({ auth: { signInWithPassword } } as never);
  return { auth, signInWithPassword };
}

const BEGUN = { kind: "go", attempt: 1, role: "merchant", userId: USER.id, emailKey: "k", ip: null } as never;
const NEW = { password: "Nova-senha-123", confirmPassword: "Nova-senha-123" };

beforeEach(() => {
  vi.mocked(beginLockoutCheck).mockReset().mockResolvedValue(BEGUN);
  vi.mocked(finishLockoutCheck).mockReset().mockResolvedValue({ locked: null, lastAttempt: false });
  vi.mocked(unlockAfterPasswordChange).mockClear();
  vi.mocked(announcePasswordChanged).mockClear();
  vi.mocked(issueRecoveryCode).mockReset();
  vi.mocked(consumeRecoveryCode).mockReset();
});

describe("trocar senha com a senha atual", () => {
  it("senha atual certa: troca, encerra as outras sessões e avisa; a conta vem da sessão", async () => {
    const { auth, signInWithPassword } = session();
    const result = await changePasswordWithCurrentAction(initialChangePasswordState, form({ currentPassword: "velha-senha-1", ...NEW, email: "outra@example.test", user_id: "x" }));
    expect(result.status).toBe("success");
    expect(signInWithPassword).toHaveBeenCalledWith(expect.objectContaining({ email: USER.email, password: "velha-senha-1" }));
    expect(auth.updateUser).toHaveBeenCalledWith({ password: NEW.password });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(announcePasswordChanged).toHaveBeenCalledWith({ userId: USER.id, email: USER.email, via: "logged_in_password" });
    expect(finishLockoutCheck).toHaveBeenCalledWith(BEGUN, true);
  });

  it("senha atual errada: conta a falha, não troca nada; na última tentativa avisa", async () => {
    const { auth } = session({ signInError: true });
    vi.mocked(finishLockoutCheck).mockResolvedValue({ locked: null, lastAttempt: true });
    const result = await changePasswordWithCurrentAction(initialChangePasswordState, form({ currentPassword: "errada", ...NEW }));
    expect(result.status).toBe("error");
    expect(result.message).toMatch(/senha atual incorreta/i);
    expect(result.message).toMatch(/resta 1 tentativa/i);
    expect(finishLockoutCheck).toHaveBeenCalledWith(BEGUN, false);
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("3ª senha atual errada bloqueia a conta (mesma mensagem do login)", async () => {
    session({ signInError: true });
    vi.mocked(finishLockoutCheck).mockResolvedValue({ locked: { level: 1, seconds: 900 }, lastAttempt: false });
    const result = await changePasswordWithCurrentAction(initialChangePasswordState, form({ currentPassword: "errada", ...NEW }));
    expect(result).toEqual({ status: "error", message: "bloqueado" });
  });

  it("conta bloqueada: nem confere a senha", async () => {
    const { signInWithPassword, auth } = session();
    vi.mocked(beginLockoutCheck).mockResolvedValue({ kind: "blocked" });
    const result = await changePasswordWithCurrentAction(initialChangePasswordState, form({ currentPassword: "velha-senha-1", ...NEW }));
    expect(result.message).toBe("bloqueado");
    expect(signInWithPassword).not.toHaveBeenCalled();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("sem sessão, com senhas diferentes ou nova igual à atual: nada chega ao Auth", async () => {
    const { signInWithPassword } = session({ user: null });
    expect((await changePasswordWithCurrentAction(initialChangePasswordState, form({ currentPassword: "velha-senha-1", ...NEW }))).message).toMatch(/sessão expirou/i);
    session();
    const mismatch = await changePasswordWithCurrentAction(initialChangePasswordState, form({ currentPassword: "velha-senha-1", password: NEW.password, confirmPassword: "outra-senha-9" }));
    expect(mismatch.fieldErrors?.confirmPassword).toMatch(/não coincidem/);
    const same = await changePasswordWithCurrentAction(initialChangePasswordState, form({ currentPassword: "Nova-senha-123", ...NEW }));
    expect(same.fieldErrors?.password).toMatch(/diferente da atual/);
    expect(signInWithPassword).not.toHaveBeenCalled();
  });
});

describe("trocar senha com código por e-mail", () => {
  it("o código vai para o e-mail da sessão, nunca para um e-mail do formulário", async () => {
    session();
    vi.mocked(issueRecoveryCode).mockResolvedValue({ status: "sent" });
    const result = await requestChangeCodeAction(initialChangePasswordState, form({ email: "vitima@example.test" }));
    expect(issueRecoveryCode).toHaveBeenCalledWith({ email: USER.email });
    expect(result).toMatchObject({ status: "success", codeSent: true, waitSeconds: 60 });
  });

  it("dentro da espera informa quanto falta", async () => {
    session();
    vi.mocked(issueRecoveryCode).mockResolvedValue({ status: "wait", seconds: 42 });
    expect(await requestChangeCodeAction(initialChangePasswordState, form({}))).toMatchObject({ status: "error", waitSeconds: 42, message: expect.stringMatching(/42 s/) });
  });

  it("código certo: troca a senha e encerra as outras sessões", async () => {
    const { auth } = session();
    vi.mocked(consumeRecoveryCode).mockResolvedValue({ status: "ok", userId: USER.id });
    const result = await changePasswordWithCodeAction(initialChangePasswordState, form({ code: "123456", ...NEW }));
    expect(result.status).toBe("success");
    expect(consumeRecoveryCode).toHaveBeenCalledWith({ email: USER.email, token: "123456" });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "others" });
    expect(announcePasswordChanged).toHaveBeenCalledWith({ userId: USER.id, email: USER.email, via: "logged_in_code" });
  });

  it("código errado, invalidado ou de outra conta não troca nada", async () => {
    const { auth } = session();
    vi.mocked(consumeRecoveryCode).mockResolvedValueOnce({ status: "wrong" });
    expect((await changePasswordWithCodeAction(initialChangePasswordState, form({ code: "000000", ...NEW }))).message).toMatch(/incorreto ou vencido/i);
    vi.mocked(consumeRecoveryCode).mockResolvedValueOnce({ status: "burned" });
    expect((await changePasswordWithCodeAction(initialChangePasswordState, form({ code: "000000", ...NEW }))).message).toMatch(/invalidado/i);
    vi.mocked(consumeRecoveryCode).mockResolvedValueOnce({ status: "ok", userId: "22222222-2222-2222-2222-222222222222" });
    expect((await changePasswordWithCodeAction(initialChangePasswordState, form({ code: "123456", ...NEW }))).status).toBe("error");
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
});
