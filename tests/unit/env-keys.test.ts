import { describe, expect, it } from "vitest";
import { assertNoPrivilegedKeyInPublicEnv, pickConfiguredKey } from "@/lib/env-keys";

function fakeJwt(role: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role })}.signature`;
}

describe("pickConfiguredKey", () => {
  it("usa a chave moderna válida mesmo com a legada presente", () => {
    expect(pickConfiguredKey("sb_publishable_modern", "legacy-jwt")).toBe("sb_publishable_modern");
  });

  it("cai para a legada quando a moderna está ausente", () => {
    expect(pickConfiguredKey(undefined, "legacy-jwt")).toBe("legacy-jwt");
  });

  it.each(["", " ", "   ", "\n", "\t \r\n"])("ignora a moderna vazia ou só com espaços (%j)", (blank) => {
    expect(pickConfiguredKey(blank, "legacy-jwt")).toBe("legacy-jwt");
  });

  it("remove espaços e quebras de linha nas pontas da chave escolhida", () => {
    expect(pickConfiguredKey("  sb_secret_modern\n", "legacy-jwt")).toBe("sb_secret_modern");
    expect(pickConfiguredKey("", " legacy-jwt\n")).toBe("legacy-jwt");
  });

  it("devolve undefined quando nenhuma das duas está configurada", () => {
    expect(pickConfiguredKey(undefined, undefined)).toBeUndefined();
    expect(pickConfiguredKey(" ", "")).toBeUndefined();
  });
});

describe("assertNoPrivilegedKeyInPublicEnv", () => {
  it("aceita chaves públicas e segredos em nomes de servidor", () => {
    expect(() =>
      assertNoPrivilegedKeyInPublicEnv({
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_modern",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeJwt("anon"),
        SUPABASE_SECRET_KEY: "sb_secret_modern",
        SUPABASE_SERVICE_ROLE_KEY: fakeJwt("service_role"),
        NEXT_PUBLIC_SITE_URL: "https://example.test",
      }),
    ).not.toThrow();
  });

  it("falha quando uma chave secreta moderna está num nome NEXT_PUBLIC_", () => {
    expect(() =>
      assertNoPrivilegedKeyInPublicEnv({ NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: " sb_secret_modern" }),
    ).toThrow(/NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
  });

  it("falha quando o JWT legado de service_role está num nome NEXT_PUBLIC_", () => {
    expect(() =>
      assertNoPrivilegedKeyInPublicEnv({ NEXT_PUBLIC_SUPABASE_ANON_KEY: fakeJwt("service_role") }),
    ).toThrow(/NEXT_PUBLIC_SUPABASE_ANON_KEY/);
  });

  it("nunca inclui o valor da chave na mensagem de erro", () => {
    const secret = "sb_secret_do-not-print-this-value";
    try {
      assertNoPrivilegedKeyInPublicEnv({ NEXT_PUBLIC_X: secret });
      expect.unreachable();
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(secret);
      expect(String((error as Error).message)).not.toContain("do-not-print");
    }
  });

  it("ignora valores que não são JWT válidos", () => {
    expect(() =>
      assertNoPrivilegedKeyInPublicEnv({ NEXT_PUBLIC_A: "eyJ.not-base64.x", NEXT_PUBLIC_B: "placeholder-anon-key" }),
    ).not.toThrow();
  });
});
