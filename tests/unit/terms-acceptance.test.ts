import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * JON-222 visual 5 C — registro do aceite dos termos: o que vai para o banco
 * (sem IP em claro nem dado pessoal), versão igual à data da página e o
 * cadastro que não cria loja sem o registro. As regras do banco (só
 * inclusão, RLS, unicidade): tests/integration/terms-acceptances.test.ts.
 */
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(), createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ TRIAL_HASH_SECRET: "synthetic-terms-secret-not-production" }) }));

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { acceptanceRows, hashAcceptanceIp, recordTermsAcceptance } from "@/features/auth/terms-acceptance";
import { LEGAL_VERSIONS } from "@/features/legal/versions";

const USER = "11111111-1111-4111-8111-111111111111";
const SECRET = "synthetic-terms-secret-not-production";
const ACCEPTED = Date.UTC(2026, 11, 27, 12, 0, 0);

describe("linhas gravadas", () => {
  it("uma por documento, com a versão vigente, a hora do aceite e a origem", () => {
    const rows = acceptanceRows(USER, { acceptedAt: ACCEPTED, source: "signup_account" }, { ip: "203.0.113.7", userAgent: "Navegador sintético" }, SECRET);
    expect(rows.map((r) => [r.document, r.version, r.accepted_at, r.source])).toEqual([
      ["terms", LEGAL_VERSIONS.terms, "2026-12-27T12:00:00.000Z", "signup_account"],
      ["privacy", LEGAL_VERSIONS.privacy, "2026-12-27T12:00:00.000Z", "signup_account"],
    ]);
  });

  it("IP só como HMAC (64 hex, com contexto próprio); navegador cortado em 300", () => {
    const row = acceptanceRows(USER, { acceptedAt: ACCEPTED, source: "store_details_form" }, { ip: "203.0.113.7", userAgent: "x".repeat(500) }, SECRET)[0]!;
    expect(row.ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.ip_hash).toBe(hashAcceptanceIp("203.0.113.7", SECRET));
    expect(JSON.stringify(row)).not.toContain("203.0.113.7");
    expect(hashAcceptanceIp("203.0.113.7", "outro-segredo")).not.toBe(row.ip_hash);
    expect(row.user_agent).toHaveLength(300);
  });

  it("sem IP ou navegador conhecidos: campos vazios, nunca inventados", () => {
    const row = acceptanceRows(USER, { acceptedAt: ACCEPTED, source: "signup_account" }, { ip: null, userAgent: null }, SECRET)[0]!;
    expect(row.ip_hash).toBeNull();
    expect(row.user_agent).toBeNull();
  });
});

describe("versão = data da página", () => {
  const months = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
  const spelled = (version: string) => {
    const [y, m, d] = version.split("-").map(Number) as [number, number, number];
    return `Última atualização: ${d} de ${months[m - 1]} de ${y}.`;
  };
  it.each([
    ["terms", "app/(legal)/termos/page.tsx"],
    ["privacy", "app/(legal)/privacidade/page.tsx"],
  ] as const)("%s", (document, file) => {
    expect(readFileSync(file, "utf8")).toContain(spelled(LEGAL_VERSIONS[document]));
  });
});

describe("recordTermsAcceptance", () => {
  const upsert = vi.fn();
  beforeEach(() => {
    upsert.mockReset();
    vi.mocked(createSupabaseServiceRoleClient).mockReturnValue({ from: () => ({ upsert }) } as never);
  });

  it("repetir não duplica nem altera a primeira linha (ON CONFLICT DO NOTHING)", async () => {
    upsert.mockResolvedValue({ error: null });
    await expect(recordTermsAcceptance(USER, { acceptedAt: ACCEPTED, source: "signup_account" }, new Headers({ "x-forwarded-for": "203.0.113.7" }))).resolves.toBe(true);
    expect(upsert.mock.calls[0]?.[1]).toEqual({ onConflict: "user_id,document,version", ignoreDuplicates: true });
  });

  it("falha na gravação: false, e o log não leva dado pessoal", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    upsert.mockResolvedValue({ error: { code: "42501", message: "denied for user 203.0.113.7" } });
    await expect(recordTermsAcceptance(USER, { acceptedAt: ACCEPTED, source: "signup_account" }, new Headers())).resolves.toBe(false);
    expect(log).toHaveBeenCalledWith("[recordTermsAcceptance] failed", { code: "42501" });
    log.mockRestore();
  });
});
