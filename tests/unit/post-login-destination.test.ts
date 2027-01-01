import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Etapa 19 — testa só a lógica de decisão de `resolvePostLoginDestination`
 * (a peça nova desta etapa), mockando as duas fontes já existentes e já
 * testadas em outro lugar (`getCurrentPlatformAdminIdentity` via RLS/platform_admins
 * em commercial-foundation.test.ts/master-tenants.test.ts;
 * `getCurrentMembership`/`resolveActiveTenantForUser` via
 * rls-isolation.test.ts/painel.test.ts). Este arquivo nunca reimplementa
 * ou reverifica essas fontes — só garante que o dispatcher combina os
 * resultados delas na ordem e nas condições certas.
 */

const getCurrentPlatformAdminIdentity = vi.fn();
const getCurrentMembership = vi.fn();
const subscriptionResult = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: subscriptionResult }) }) }),
  }),
}));

const getMfaSession = vi.fn();
vi.mock("@/features/mfa/state", () => ({ getMfaSession: (...args: unknown[]) => getMfaSession(...args) }));
vi.mock("@/features/master/current-admin", () => ({
  getCurrentPlatformAdminIdentity: (...args: unknown[]) => getCurrentPlatformAdminIdentity(...args),
}));

vi.mock("@/features/painel/current-tenant", () => ({
  getCurrentMembership: (...args: unknown[]) => getCurrentMembership(...args),
}));

describe("resolvePostLoginDestination", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    subscriptionResult.mockResolvedValue({ data: { id: "trial-subscription" }, error: null });
  });

  it("com 2FA ativo e código ainda não digitado, vai para a verificação (nunca /cadastro nem /master)", async () => {
    getMfaSession.mockResolvedValue({ hasVerifiedFactor: true, currentLevel: "aal1" });
    getCurrentPlatformAdminIdentity.mockResolvedValue({ userId: "u1", role: "MASTER" });
    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/2fa/verificar");
    expect(getCurrentMembership).not.toHaveBeenCalled();
  });

  it("com 2FA ativo e já em aal2, segue o destino normal", async () => {
    getMfaSession.mockResolvedValue({ hasVerifiedFactor: true, currentLevel: "aal2" });
    getCurrentPlatformAdminIdentity.mockResolvedValue({ userId: "u1", role: "MASTER" });
    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/master");
  });

  it("MASTER goes to /master, without even checking membership", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue({ userId: "u1", role: "MASTER" });

    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/master");
    expect(getCurrentMembership).not.toHaveBeenCalled();
  });

  it("SUPPORT_AGENT goes to /master, even without any tenant", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue({ userId: "u2", role: "SUPPORT_AGENT" });
    getCurrentMembership.mockResolvedValue(null);

    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/master");
  });

  it("authenticated user with no tenant goes to /cadastro", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue(null);
    getCurrentMembership.mockResolvedValue(null);

    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/cadastro");
  });

  it("OWNER with pending onboarding goes to /onboarding", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue(null);
    getCurrentMembership.mockResolvedValue({
      roleKey: "OWNER",
      tenant: { onboarding_completed_at: null },
    });

    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/onboarding");
  });

  it("OWNER with completed onboarding goes to /painel", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue(null);
    getCurrentMembership.mockResolvedValue({
      roleKey: "OWNER",
      tenant: { onboarding_completed_at: "2026-01-01T00:00:00Z" },
    });

    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/painel");
  });

  it("resumes enrollment from database state when the pending cookie is gone and no subscription exists", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue(null);
    getCurrentMembership.mockResolvedValue({ roleKey: "OWNER", tenant: { id: "incomplete-store", onboarding_completed_at: null } });
    subscriptionResult.mockResolvedValue({ data: null, error: null });
    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/cadastro");
  });

  it("does not skip enrollment when subscription lookup fails", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue(null);
    getCurrentMembership.mockResolvedValue({ roleKey: "OWNER", tenant: { id: "incomplete-store", onboarding_completed_at: null } });
    subscriptionResult.mockResolvedValue({ data: null, error: { code: "temporary" } });
    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/cadastro");
  });

  it("a non-OWNER member (e.g. ADMIN) with pending onboarding still goes to /painel — mirrors app/painel/layout.tsx, which never sends a non-OWNER to /onboarding", async () => {
    getCurrentPlatformAdminIdentity.mockResolvedValue(null);
    getCurrentMembership.mockResolvedValue({
      roleKey: "ADMIN",
      tenant: { onboarding_completed_at: null },
    });

    const { resolvePostLoginDestination } = await import("@/features/auth/post-login-destination");
    await expect(resolvePostLoginDestination()).resolves.toBe("/painel");
  });
});
