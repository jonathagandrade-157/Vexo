"use server";

import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";

import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { checkDomainChallengeTxt } from "@/lib/security/dns-verification";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { getVercelDomain, getVercelDomainConfig } from "@/lib/vercel/domains";

export interface RecheckDomainState {
  status: "success" | "error";
  message: string;
}

const NOT_ALLOWED = "Apenas administradores MASTER podem verificar um domínio de novo.";

/**
 * Master — "Verificar de novo". Só MASTER (o suporte lê a lista e não age). O domínio vem do servidor pelo id; nada da loja
 * é decidido pelo navegador. Só reconsulta e grava o estado já usado pelo painel do lojista: posse por DNS TXT (quando ainda
 * não está ativo) e estado na Vercel (quando está). Não cria, remove nem troca domínio. O registro em `audit_logs` depende da
 * função do SQL da janela (docs/drafts/master-domains.sql): até lá fica no log estruturado e no Sentry (quem e qual domínio).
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
    let vercelStatus: string;
    let errorCode: string | null = null;
    if (!info.ok) {
      vercelStatus = info.code === "not_found" ? "not_registered" : info.code === "not_configured" ? "unknown" : info.code === "registered_other_project" || info.code === "conflict" ? "configuration_error" : "unknown";
      errorCode = info.code === "not_found" ? null : info.code;
    } else if (!info.domain.verified) {
      vercelStatus = "registering";
    } else {
      const config = await getVercelDomainConfig(row.domain).catch(() => ({ ok: false as const, code: "api_error" as const }));
      vercelStatus = config.ok ? (config.config.misconfigured ? "configuration_error" : "registered") : "unknown";
      errorCode = config.ok ? null : config.code;
    }
    const update: Record<string, unknown> = { vercel_domain_status: vercelStatus, vercel_error_code: errorCode, vercel_last_checked_at: nowIso };
    if (vercelStatus === "registered" && !row.vercel_registered_at) update.vercel_registered_at = nowIso;
    await supabase.from("tenant_domains").update(update).eq("id", row.id).eq("tenant_id", row.tenant_id);
    message =
      errorCode === "not_configured" || errorCode === "unauthorized" || errorCode === "forbidden"
        ? "A credencial da Vercel não está configurada ou foi recusada neste ambiente; nada foi alterado no estado."
        : "Estado na Vercel atualizado.";
  }

  console.warn("[master-domains] verificação refeita pelo master", { by: admin.userId, domain: row.id, tenant: row.tenant_id });
  Sentry.captureMessage("Master: domínio verificado de novo", { level: "info", extra: { by: admin.userId, domain: row.id, tenant: row.tenant_id } });
  revalidatePath("/master/dominios");
  revalidatePath(`/master/lojas/${row.tenant_id}`);
  return { status: "success", message };
}
