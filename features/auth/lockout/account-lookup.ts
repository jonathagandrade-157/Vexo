import "server-only";

import * as Sentry from "@sentry/nextjs";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import type { AccountInfo } from "./service";

const NO_USER = "00000000-0000-0000-0000-000000000000";

/**
 * Descobre se o e-mail é de um administrador da plataforma para o bloqueio
 * escolher o rigor. `profiles.email` é cópia não autoritativa (ver a
 * migration de profiles): serve para isto e para avisar a pessoa, nunca
 * para autorizar. Sempre roda as duas consultas, exista a conta ou não,
 * para a resposta do login levar o mesmo tempo nos dois casos.
 */
export async function lookupAccount(email: string): Promise<AccountInfo> {
  try {
    const supabase = createSupabaseServiceRoleClient();
    const { data: profile, error: profileError } = await supabase.from("profiles").select("id").eq("email", email).maybeSingle();
    if (profileError) return failClosed(profileError.message);
    const userId = profile?.id ?? null;
    const { data: admin, error: adminError } = await supabase.from("platform_admins").select("role").eq("user_id", userId ?? NO_USER).maybeSingle();
    if (adminError) return failClosed(adminError.message, userId);
    return { role: admin ? "master" : "merchant", userId };
  } catch (cause) {
    return failClosed(cause instanceof Error ? cause.message : "unknown");
  }
}

/**
 * Consulta falhou: não dá para saber se a conta é de administrador, então vale a regra ESTRITA (a do master). Errar
 * para o lado do lojista abriria uma brecha justamente quando o banco está instável. O log não leva e-mail nem id.
 */
function failClosed(reason: string, userId: string | null = null): AccountInfo {
  Sentry.captureMessage("Bloqueio de login: consulta do tipo de conta falhou; aplicada a regra estrita.", { level: "error", extra: { reason } });
  return { role: "master", userId, strictFallback: true };
}
