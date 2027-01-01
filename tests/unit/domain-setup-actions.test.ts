import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Parte H — `refreshDomainSetup`/`enableAlternateRedirect`. Tudo que fala com o mundo (banco, DNS, Vercel, Actions antigas)
 * é mockado: interessa COMO a Action decide (plano, tenant, credencial, quais registros devolve e em que fase).
 */
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn(), createSupabaseServiceRoleClient: vi.fn() }));
vi.mock("@/features/onboarding/resolve-tenant", () => ({ resolveActiveTenantForUser: vi.fn() }));
vi.mock("@/features/settings/domain-plan", () => ({
  getCustomDomainAccess: vi.fn(),
  customDomainDeniedMessage: (reason: string) => (reason === "trial" ? "Domínio próprio fica disponível após a assinatura. Assine em Assinatura para liberar." : "O seu plano não inclui domínio próprio. Veja os planos em Assinatura para liberar."),
}));
vi.mock("@/features/settings/domain-verification-actions", () => ({ checkDomainVerification: vi.fn() }));
vi.mock("@/features/settings/domain-vercel-actions", () => ({ registerDomainOnVercel: vi.fn(), checkVercelDomainStatus: vi.fn() }));
vi.mock("@/lib/vercel/domains", () => ({ addVercelDomain: vi.fn(), getVercelDomain: vi.fn(), getVercelDomainConfig: vi.fn() }));
vi.mock("@/lib/security/dns-lookup", () => ({ lookupDnsRecords: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { getCustomDomainAccess } from "@/features/settings/domain-plan";
import { enableAlternateRedirect, refreshDomainSetup } from "@/features/settings/domain-setup-actions";
import { checkVercelDomainStatus, registerDomainOnVercel } from "@/features/settings/domain-vercel-actions";
import { checkDomainVerification } from "@/features/settings/domain-verification-actions";
import { lookupDnsRecords } from "@/lib/security/dns-lookup";
import { createSupabaseServerClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { addVercelDomain, getVercelDomain, getVercelDomainConfig } from "@/lib/vercel/domains";

const TENANT = "11111111-1111-1111-1111-111111111111";
const DOMAIN_ID = "22222222-2222-2222-2222-222222222222";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: DOMAIN_ID,
    domain: "minhaloja.com.br",
    domain_type: "custom",
    status: "verifying",
    verification_expires_at: null,
    vercel_domain_status: "not_registered",
    vercel_registered_at: null,
    ...overrides,
  };
}

/** Cada `.maybeSingle()` devolve a próxima linha; o filtro de tenant é registrado para provar o escopo. */
function serviceClient(rows: (Record<string, unknown> | null)[]) {
  let call = 0;
  const eqCalls: [string, unknown][] = [];
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      eqCalls.push([column, value]);
      return chain;
    },
    maybeSingle: () => Promise.resolve({ data: rows[Math.min(call++, rows.length - 1)] ?? null, error: null }),
  };
  vi.mocked(createSupabaseServiceRoleClient).mockReturnValue({ from: () => chain } as never);
  return { eqCalls };
}

function session(allowed = true) {
  vi.mocked(resolveActiveTenantForUser).mockResolvedValue({ tenant: { id: TENANT, onboarding_completed_at: "2026-01-01T00:00:00Z" } as never, roleKey: "OWNER" });
  vi.mocked(createSupabaseServerClient).mockResolvedValue({
    rpc: vi.fn().mockResolvedValue({ data: allowed, error: null }),
    from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) })),
  } as never);
}

const configOk = { ok: true, config: { misconfigured: true, recommendedCname: "cname.vercel.test.", recommendedIpv4: "203.0.113.10" } } as const;

beforeEach(() => {
  vi.resetAllMocks();
  session();
  vi.mocked(getCustomDomainAccess).mockResolvedValue({ allowed: true });
  vi.mocked(getVercelDomainConfig).mockResolvedValue(configOk as never);
  vi.mocked(lookupDnsRecords).mockResolvedValue({ outcome: "empty" });
});

describe("refreshDomainSetup", () => {
  it("plano sem domínio próprio → erro claro, nada é lido", async () => {
    vi.mocked(getCustomDomainAccess).mockResolvedValue({ allowed: false, reason: "not_in_plan" });
    const client = serviceClient([row()]);
    expect(await refreshDomainSetup(DOMAIN_ID)).toEqual({ success: false, error: "O seu plano não inclui domínio próprio. Veja os planos em Assinatura para liberar." });
    expect(client.eqCalls).toEqual([]);
  });

  it("sempre filtra por id + tenant da sessão; outro tenant não encontra o domínio", async () => {
    const client = serviceClient([null]);
    expect(await refreshDomainSetup(DOMAIN_ID)).toEqual({ success: false, error: "Domínio não encontrado." });
    expect(client.eqCalls).toEqual([["id", DOMAIN_ID], ["tenant_id", TENANT]]);
  });

  it("sem permissão de configurações → erro, nada consultado", async () => {
    session(false);
    serviceClient([row()]);
    const result = await refreshDomainSetup(DOMAIN_ID);
    expect(result.success).toBe(false);
    expect(checkDomainVerification).not.toHaveBeenCalled();
  });

  it("antes da posse: TXT aguardando + registros de apontamento da Vercel, tudo de uma vez, fase aguardando DNS", async () => {
    serviceClient([row(), row()]);
    vi.mocked(checkDomainVerification).mockResolvedValue({ success: true, status: "verifying", verified: false, expired: false, reason: "not_found" });

    const result = await refreshDomainSetup(DOMAIN_ID);

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.view.phase.phase).toBe("awaiting_dns");
    expect(result.view.records.map((r) => [r.key, r.type, r.host, r.check])).toEqual([
      ["txt", "TXT", "_vexo-challenge", "waiting"],
      ["main", "A", "@", "waiting"],
      ["alt", "CNAME", "www", "waiting"],
    ]);
    expect(result.view.records.find((r) => r.key === "main")?.value).toBe("203.0.113.10");
    expect(result.view.records.find((r) => r.key === "alt")?.value).toBe("cname.vercel.test.");
    expect(registerDomainOnVercel).not.toHaveBeenCalled();
    expect(JSON.stringify(result.view)).not.toMatch(/token|hash|authorization/i);
  });

  it("TXT com valor diferente mostra o que o DNS devolveu", async () => {
    serviceClient([row(), row()]);
    vi.mocked(checkDomainVerification).mockResolvedValue({ success: true, status: "verifying", verified: false, expired: false, reason: "no_match" });
    vi.mocked(lookupDnsRecords).mockImplementation(async (name, type) => (type === "TXT" && name.startsWith("_vexo-challenge") ? { outcome: "ok", values: ["valor-errado"] } : { outcome: "empty" }));

    const result = await refreshDomainSetup(DOMAIN_ID);
    if (!result.success) throw new Error(result.error);
    expect(result.view.records[0]).toMatchObject({ key: "txt", check: "different", found: ["valor-errado"] });
    expect(result.view.phase.action).toBe("fix_records");
  });

  it("desafio expirado → fase de erro com ação de gerar de novo", async () => {
    serviceClient([row({ status: "pending" }), row({ status: "pending" })]);
    vi.mocked(checkDomainVerification).mockResolvedValue({ success: true, status: "pending", verified: false, expired: true });
    const result = await refreshDomainSetup(DOMAIN_ID);
    if (!result.success) throw new Error(result.error);
    expect(result.view.phase).toMatchObject({ phase: "error", action: "regenerate" });
  });

  it("posse já provada e ainda não na Vercel → registra (uma vez, idempotente) e reconsulta o estado", async () => {
    serviceClient([row({ status: "active" }), row({ status: "active", vercel_domain_status: "registering" })]);
    vi.mocked(registerDomainOnVercel).mockResolvedValue({ success: true, vercelDomainStatus: "registering" });

    const result = await refreshDomainSetup(DOMAIN_ID);
    if (!result.success) throw new Error(result.error);
    expect(checkDomainVerification).not.toHaveBeenCalled();
    expect(registerDomainOnVercel).toHaveBeenCalledWith(DOMAIN_ID);
    expect(checkVercelDomainStatus).not.toHaveBeenCalled();
    expect(result.view.phase.phase).toBe("verifying");
  });

  it("já registrado: só reconsulta (nunca registra de novo) e a Vercel dizendo 'configurado' vira 'encontrado' no apontamento", async () => {
    serviceClient([
      row({ status: "active", vercel_domain_status: "registering" }),
      row({ status: "active", vercel_domain_status: "registered", vercel_registered_at: new Date(Date.now() - 3600_000).toISOString() }),
      row({ status: "active", vercel_domain_status: "registered" }),
    ]);
    vi.mocked(checkVercelDomainStatus).mockResolvedValue({ success: true, vercelDomainStatus: "registered" });
    vi.mocked(getVercelDomainConfig).mockResolvedValue({ ok: true, config: { misconfigured: false, recommendedCname: "cname.vercel.test.", recommendedIpv4: "203.0.113.10" } });
    vi.mocked(getVercelDomain).mockResolvedValue({ ok: false, code: "not_found" });

    const result = await refreshDomainSetup(DOMAIN_ID);
    if (!result.success) throw new Error(result.error);
    expect(registerDomainOnVercel).not.toHaveBeenCalled();
    expect(result.view.phase.phase).toBe("live");
    expect(result.view.records.find((r) => r.key === "main")?.check).toBe("found");
    expect(result.view.alternate).toEqual({ domain: "www.minhaloja.com.br", state: "not_added" });
  });

  it("endereço alternativo que já redireciona para o principal", async () => {
    serviceClient([row({ status: "active", vercel_domain_status: "registered" })]);
    vi.mocked(checkVercelDomainStatus).mockResolvedValue({ success: true, vercelDomainStatus: "registered" });
    vi.mocked(getVercelDomain).mockResolvedValue({ ok: true, domain: { name: "www.minhaloja.com.br", apexName: "minhaloja.com.br", projectId: "p", verified: true, redirect: "minhaloja.com.br" } });
    const result = await refreshDomainSetup(DOMAIN_ID);
    if (!result.success) throw new Error(result.error);
    expect(result.view.alternate).toEqual({ domain: "www.minhaloja.com.br", state: "redirecting" });
  });

  it("sem credencial da Vercel: só o TXT, fase 'manual' e mensagem honesta, sem chamar a Vercel", async () => {
    serviceClient([row({ status: "active" })]);
    vi.mocked(getVercelDomainConfig).mockResolvedValue({ ok: false, code: "not_configured" });

    const result = await refreshDomainSetup(DOMAIN_ID);
    if (!result.success) throw new Error(result.error);
    expect(result.view.vercelConfigured).toBe(false);
    expect(result.view.records.map((r) => r.key)).toEqual(["txt"]);
    expect(result.view.phase).toMatchObject({ phase: "manual", detail: "A conexão automática está sendo configurada pela equipe; seu domínio fica salvo." });
    expect(registerDomainOnVercel).not.toHaveBeenCalled();
    expect(checkVercelDomainStatus).not.toHaveBeenCalled();
  });

  it("credencial recusada pela Vercel (401) também é tratada como 'sendo configurada', nunca como erro técnico", async () => {
    serviceClient([row({ status: "active" })]);
    vi.mocked(getVercelDomainConfig).mockResolvedValue({ ok: false, code: "unauthorized" });
    const result = await refreshDomainSetup(DOMAIN_ID);
    if (!result.success) throw new Error(result.error);
    expect(result.view.phase.phase).toBe("manual");
  });

  it("domínio que não é 'custom' não é configurado aqui", async () => {
    serviceClient([row({ domain_type: "subdomain" })]);
    expect(await refreshDomainSetup(DOMAIN_ID)).toEqual({ success: false, error: "Este domínio não pode ser configurado aqui." });
  });
});

describe("enableAlternateRedirect", () => {
  it("registra o alternativo na Vercel com redirect para o principal", async () => {
    serviceClient([row({ status: "active", vercel_domain_status: "registered" })]);
    vi.mocked(addVercelDomain).mockResolvedValue({ ok: true, alreadyRegistered: false, domain: { name: "www.minhaloja.com.br", apexName: "minhaloja.com.br", projectId: "p", verified: true, redirect: "minhaloja.com.br" } });
    expect(await enableAlternateRedirect(DOMAIN_ID)).toEqual({ success: true });
    expect(addVercelDomain).toHaveBeenCalledWith("www.minhaloja.com.br", { redirectTo: "minhaloja.com.br" });
  });

  it("www como principal → a raiz redireciona para o www", async () => {
    serviceClient([row({ domain: "www.minhaloja.com.br", status: "active", vercel_domain_status: "registered" })]);
    vi.mocked(addVercelDomain).mockResolvedValue({ ok: true, alreadyRegistered: false, domain: { name: "minhaloja.com.br", apexName: "minhaloja.com.br", projectId: "p", verified: true, redirect: "www.minhaloja.com.br" } });
    await enableAlternateRedirect(DOMAIN_ID);
    expect(addVercelDomain).toHaveBeenCalledWith("minhaloja.com.br", { redirectTo: "www.minhaloja.com.br" });
  });

  it("antes de o principal estar ligado, de outro plano, ou sem par: recusa sem chamar a Vercel", async () => {
    serviceClient([row({ status: "active", vercel_domain_status: "registering" })]);
    expect((await enableAlternateRedirect(DOMAIN_ID)).success).toBe(false);
    serviceClient([row({ domain: "loja.minhaloja.com.br", status: "active", vercel_domain_status: "registered" })]);
    expect((await enableAlternateRedirect(DOMAIN_ID)).success).toBe(false);
    vi.mocked(getCustomDomainAccess).mockResolvedValue({ allowed: false, reason: "not_in_plan" });
    serviceClient([row({ status: "active", vercel_domain_status: "registered" })]);
    expect((await enableAlternateRedirect(DOMAIN_ID)).success).toBe(false);
    expect(addVercelDomain).not.toHaveBeenCalled();
  });

  it("domínio em uso em outro projeto → mensagem segura, sem código técnico", async () => {
    serviceClient([row({ status: "active", vercel_domain_status: "registered" })]);
    vi.mocked(addVercelDomain).mockResolvedValue({ ok: false, code: "registered_other_project" });
    const result = await enableAlternateRedirect(DOMAIN_ID);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/outro projeto/);
  });
});
