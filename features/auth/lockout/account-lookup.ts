import "server-only";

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
    const { data: profile } = await supabase.from("profiles").select("id").eq("email", email).maybeSingle();
    const userId = profile?.id ?? null;
    const { data: admin } = await supabase.from("platform_admins").select("role").eq("user_id", userId ?? NO_USER).maybeSingle();
    return { role: admin ? "master" : "merchant", userId };
  } catch {
    return { role: "merchant", userId: null };
  }
}
