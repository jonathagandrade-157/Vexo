import { createCipheriv, createHmac, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * JON-222 visual 4 (item B) — cadastro em duas etapas. Etapa 1 cria só a
 * conta (termos conferidos no servidor) e deixa a prova selada do aceite;
 * etapa 2 recebe os dados da loja. Sem sessão, os dados ficam no envelope
 * selado até a confirmação do e-mail; com sessão, concluem na hora. O aceite
 * é exigido de novo quando não há prova para ESTA conta.
 */
const jar = new Map<string, string>();
// Versões vigentes mutáveis: o teste troca a versão no meio do cadastro.
const legal = vi.hoisted(() => ({ LEGAL_VERSIONS: { terms: "2026-09-30", privacy: "2026-09-30" } }));
vi.mock("@/features/legal/versions", () => legal);
vi.mock("@/features/auth/rate-limit", () => ({ isAuthAttemptLimited: vi.fn(async () => false), AUTH_RATE_LIMIT_MESSAGE: "limited", authEmailKey: (email: string) => email }));
vi.mock("@/lib/env", () => ({
  getPublicEnv: () => ({ NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3100" }),
  getServerEnv: () => ({ TRIAL_HASH_SECRET: "synthetic-two-steps-secret-not-production" }),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(), createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`REDIRECT:${path}`); } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (name: string, value: string) => jar.set(name, value),
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock("@/features/auth/enrollment", () => ({ completeEnrollment: vi.fn(async () => ({ status: "complete", destination: "/trial/sucesso?tenant=t1" })) }));

import { completeSignupAction, signUpAction } from "@/features/auth/actions";
import { completeEnrollment } from "@/features/auth/enrollment";
import {
  openPendingSignup, openSignupAccount, PENDING_SIGNUP_COOKIE, sealSignupAccount, SIGNUP_ACCOUNT_COOKIE, SIGNUP_ACCOUNT_TTL,
} from "@/features/auth/pending-signup";
import { initialSignUpState } from "@/features/auth/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const SECRET = "synthetic-two-steps-secret-not-production";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const STORE = { storeName: "Loja sintética", fullName: "Conta sintética", phone: "11999999999", document: "11144477735" };

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(fields)) fd.set(key, value);
  return fd;
}

function mockSupabase({ user = null as null | { id: string; email_confirmed_at?: string }, session = null as unknown } = {}) {
  const from = vi.fn(() => { throw new Error("no database write expected here"); });
  const signUp = vi.fn().mockResolvedValue({ data: { user: { id: USER }, session }, error: null });
  vi.mocked(createSupabaseServerClient).mockResolvedValue({
    auth: { signUp, getUser: vi.fn().mockResolvedValue({ data: { user } }) },
    from, rpc: vi.fn(),
  } as never);
  return { from, signUp };
}

beforeEach(() => {
  jar.clear();
  vi.clearAllMocks();
  legal.LEGAL_VERSIONS.terms = "2026-09-30";
  legal.LEGAL_VERSIONS.privacy = "2026-09-30";
});

/** Cookie no formato de antes desta versão (mesma cifra e contexto, sem os campos novos). */
function sealLegacy(payload: unknown, context: string): string {
  const ctx = Buffer.from(context);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHmac("sha256", SECRET).update(ctx).digest(), nonce);
  cipher.setAAD(ctx);
  const body = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64url");
}

describe("prova selada da etapa 1", () => {
  it("abre só com o segredo certo, dentro do prazo, e não aceita adulteração", () => {
    const now = Date.now();
    const sealed = sealSignupAccount(USER, SECRET, now);
    expect(openSignupAccount(sealed, SECRET, now)).toEqual({ userId: USER, termsAcceptedAt: now, termsVersions: { terms: "2026-09-30", privacy: "2026-09-30" } });
    expect(openSignupAccount(sealed, "outro-segredo", now)).toBeNull();
    expect(openSignupAccount(sealed, SECRET, now + SIGNUP_ACCOUNT_TTL * 1000 + 1)).toBeNull();
    expect(openSignupAccount(`${sealed.slice(0, -2)}AA`, SECRET, now)).toBeNull();
    expect(openSignupAccount(undefined, SECRET, now)).toBeNull();
  });
});

describe("etapa 1 — conta", () => {
  it("sem aceite: recusa no servidor, não chama o Auth e devolve o e-mail digitado (nunca a senha)", async () => {
    const { signUp } = mockSupabase();
    const result = await signUpAction(initialSignUpState, form({ email: "nova@example.test", password: "Synthetic-password-A9!" }));
    expect(result.fieldErrors?.acceptTerms).toBe("É necessário aceitar os termos para continuar.");
    expect(result.values).toEqual({ email: "nova@example.test" });
    expect(JSON.stringify(result)).not.toContain("Synthetic-password");
    expect(signUp).not.toHaveBeenCalled();
  });

  it("cria só a conta, sela o aceite desta conta e abre a etapa 2", async () => {
    const { from, signUp } = mockSupabase();
    await expect(
      signUpAction(initialSignUpState, form({ email: "nova@example.test", password: "Synthetic-password-A9!", acceptTerms: "on" })),
    ).rejects.toThrow("REDIRECT:/cadastro");
    expect(signUp).toHaveBeenCalledOnce();
    expect(from).not.toHaveBeenCalled();
    expect(openSignupAccount(jar.get(SIGNUP_ACCOUNT_COOKIE), SECRET)?.userId).toBe(USER);
  });
});

describe("etapa 2 — loja", () => {
  it("sem sessão, com a prova: guarda a loja selada para a confirmação e não grava nada no banco", async () => {
    jar.set(SIGNUP_ACCOUNT_COOKIE, sealSignupAccount(USER, SECRET));
    const { from } = mockSupabase();
    await expect(completeSignupAction(initialSignUpState, form(STORE))).rejects.toThrow("REDIRECT:/confirmar-email");
    const pending = openPendingSignup(jar.get(PENDING_SIGNUP_COOKIE), USER, SECRET);
    expect(pending).toMatchObject({ userId: USER, storeName: STORE.storeName, phone: STORE.phone });
    expect(pending?.documentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(jar.get(PENDING_SIGNUP_COOKIE)).not.toContain(STORE.document);
    expect(from).not.toHaveBeenCalled();
    expect(completeEnrollment).not.toHaveBeenCalled();
  });

  it("sem sessão e sem prova: não aceita", async () => {
    mockSupabase();
    const result = await completeSignupAction(initialSignUpState, form({ ...STORE, acceptTerms: "on" }));
    expect(result.status).toBe("error");
    expect(jar.has(PENDING_SIGNUP_COOKIE)).toBe(false);
  });

  it("com sessão e a prova desta conta: conclui sem pedir o aceite de novo", async () => {
    const acceptedAt = Date.now() - 60_000;
    jar.set(SIGNUP_ACCOUNT_COOKIE, sealSignupAccount(USER, SECRET, acceptedAt));
    mockSupabase({ user: { id: USER, email_confirmed_at: "2026-12-25T00:00:00Z" } });
    await expect(completeSignupAction(initialSignUpState, form(STORE))).rejects.toThrow("REDIRECT:/trial/sucesso?tenant=t1");
    // O aceite registrado é o da etapa 1 (hora da prova), não o momento da etapa 2.
    expect(vi.mocked(completeEnrollment).mock.calls[0]?.[0]).toMatchObject({ userId: USER, storeName: STORE.storeName, termsAcceptedAt: acceptedAt, termsSource: "signup_account" });
    expect(jar.has(SIGNUP_ACCOUNT_COOKIE)).toBe(false);
  });

  it("com sessão e prova de OUTRA conta (ou nenhuma): exige o aceite e mantém o que foi digitado", async () => {
    jar.set(SIGNUP_ACCOUNT_COOKIE, sealSignupAccount(OTHER, SECRET));
    mockSupabase({ user: { id: USER, email_confirmed_at: "2026-12-25T00:00:00Z" } });
    const refused = await completeSignupAction(initialSignUpState, form(STORE));
    expect(refused.fieldErrors?.acceptTerms).toBeDefined();
    expect(refused.values).toEqual(STORE);
    const kept = await completeSignupAction(initialSignUpState, form({ ...STORE, document: "1", acceptTerms: "on" }));
    expect(kept.values).toEqual({ ...STORE, document: "1", acceptTerms: "on" });
    expect(completeEnrollment).not.toHaveBeenCalled();
    await expect(completeSignupAction(initialSignUpState, form({ ...STORE, acceptTerms: "on" }))).rejects.toThrow("REDIRECT:/trial/sucesso");
    expect(vi.mocked(completeEnrollment).mock.calls[0]?.[0]).toMatchObject({ userId: USER, termsSource: "store_details_form" });
  });

  it("documento inválido: erro no campo, nada salvo, campos devolvidos", async () => {
    jar.set(SIGNUP_ACCOUNT_COOKIE, sealSignupAccount(USER, SECRET));
    mockSupabase();
    const result = await completeSignupAction(initialSignUpState, form({ ...STORE, document: "11111111111" }));
    expect(result.fieldErrors?.document).toBe("CPF/CNPJ inválido");
    expect(result.values?.storeName).toBe(STORE.storeName);
    expect(jar.has(PENDING_SIGNUP_COOKIE)).toBe(false);
  });

  it("aceite com valor estranho é recusado", async () => {
    jar.set(SIGNUP_ACCOUNT_COOKIE, sealSignupAccount(USER, SECRET));
    mockSupabase({ user: { id: USER, email_confirmed_at: "2026-12-25T00:00:00Z" } });
    const result = await completeSignupAction(initialSignUpState, form({ ...STORE, acceptTerms: "yes" }));
    expect(result.status).toBe("error");
    expect(completeEnrollment).not.toHaveBeenCalled();
  });
});

describe("versão aceita (selada na etapa 1)", () => {
  const step1 = async () => {
    mockSupabase();
    await expect(
      signUpAction(initialSignUpState, form({ email: "nova@example.test", password: "Synthetic-password-A9!", acceptTerms: "on" })),
    ).rejects.toThrow("REDIRECT:/cadastro");
    // A página muda de versão entre a etapa 1 e a criação da loja.
    legal.LEGAL_VERSIONS.terms = "2027-01-10";
    legal.LEGAL_VERSIONS.privacy = "2027-01-11";
  };

  it("com sessão: registra a versão da etapa 1, não a vigente ao criar a loja", async () => {
    await step1();
    mockSupabase({ user: { id: USER, email_confirmed_at: "2026-12-25T00:00:00Z" } });
    await expect(completeSignupAction(initialSignUpState, form(STORE))).rejects.toThrow("REDIRECT:/trial/sucesso");
    expect(vi.mocked(completeEnrollment).mock.calls[0]?.[0]).toMatchObject({
      termsSource: "signup_account",
      termsVersions: { terms: "2026-09-30", privacy: "2026-09-30" },
    });
  });

  it("sem sessão: o envelope até a confirmação leva a versão da etapa 1", async () => {
    await step1();
    mockSupabase();
    await expect(completeSignupAction(initialSignUpState, form(STORE))).rejects.toThrow("REDIRECT:/confirmar-email");
    expect(openPendingSignup(jar.get(PENDING_SIGNUP_COOKIE), USER, SECRET)?.termsVersions).toEqual({ terms: "2026-09-30", privacy: "2026-09-30" });
  });

  it("aceite no formulário da etapa 2: a versão vigente naquele momento", async () => {
    legal.LEGAL_VERSIONS.terms = "2027-01-10";
    mockSupabase({ user: { id: USER, email_confirmed_at: "2026-12-25T00:00:00Z" } });
    await expect(completeSignupAction(initialSignUpState, form({ ...STORE, acceptTerms: "on" }))).rejects.toThrow("REDIRECT:/trial/sucesso");
    expect(vi.mocked(completeEnrollment).mock.calls[0]?.[0]).toMatchObject({
      termsSource: "store_details_form",
      termsVersions: { terms: "2027-01-10", privacy: "2026-09-30" },
    });
  });
});

describe("cookies de antes desta versão (sem os campos novos)", () => {
  const now = Date.now();
  const legacyAccount = () => sealLegacy({ userId: USER, termsAcceptedAt: now - 60_000, expiresAt: now + 3600_000 }, "vexo:signup-account:v1");
  const legacyPending = () =>
    sealLegacy(
      { userId: USER, storeName: STORE.storeName, fullName: STORE.fullName, phone: STORE.phone, documentHash: "a".repeat(64), expiresAt: now + 1800_000 },
      "vexo:pending-signup:v1",
    );

  it("não abrem (schema estrito), sem lançar erro", () => {
    expect(openSignupAccount(legacyAccount(), SECRET, now)).toBeNull();
    expect(openPendingSignup(legacyPending(), USER, SECRET, now)).toBeNull();
  });

  it("com a conta já confirmada: volta ao formulário pedindo o aceite, sem erro e sem mexer na conta", async () => {
    jar.set(SIGNUP_ACCOUNT_COOKIE, legacyAccount());
    jar.set(PENDING_SIGNUP_COOKIE, legacyPending());
    mockSupabase({ user: { id: USER, email_confirmed_at: "2026-12-25T00:00:00Z" } });
    const asked = await completeSignupAction(initialSignUpState, form(STORE));
    expect(asked.status).toBe("error");
    expect(asked.fieldErrors).toEqual({ acceptTerms: "É necessário aceitar os termos para continuar." });
    expect(asked.values).toEqual(STORE);
    await expect(completeSignupAction(initialSignUpState, form({ ...STORE, acceptTerms: "on" }))).rejects.toThrow("REDIRECT:/trial/sucesso");
    expect(vi.mocked(completeEnrollment).mock.calls[0]?.[0]).toMatchObject({ userId: USER, termsSource: "store_details_form" });
  });
});
