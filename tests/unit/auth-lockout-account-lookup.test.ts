import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const captureMessage = vi.fn();
vi.mock("@sentry/nextjs", () => ({ captureMessage: (...args: unknown[]) => captureMessage(...args) }));

type Result = { data: unknown; error: { message: string } | null } | "throw";
let profile: Result;
let admin: Result;
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServiceRoleClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            const r = table === "profiles" ? profile : admin;
            if (r === "throw") throw new Error("rede caiu");
            return r;
          },
        }),
      }),
    }),
  }),
}));

import { lookupAccount } from "@/features/auth/lockout/account-lookup";

describe("lookupAccount: falha fecha para a regra estrita", () => {
  beforeEach(() => {
    captureMessage.mockClear();
    profile = { data: { id: "u-1" }, error: null };
    admin = { data: null, error: null };
  });

  it("lojista comum segue como lojista", async () => {
    await expect(lookupAccount("a@example.test")).resolves.toEqual({ role: "merchant", userId: "u-1" });
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it("administrador é master", async () => {
    admin = { data: { role: "MASTER" }, error: null };
    await expect(lookupAccount("a@example.test")).resolves.toEqual({ role: "master", userId: "u-1" });
  });

  it("e-mail sem conta segue como lojista (sem aplicar a regra estrita)", async () => {
    profile = { data: null, error: null };
    await expect(lookupAccount("x@example.test")).resolves.toEqual({ role: "merchant", userId: null });
  });

  it("exceção na consulta: regra estrita e log sem e-mail", async () => {
    profile = "throw";
    await expect(lookupAccount("a@example.test")).resolves.toEqual({ role: "master", userId: null, strictFallback: true });
    expect(captureMessage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(captureMessage.mock.calls)).not.toContain("a@example.test");
  });

  it("erro devolvido pela consulta de perfil: regra estrita", async () => {
    profile = { data: null, error: { message: "timeout" } };
    await expect(lookupAccount("a@example.test")).resolves.toMatchObject({ role: "master" });
    expect(captureMessage).toHaveBeenCalledTimes(1);
  });

  it("erro devolvido pela consulta de administradores: regra estrita, mantém o id", async () => {
    admin = { data: null, error: { message: "permission denied" } };
    await expect(lookupAccount("a@example.test")).resolves.toEqual({ role: "master", userId: "u-1", strictFallback: true });
    expect(captureMessage).toHaveBeenCalledTimes(1);
  });
});
