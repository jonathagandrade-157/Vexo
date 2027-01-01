import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(), createSupabaseServiceRoleClient: vi.fn() }));

import { assuranceLevelOf, secondFactorPending } from "@/features/mfa/state";

const token = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
const supabaseWith = (accessToken: string | undefined) =>
  ({ auth: { getSession: async () => ({ data: { session: accessToken ? { access_token: accessToken } : null } }) } }) as never;
const totp = (status: "verified" | "unverified") => ({ id: "f1", factor_type: "totp", status });

describe("nível de garantia da sessão (aal)", () => {
  it("lê aal1 e aal2 do token; o resto é desconhecido", () => {
    expect(assuranceLevelOf(token({ aal: "aal1" }))).toBe("aal1");
    expect(assuranceLevelOf(token({ aal: "aal2" }))).toBe("aal2");
    expect(assuranceLevelOf(token({ aal: "aal3" }))).toBeNull();
    expect(assuranceLevelOf("lixo")).toBeNull();
    expect(assuranceLevelOf(undefined)).toBeNull();
  });
});

describe("secondFactorPending — a sessão só vale depois do código quando há 2FA", () => {
  it("sem fator (ou só fator não verificado) nunca fica pendente e nem consulta a sessão", async () => {
    const getSession = vi.fn();
    const client = { auth: { getSession } } as never;
    expect(await secondFactorPending(client, { factors: [] } as never)).toBe(false);
    expect(await secondFactorPending(client, { factors: undefined } as never)).toBe(false);
    expect(await secondFactorPending(client, { factors: [totp("unverified")] } as never)).toBe(false);
    expect(getSession).not.toHaveBeenCalled();
  });
  it("com fator verificado: aal1 (ou sem token) fica pendente; aal2 passa", async () => {
    const user = { factors: [totp("verified")] } as never;
    expect(await secondFactorPending(supabaseWith(token({ aal: "aal1" })), user)).toBe(true);
    expect(await secondFactorPending(supabaseWith(undefined), user)).toBe(true);
    expect(await secondFactorPending(supabaseWith(token({ aal: "aal2" })), user)).toBe(false);
  });
});
