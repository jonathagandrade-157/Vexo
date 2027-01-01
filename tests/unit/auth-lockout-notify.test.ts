import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
const sendAuthNotice = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("@/lib/email/send-auth-notice", () => ({ sendAuthNotice: (...args: unknown[]) => sendAuthNotice(...args) }));
vi.mock("@/lib/email/templates/auth-notices", () => ({ accountLockedEmail: () => "owner-notice", masterLockedEmail: () => "masters-notice" }));

const tables: string[] = [];
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServiceRoleClient: () => ({
    from: (table: string) => {
      tables.push(table);
      return {
        select: () => ({
          neq: async () => ({ data: [{ user_id: "other-master" }] }),
          in: async () => ({ data: [{ email: "master@example.test" }] }),
          eq: () => ({ maybeSingle: async () => ({ data: { email: "owner@example.test" } }) }),
        }),
      };
    },
  }),
}));

import { notifyAccountLocked } from "@/features/auth/lockout/notify";

describe("notifyAccountLocked: para quem vai o aviso", () => {
  beforeEach(() => {
    sendAuthNotice.mockClear();
    tables.length = 0;
  });

  it("papel lojista (inclusive regra estrita por falha de consulta): avisa só o dono, nunca os masters", async () => {
    await notifyAccountLocked({ userId: "u-1", role: "merchant", level: 1, seconds: 900 });
    expect(sendAuthNotice).toHaveBeenCalledTimes(1);
    expect(sendAuthNotice).toHaveBeenCalledWith("owner@example.test", "owner-notice");
    expect(tables).not.toContain("platform_admins");
  });

  it("papel master: avisa os outros masters", async () => {
    await notifyAccountLocked({ userId: "u-1", role: "master", level: 1, seconds: 1800 });
    expect(sendAuthNotice).toHaveBeenCalledWith("master@example.test", "masters-notice");
    expect(tables).toContain("platform_admins");
  });

  it("sem id de conta: nenhum aviso", async () => {
    await notifyAccountLocked({ userId: null, role: "master", level: 1, seconds: 1800 });
    expect(sendAuthNotice).not.toHaveBeenCalled();
  });
});
