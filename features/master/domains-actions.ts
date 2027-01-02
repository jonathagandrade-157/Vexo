"use server";

import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";

import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { checkDomainChallengeTxt } from "@/lib/security/dns-verification";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { addVercelDomain, getVercelDomain, getVercelDomainConfig, removeVercelDomain, type VercelDomainInfo } from "@/lib/vercel/domains";

export interface RecheckDomainState {
  status: "success" | "error";
  message: string;
}

const NOT_ALLOWED = "Apenas administradores MASTER podem verificar um domínio de novo.";

type ServiceClient = ReturnType<typeof createSupabaseServiceRoleClient>;
interface DomainRow {
  id: string;
  tenant_id: string;
  domain: string;
  domain_type: string;
  status: string;
  vercel_registered_at: string | null;
}

/** Quem pediu e em que loja: o log estruturado e o Sentry guardam isso até o SQL da janela (a auditoria do banco registra a mudança, sem o nome de quem a fez). */
function noteMasterAction(action: string, adminId: string, row: { id: string; tenant_id: string }) {
  console.warn(`[master-domains] ${action}`, { by: adminId, domain: row.id, tenant: row.tenant_id });
  Sentry.captureMessage(`Master: domínio — ${action}`, { level: "info", extra: { by: adminId, domain: row.id, tenant: row.tenant_id } });
}

/**
 * Lê o que a Vercel respondeu e grava o estado do domínio, com o mesmo mapa que o painel do lojista usa
 * (registrado, aguardando apontamento, erro de configuração, desconhecido). Devolve a frase para o master.
 */
async function saveVercelState(
  supabase: ServiceClient,
  row: Pick<DomainRow, "id" | "tenant_id" | "domain" | "vercel_registered_at">,
  result: { kind: "info"; info: VercelDomainInfo } | { kind: "error"; code: string },
  nowIso: string,
): Promise<string> {
  let vercelStatus: string;
  let errorCode: string | null = null;
  if (result.kind === "error") {
    vercelStatus = result.code === "not_found" ? "not_registered" : result.code === "registered_other_project" || result.code === "conflict" ? "configuration_error" : "unknown";
    errorCode = result.code === "not_found" ? null : result.code;
  } else if (!result.info.verified) {
    vercelStatus = "registering";
  } else {
    const config = await getVercelDomainConfig(row.domain).catch(() => ({ ok: false as const, code: "api_error" as const }));
    vercelStatus = config.ok ? (config.config.misconfigured ? "configuration_error" : "registered") : "unknown";
    errorCode = config.ok ? null : config.code;
  }
  const update: Record<string, unknown> = { vercel_domain_status: vercelStatus, vercel_error_code: errorCode, vercel_last_checked_at: nowIso };
  if (vercelStatus === "registered" && !row.vercel_registered_at) update.vercel_registered_at = nowIso;
  await supabase.from("tenant_domains").update(update).eq("id", row.id).eq("tenant_id", row.tenant_id);
  return errorCode === "not_configured" || errorCode === "unauthorized" || errorCode === "forbidden" ? VERCEL_REFUSED : "Estado na Vercel atualizado.";
}

const VERCEL_REFUSED = "A credencial da Vercel não está configurada ou foi recusada neste ambiente; nada foi alterado no estado.";

async function loadCustomDomain(supabase: ServiceClient, domainId: string): Promise<DomainRow | null> {
  const { data } = await supabase.from("tenant_domains").select("id, tenant_id, domain, domain_type, status, vercel_registered_at").eq("id", domainId).maybeSingle();
  return data && data.domain_type === "custom" ? (data as DomainRow) : null;
}

const VALID_ID = /^[0-9a-f-]{36}$/i;

async function masterOnly(): Promise<{ ok: true; adminId: string } | { ok: false; state: RecheckDomainState }> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { ok: false, state: { status: "error", message: "Acesso restrito à equipe Only Seller." } };
  if (admin.role !== "MASTER") return { ok: false, state: { status: "error", message: NOT_ALLOWED } };
  return { ok: true, adminId: admin.userId };
}

/** Master — "Conectar à Vercel": o mesmo registro que o lojista faz, agindo pela loja. Só com a posse já confirmada. */
export async function connectDomainAction(domainId: string): Promise<RecheckDomainState> {
  const gate = await masterOnly();
  if (!gate.ok) return { status: "error", message: gate.state.message.replace("verificar um domínio de novo", "conectar um domínio") };
  if (typeof domainId !== "string" || !VALID_ID.test(domainId)) return { status: "error", message: "Domínio inválido." };
  const supabase = createSupabaseServiceRoleClient();
  const row = await loadCustomDomain(supabase, domainId);
  if (!row) return { status: "error", message: "Domínio não encontrado." };
  if (row.status !== "active") return { status: "error", message: "Confirme a posse do domínio (registro TXT) antes de conectá-lo à Vercel." };

  const nowIso = new Date().toISOString();
  const added = await addVercelDomain(row.domain).catch(() => ({ ok: false as const, code: "api_error" as const }));
  let message: string;
  if (added.ok) message = await saveVercelState(supabase, row, { kind: "info", info: added.domain }, nowIso);
  else message = await saveVercelState(supabase, row, { kind: "error", code: added.code }, nowIso);
  if (!added.ok && message === "Estado na Vercel atualizado.") message = "Não foi possível conectar à Vercel agora. Tente de novo.";
  if (added.ok && message === "Estado na Vercel atualizado.") message = "Domínio conectado à Vercel.";
  noteMasterAction("conectado à Vercel", gate.adminId, row);
  revalidatePath("/master/dominios");
  revalidatePath(`/master/lojas/${row.tenant_id}`);
  return { status: added.ok || message === VERCEL_REFUSED ? (added.ok ? "success" : "error") : "error", message };
}

/**
 * Master — "Remover": tira o domínio da loja (e da Vercel, quando estava conectado). Se a Vercel falhar de verdade, nada é
 * apagado, para não deixar um domínio órfão lá; sem credencial da Vercel (nunca conectado automaticamente) só sai do banco.
 */
export async function removeDomainAction(domainId: string): Promise<RecheckDomainState> {
  const gate = await masterOnly();
  if (!gate.ok) return { status: "error", message: gate.state.message.replace("verificar um domínio de novo", "remover um domínio") };
  if (typeof domainId !== "string" || !VALID_ID.test(domainId)) return { status: "error", message: "Domínio inválido." };
  const supabase = createSupabaseServiceRoleClient();
  const row = await loadCustomDomain(supabase, domainId);
  if (!row) return { status: "error", message: "Domínio não encontrado." };

  if (row.vercel_registered_at) {
    const removed = await removeVercelDomain(row.domain).catch(() => ({ ok: false as const, code: "api_error" as const }));
    if (!removed.ok && removed.code !== "not_found" && removed.code !== "not_configured") {
      return { status: "error", message: "Não foi possível remover o domínio da Vercel agora; nada foi apagado. Tente de novo." };
    }
  }
  const { error } = await supabase.from("tenant_domains").delete().eq("id", row.id).eq("tenant_id", row.tenant_id);
  if (error) return { status: "error", message: "Não foi possível remover o domínio agora. Tente de novo." };
  noteMasterAction("removido", gate.adminId, row);
  revalidatePath("/master/dominios");
  revalidatePath(`/master/lojas/${row.tenant_id}`);
  return { status: "success", message: "Domínio removido." };
}

/**
 * Master — "Verificar de novo". Só MASTER (o suporte lê a lista e não age). O domínio vem do servidor pelo id; nada da loja
 * é decidido pelo navegador. Só reconsulta e grava o estado já usado pelo painel do lojista: posse por DNS TXT (quando ainda
 * não está ativo) e estado na Vercel (quando está). Não cria, remove nem troca domínio. O registro em `audit_logs` depende da
 * função do SQL da janela (supabase/migrations/20270102125000_master_domains.sql): até lá fica no log estruturado e no Sentry (quem e qual domínio).
 */
export async function recheckDomainAction(domainId: string): Promise<RecheckDomainState> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { status: "error", message: "Acesso restrito à equipe Only Seller." };
  if (admin.role !== "MASTER") return { status: "error", message: NOT_ALLOWED };
  if (typeof domainId !== "string" || !/^[0-9a-f-]{36}$/i.test(domainId)) return { status: "error", message: "Domínio inválido." };

  const supabase = createSupabaseServiceRoleClient();
  const { data: row } = await supabase
    .from("tenant_domains")
    .select("id, tenant_id, domain, domain_type, status, verification_token_hash, verification_expires_at, vercel_registered_at")
    .eq("id", domainId)
    .maybeSingle();
  if (!row || row.domain_type !== "custom") return { status: "error", message: "Domínio não encontrado." };

  const now = new Date();
  const nowIso = now.toISOString();
  let message = "";

  if (row.status !== "active") {
    if (!row.verification_token_hash || !row.verification_expires_at || new Date(row.verification_expires_at).getTime() <= now.getTime()) {
      message = "Os registros da loja expiraram; ela precisa gerar registros novos no painel.";
    } else {
      const result = await checkDomainChallengeTxt(row.domain, row.verification_token_hash);
      if (result.outcome === "match") {
        await supabase.from("tenant_domains").update({ status: "active", verified_at: nowIso, last_verification_at: nowIso }).eq("id", row.id).eq("tenant_id", row.tenant_id);
        message = "Posse confirmada: o domínio passou para ativo.";
      } else {
        await supabase.from("tenant_domains").update({ status: "verifying", last_verification_at: nowIso }).eq("id", row.id).eq("tenant_id", row.tenant_id);
        message = result.outcome === "no_match" ? "O registro TXT foi encontrado com valor diferente." : "O registro TXT ainda não foi encontrado.";
      }
    }
  } else {
    const info = await getVercelDomain(row.domain).catch(() => ({ ok: false as const, code: "api_error" as const }));
    message = await saveVercelState(supabase, row, info.ok ? { kind: "info", info: info.domain } : { kind: "error", code: info.code }, nowIso);
  }

  noteMasterAction("verificado de novo", admin.userId, row);
  revalidatePath("/master/dominios");
  revalidatePath(`/master/lojas/${row.tenant_id}`);
  return { status: "success", message };
}
