import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * JON-266 I-2 — o catálogo fechado do rascunho `docs/drafts/platform-vault.sql` só pode listar segredos que o código realmente
 * lê (senão a tela ofereceria gravar uma chave que ninguém usa), e o rascunho continua fora das migrations.
 */
const SQL = readFileSync("docs/drafts/platform-vault.sql", "utf8");

function catalogKeys(): string[] {
  const block = SQL.match(/insert into public\.platform_secret_keys[^;]*;/s)?.[0] ?? "";
  return [...block.matchAll(/^\s*\('([A-Z][A-Z0-9_]{2,63})'/gm)].map((m) => m[1]!);
}

function sourceText(): string {
  const parts: string[] = [];
  for (const dir of ["app", "features", "lib"]) {
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
      if (/\.(ts|tsx)$/.test(file)) parts.push(readFileSync(`${dir}/${file}`, "utf8"));
    }
  }
  return parts.join("\n");
}

describe("rascunho do cofre da plataforma (I-2)", () => {
  const keys = catalogKeys();

  it("o catálogo tem as 6 chaves documentadas, sem repetição e no formato aceito pelo CHECK", () => {
    expect(keys).toEqual(["VERCEL_API_TOKEN", "MERCADO_LIVRE_CLIENT_SECRET", "SHOPEE_PARTNER_KEY", "ASAAS_API_KEY", "ASAAS_WEBHOOK_TOKEN", "RESEND_API_KEY"]);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[A-Z][A-Z0-9_]{2,63}$/);
  });

  it("cada chave do catálogo é lida em algum lugar do código (app, features ou lib)", () => {
    const source = sourceText();
    for (const key of keys) expect(source, key).toContain(key);
  });

  it("só o servidor lê o valor: a função de leitura não é concedida a authenticated nem a anon", () => {
    expect(SQL).toMatch(/grant execute on function private\.read_platform_secret\(text\) to service_role;/);
    expect(SQL).toMatch(/revoke all on function private\.read_platform_secret\(text\) from public, anon, authenticated;/);
    expect(SQL).toMatch(/revoke all on public\.platform_secret_keys from anon, authenticated, service_role;/);
  });

  it("continua rascunho: fora de supabase/migrations e não aplicado pelo runner do e2e", () => {
    expect(existsSync("docs/drafts/platform-vault.sql")).toBe(true);
    expect(readFileSync("tests/e2e/run-local-supabase-e2e.mjs", "utf8")).not.toContain("platform-vault");
    expect(readdirSync("supabase/migrations").some((f) => f.includes("platform_vault"))).toBe(false);
  });
});
