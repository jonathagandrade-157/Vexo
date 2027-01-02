import { beforeEach, describe, expect, it, vi } from "vitest";

/** K0 — ações do master sobre acesso: só MASTER age; o suporte é recusado sem tocar em nada. */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("@/features/master/current-admin", () => ({ getCurrentPlatformAdmin: vi.fn() }));
vi.mock("@/features/auth/lockout", () => ({ unlockAccountByEmail: vi.fn(async () => true) }));
vi.mock("@/features/auth/recovery/service", () => ({ issueRecoveryCode: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { unlockAccountByEmail } from "@/features/auth/lockout";
import { issueRecoveryCode } from "@/features/auth/recovery/service";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { sendOwnerResetCodeAction, unlockPlatformAdminAction, unlockTenantOwnerAction } from "@/features/master/lockout-actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

function db() {
  const tables: Record<string, unknown> = {
    tenant_members: { data: [{ user_id: "owner-1", role: { key: "OWNER" } }] },
    profiles: { data: { email: "dona@example.test" } },
    platform_admins: { data: { user_id: "admin-2" } },
  };
  const from = vi.fn((table: string) => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.maybeSingle = async () => tables[table];
    chain.then = (resolve: (value: unknown) => unknown) => resolve(tables[table]);
    return chain;
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue({ from } as never);
  return from;
}

beforeEach(() => {
  vi.mocked(unlockAccountByEmail).mockClear();
  vi.mocked(issueRecoveryCode).mockReset();
});

describe("ações do master sobre acesso", () => {
  it("MASTER desbloqueia o dono da loja e o administrador; o e-mail vem do servidor", async () => {
    db();
    vi.mocked(getCurrentPlatformAdmin).mockResolvedValue({ userId: "m1", role: "MASTER" });
    expect(await unlockTenantOwnerAction("t1")).toEqual({ status: "success" });
    expect(unlockAccountByEmail).toHaveBeenCalledWith("dona@example.test");
    expect(await unlockPlatformAdminAction("admin-2")).toEqual({ status: "success" });
  });

  it("SUPPORT_AGENT e quem não é administrador são recusados sem desbloquear nem enviar código", async () => {
    db();
    for (const admin of [{ userId: "s1", role: "SUPPORT_AGENT" as const }, null]) {
      vi.mocked(getCurrentPlatformAdmin).mockResolvedValue(admin);
      expect((await unlockTenantOwnerAction("t1")).status).toBe("error");
      expect((await unlockPlatformAdminAction("admin-2")).status).toBe("error");
      expect((await sendOwnerResetCodeAction("t1")).status).toBe("error");
    }
    expect(unlockAccountByEmail).not.toHaveBeenCalled();
    expect(issueRecoveryCode).not.toHaveBeenCalled();
  });

  it("MASTER envia o código ao dono (sem cookies) e respeita a espera", async () => {
    db();
    vi.mocked(getCurrentPlatformAdmin).mockResolvedValue({ userId: "m1", role: "MASTER" });
    vi.mocked(issueRecoveryCode).mockResolvedValueOnce({ status: "sent" });
    expect(await sendOwnerResetCodeAction("t1")).toEqual({ status: "success" });
    expect(issueRecoveryCode).toHaveBeenCalledWith({ email: "dona@example.test", stateless: true });
    vi.mocked(issueRecoveryCode).mockResolvedValueOnce({ status: "wait", seconds: 30 });
    expect(await sendOwnerResetCodeAction("t1")).toMatchObject({ status: "error", message: expect.stringMatching(/30 s/) });
  });
});
