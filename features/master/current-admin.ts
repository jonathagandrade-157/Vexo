import "server-only";

import { cache } from "react";

import { getMfaGate } from "@/features/mfa/state";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface CurrentPlatformAdmin {
  userId: string;
  role: "MASTER" | "SUPPORT_AGENT";
}

/**
 * Único ponto de resolução de acesso MASTER (prompt Etapa 14 §15) —
 * reaproveita `platform_admins`/RLS existentes desde a Etapa 2, nunca um
 * segundo sistema de administrador. A RLS de `platform_admins` (migration
 * 0014) só deixa um usuário ver linhas dessa tabela quando ele MESMO já é
 * platform admin (`is_platform_admin()`) — então "nenhuma linha
 * encontrada" aqui já é, por construção, "não é platform admin", nunca
 * precisa de uma checagem adicional.
 *
 * `cache()` do React — mesmo padrão de `getCurrentMembership`
 * (features/painel/current-tenant.ts, Etapa 5): dedupe entre o gate do
 * layout e cada `page.tsx` sob `/master`.
 */
export const getCurrentPlatformAdminIdentity = cache(async (): Promise<CurrentPlatformAdmin | null> => {
  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { data } = await supabase.from("platform_admins").select("role").eq("user_id", user.id).maybeSingle();
  if (!data) return null;

  return { userId: user.id, role: data.role as "MASTER" | "SUPPORT_AGENT" };
});

/**
 * K2 — quem É administrador (identidade) é uma coisa; quem PODE agir agora é outra. Esta é a que toda página e ação do
 * master usa: só vale com o 2FA em dia (aal2 quando há fator; ativação feita quando o ambiente a exige). O layout e o
 * destino pós-login usam a identidade para mandar a pessoa ao passo certo (/2fa/verificar, /2fa/ativar).
 */
export const getCurrentPlatformAdmin = cache(async (): Promise<CurrentPlatformAdmin | null> => {
  const admin = await getCurrentPlatformAdminIdentity();
  if (!admin) return null;
  const gate = await getMfaGate("master");
  return gate === "verify" || gate === "enroll" ? null : admin;
});
