import "server-only";

import type { LegalDocument, LegalVersions } from "@/features/legal/versions";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

export type TermsSource = "signup_account" | "store_details_form";

export interface TermsAcceptance {
  /** Quando a pessoa marcou o aceite (etapa 1, pela prova selada, ou o formulário da etapa 2). */
  acceptedAt: number;
  source: TermsSource;
  /** Versões que ela aceitou naquele momento (as da prova selada, não as vigentes ao criar a loja). */
  versions: LegalVersions;
}

/** Conta, documento, versão, hora e origem. Nada de IP nem navegador. */
export function acceptanceRows(userId: string, acceptance: TermsAcceptance) {
  return (Object.keys(acceptance.versions) as LegalDocument[]).map((document) => ({
    user_id: userId,
    document,
    version: acceptance.versions[document],
    accepted_at: new Date(acceptance.acceptedAt).toISOString(),
    source: acceptance.source,
  }));
}

/**
 * Grava o aceite dos Termos e da Política (uma linha por documento e
 * versão; repetir não duplica nem altera a primeira). `false` = não gravou:
 * o cadastro não cria a loja sem o registro.
 */
export async function recordTermsAcceptance(userId: string, acceptance: TermsAcceptance): Promise<boolean> {
  const { error } = await createSupabaseServiceRoleClient()
    .from("terms_acceptances")
    .upsert(acceptanceRows(userId, acceptance), { onConflict: "user_id,document,version", ignoreDuplicates: true });
  if (error) {
    console.error("[recordTermsAcceptance] failed", { code: error.code });
    return false;
  }
  return true;
}
