import "server-only";

import { createHmac } from "node:crypto";

import { LEGAL_VERSIONS, type LegalDocument } from "@/features/legal/versions";
import { getServerEnv } from "@/lib/env";
import { getClientIp } from "@/lib/security/rate-limit";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

export type TermsSource = "signup_account" | "store_details_form";

export interface TermsAcceptance {
  /** Quando a pessoa marcou o aceite (etapa 1, pela prova selada, ou o formulário da etapa 2). */
  acceptedAt: number;
  source: TermsSource;
}

/** IP só como HMAC, com contexto próprio (não cruza com outros hashes do sistema). */
export function hashAcceptanceIp(ip: string, secret: string): string {
  return createHmac("sha256", secret).update("vexo:terms-acceptance-ip:v1:").update(ip).digest("hex");
}

export function acceptanceRows(userId: string, acceptance: TermsAcceptance, request: { ip: string | null; userAgent: string | null }, secret: string) {
  return (Object.keys(LEGAL_VERSIONS) as LegalDocument[]).map((document) => ({
    user_id: userId,
    document,
    version: LEGAL_VERSIONS[document],
    accepted_at: new Date(acceptance.acceptedAt).toISOString(),
    source: acceptance.source,
    ip_hash: request.ip ? hashAcceptanceIp(request.ip, secret) : null,
    user_agent: request.userAgent ? request.userAgent.slice(0, 300) : null,
  }));
}

/**
 * Grava o aceite dos Termos e da Política (uma linha por documento e
 * versão; repetir não duplica nem altera a primeira). `false` = não gravou:
 * o cadastro não cria a loja sem o registro.
 */
export async function recordTermsAcceptance(userId: string, acceptance: TermsAcceptance, requestHeaders: Headers): Promise<boolean> {
  const rows = acceptanceRows(
    userId,
    acceptance,
    { ip: getClientIp(requestHeaders), userAgent: requestHeaders.get("user-agent") },
    getServerEnv().TRIAL_HASH_SECRET,
  );
  const { error } = await createSupabaseServiceRoleClient()
    .from("terms_acceptances")
    .upsert(rows, { onConflict: "user_id,document,version", ignoreDuplicates: true });
  if (error) {
    console.error("[recordTermsAcceptance] failed", { code: error.code });
    return false;
  }
  return true;
}
