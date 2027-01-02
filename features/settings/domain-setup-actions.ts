"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { customDomainDeniedMessage, getCustomDomainAccess } from "@/features/settings/domain-plan";
import { registerDomainOnVercel, checkVercelDomainStatus } from "@/features/settings/domain-vercel-actions";
import { checkDomainVerification } from "@/features/settings/domain-verification-actions";
import {
  alternateDomain,
  applyVercelVerdict,
  buildExpectedRecords,
  evaluateRecord,
  resolveDomainPhase,
  splitZone,
  type DnsLookupOutcome,
  type PhaseView,
  type RecordCheck,
  type RecordState,
} from "@/features/settings/domain-setup";
import { lookupDnsRecords } from "@/lib/security/dns-lookup";
import { buildChallengeRecordName } from "@/lib/security/dns-verification";
import { createSupabaseServerClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { addVercelDomain, getVercelDomain, getVercelDomainConfig, type VercelDomainErrorCode } from "@/lib/vercel/domains";

/**
 * Parte H — uma só chamada que o cartão do domínio usa para se manter em dia: confere o TXT de posse, liga o domínio à Vercel
 * quando a posse já está provada, lê o apontamento que a própria Vercel recomenda, consulta o DNS de cada registro e devolve o
 * que a tela precisa (fase, registros com estado, endereço alternativo). Reaproveita as Server Actions que já existiam
 * (`checkDomainVerification`, `registerDomainOnVercel`, `checkVercelDomainStatus`), então as mesmas travas de permissão, de
 * tenant e de inadimplência continuam valendo. Nada aqui devolve token, hash ou resposta bruta da Vercel.
 */

const CONFIGURACOES_PATH = "/painel/configuracoes/dominio";

export type AlternateState = "not_added" | "redirecting" | "other";

export interface DomainSetupView {
  domainId: string;
  domain: string;
  status: "pending" | "verifying" | "active";
  phase: PhaseView;
  records: RecordState[];
  /** `false` no ambiente sem credencial (ou com credencial recusada): só o TXT aparece e a tela explica. */
  vercelConfigured: boolean;
  alternate: { domain: string; state: AlternateState } | null;
  checkedAt: string;
}

export type DomainSetupResult = { success: true; view: DomainSetupView } | { success: false; error: string };

export interface EnableAlternateResult {
  success: boolean;
  error?: string;
}

async function resolveTenantAndPermission(): Promise<{ tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) {
    return { error: "Nenhuma loja configurada para esta conta." };
  }
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "settings.update" });
  if (!allowed) return { error: "Você não tem permissão para gerenciar domínios desta loja." };
  const billingCheck = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billingCheck.allowed) return { error: billingCheck.message! };
  return { tenantId: membership.tenant.id };
}

interface DomainRow {
  id: string;
  domain: string;
  domain_type: "subdomain" | "custom";
  status: "pending" | "verifying" | "active";
  verification_expires_at: string | null;
  vercel_domain_status: "not_registered" | "registering" | "registered" | "configuration_error" | "certificate_error" | "unknown";
  vercel_registered_at: string | null;
}

/** `id` + `tenant_id` juntos, sempre: `service_role` ignora RLS, então este filtro é a barreira entre lojas (mesmo padrão das outras Actions do domínio). */
async function findOwnedDomain(domainId: string, tenantId: string): Promise<DomainRow | null> {
  const { data } = await createSupabaseServiceRoleClient()
    .from("tenant_domains")
    .select("id, domain, domain_type, status, verification_expires_at, vercel_domain_status, vercel_registered_at")
    .eq("id", domainId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  return data as DomainRow | null;
}

/** Sem credencial (ou credencial recusada) não existe conexão automática: a tela diz isso em vez de mostrar erro técnico. */
function isUnconfigured(code: VercelDomainErrorCode): boolean {
  return code === "not_configured" || code === "unauthorized" || code === "forbidden";
}

function toLookupOutcome(result: Awaited<ReturnType<typeof lookupDnsRecords>>): DnsLookupOutcome {
  if (result.outcome === "error") return { outcome: "error" };
  return result;
}

export async function refreshDomainSetup(domainId: string): Promise<DomainSetupResult> {
  if (typeof domainId !== "string" || domainId.length === 0) return { success: false, error: "Domínio inválido." };

  const resolved = await resolveTenantAndPermission();
  if ("error" in resolved) return { success: false, error: resolved.error };
  const { tenantId } = resolved;

  const access = await getCustomDomainAccess(tenantId);
  if (!access.allowed) return { success: false, error: customDomainDeniedMessage(access.reason) };

  let row = await findOwnedDomain(domainId, tenantId);
  if (!row) return { success: false, error: "Domínio não encontrado." };
  if (row.domain_type !== "custom") return { success: false, error: "Este domínio não pode ser configurado aqui." };

  // 1) Posse (TXT). Se ainda não está ativo, a Action existente confere o DNS e ativa sozinha quando o valor bate.
  let txtCheck: RecordCheck | null = null;
  let expired = false;
  if (row.status !== "active") {
    const verification = await checkDomainVerification(domainId);
    if (!verification.success) return { success: false, error: verification.error ?? "Não foi possível verificar o domínio agora. Tente novamente." };
    expired = Boolean(verification.expired);
    if (verification.status === "active") txtCheck = "found";
    else if (verification.reason === "no_match") txtCheck = "different";
    else if (verification.reason === "dns_error") txtCheck = "unknown";
    else txtCheck = "waiting";
    row = (await findOwnedDomain(domainId, tenantId)) ?? row;
  } else {
    txtCheck = "found";
  }

  // 2) Apontamento recomendado pela Vercel (nunca fixo). Funciona antes de o domínio estar na Vercel.
  const config = await getVercelDomainConfig(row.domain);
  let vercelConfigured = true;
  let cname: string | null = null;
  let ipv4: string | null = null;
  let vercelSaysConfigured: boolean | null = null;
  if (config.ok) {
    cname = config.config.recommendedCname;
    ipv4 = config.config.recommendedIpv4;
    vercelSaysConfigured = !config.config.misconfigured;
  } else if (isUnconfigured(config.code)) {
    vercelConfigured = false;
  }

  // 3) Posse provada: liga à Vercel (idempotente) e mantém o estado em dia.
  if (row.status === "active" && vercelConfigured) {
    const vercelAction = row.vercel_domain_status === "not_registered" ? await registerDomainOnVercel(domainId) : await checkVercelDomainStatus(domainId);
    if (!vercelAction.success && vercelAction.vercelDomainStatus === undefined && vercelAction.error) {
      // Falha sem estado novo (ex.: sem permissão): o erro segue para a tela.
      return { success: false, error: vercelAction.error };
    }
    row = (await findOwnedDomain(domainId, tenantId)) ?? row;
  }

  // 4) Cada registro no DNS real.
  const txtFqdn = buildChallengeRecordName(row.domain);
  const expected = buildExpectedRecords({
    domain: row.domain,
    // O valor do TXT só existe na memória do navegador (é gerado uma vez e nunca guardado em texto puro); aqui só entra o nome.
    txt: { fqdn: txtFqdn, value: "" },
    cname,
    ipv4,
  });
  const records: RecordState[] = [];
  for (const record of expected) {
    if (record.key === "txt") {
      const state: RecordState = { ...record, check: txtCheck ?? "waiting", found: [] };
      if (state.check === "different") {
        const lookup = await lookupDnsRecords(txtFqdn, "TXT");
        if (lookup.outcome === "ok") state.found = lookup.values.slice(0, 3);
      }
      records.push(state);
      continue;
    }
    records.push(evaluateRecord(record, toLookupOutcome(await lookupDnsRecords(record.fqdn, record.type === "A" ? "A" : "CNAME"))));
  }
  const merged = applyVercelVerdict(records, vercelSaysConfigured);

  // 5) Endereço alternativo (www ↔ raiz) e se já redireciona para o principal.
  let alternate: DomainSetupView["alternate"] = null;
  const alt = alternateDomain(row.domain);
  if (alt && vercelConfigured && row.status === "active" && row.vercel_domain_status === "registered") {
    const altInfo = await getVercelDomain(alt);
    const state: AlternateState = altInfo.ok ? (altInfo.domain.redirect === row.domain ? "redirecting" : "other") : "not_added";
    alternate = { domain: alt, state };
  }

  const phase = resolveDomainPhase({
    status: row.status,
    vercelStatus: row.vercel_domain_status,
    vercelConfigured,
    challengeExpired: expired,
    txt: txtCheck,
    main: merged.find((r) => r.key === "main")?.check ?? null,
    registeredAt: row.vercel_registered_at,
    now: new Date(),
  });

  revalidatePath(CONFIGURACOES_PATH);
  return {
    success: true,
    view: { domainId, domain: row.domain, status: row.status, phase, records: merged, vercelConfigured, alternate, checkedAt: new Date().toISOString() },
  };
}

/**
 * Faz o endereço alternativo (www ou raiz) também responder, redirecionando para o principal que o lojista cadastrou. Só com
 * o principal já ligado à Vercel. A escolha é do lojista: nada é feito sem este clique.
 */
export async function enableAlternateRedirect(domainId: string): Promise<EnableAlternateResult> {
  if (typeof domainId !== "string" || domainId.length === 0) return { success: false, error: "Domínio inválido." };

  const resolved = await resolveTenantAndPermission();
  if ("error" in resolved) return { success: false, error: resolved.error };
  const { tenantId } = resolved;

  const access = await getCustomDomainAccess(tenantId);
  if (!access.allowed) return { success: false, error: customDomainDeniedMessage(access.reason) };

  const row = await findOwnedDomain(domainId, tenantId);
  if (!row) return { success: false, error: "Domínio não encontrado." };
  if (row.domain_type !== "custom" || row.status !== "active" || row.vercel_domain_status !== "registered") {
    return { success: false, error: "Conecte o domínio principal antes de incluir o outro endereço." };
  }
  const alt = alternateDomain(row.domain);
  if (!alt || splitZone(alt).zone !== splitZone(row.domain).zone) return { success: false, error: "Este domínio não tem endereço alternativo." };

  const result = await addVercelDomain(alt, { redirectTo: row.domain });
  if (!result.ok) {
    console.error("[domain-setup] endereço alternativo falhou", { tenantId, domainId, code: result.code });
    if (result.code === "registered_other_project") return { success: false, error: "Este endereço já está configurado em outro projeto. Libere-o lá antes de continuar." };
    return { success: false, error: "Não foi possível incluir o outro endereço agora. Tente novamente em alguns instantes." };
  }
  revalidatePath(CONFIGURACOES_PATH);
  return { success: true };
}
