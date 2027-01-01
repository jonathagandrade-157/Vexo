"use server";

import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";

import { unlockAccountByEmail } from "@/features/auth/lockout";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentPlatformAdmin } from "./current-admin";

export interface UnlockAccessState {
  status: "success" | "error";
  message?: string;
}

const NOT_ALLOWED = "Apenas administradores MASTER podem desbloquear um acesso.";

/**
 * K0 — "Desbloquear" do master. Só MASTER (suporte vê o estado, não age); o
 * e-mail vem do servidor (dono da loja ou administrador escolhido), nunca do
 * navegador. O registro em `audit_logs` depende da função do SQL da janela
 * (`auth_lockout_record`); até lá fica no log estruturado e no Sentry, com
 * quem desbloqueou e qual conta (id, sem e-mail).
 */
async function unlock(target: { userId: string | null; email: string | null; scope: string }): Promise<UnlockAccessState> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { status: "error", message: "Acesso restrito à equipe Only Seller." };
  if (admin.role !== "MASTER") return { status: "error", message: NOT_ALLOWED };
  if (!target.email) return { status: "error", message: "Esta conta não tem e-mail cadastrado para desbloquear." };

  const ok = await unlockAccountByEmail(target.email);
  if (!ok) return { status: "error", message: "Não foi possível desbloquear agora. Tente novamente." };

  console.warn("[auth-lockout] desbloqueio pelo master", { by: admin.userId, account: target.userId, scope: target.scope });
  Sentry.captureMessage("K0: acesso desbloqueado pelo master", { level: "info", extra: { by: admin.userId, account: target.userId, scope: target.scope } });
  revalidatePath("/master/lojas");
  revalidatePath("/master/administradores");
  return { status: "success" };
}

/** Dono da loja: o e-mail sai do perfil do membro OWNER, lido com a sessão do master (RLS). */
export async function unlockTenantOwnerAction(tenantId: string): Promise<UnlockAccessState> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin || admin.role !== "MASTER") return { status: "error", message: admin ? NOT_ALLOWED : "Acesso restrito à equipe Only Seller." };

  const supabase = await createSupabaseServerClient();
  const { data: members } = await supabase.from("tenant_members").select("user_id, role:roles(key)").eq("tenant_id", tenantId);
  const owner = (members ?? []).find((member) => {
    const role = Array.isArray(member.role) ? member.role[0] : member.role;
    return role?.key === "OWNER";
  });
  if (!owner) return { status: "error", message: "Loja sem proprietário cadastrado." };
  const { data: profile } = await supabase.from("profiles").select("email").eq("id", owner.user_id).maybeSingle();
  revalidatePath(`/master/lojas/${tenantId}`);
  return unlock({ userId: owner.user_id, email: profile?.email ?? null, scope: "tenant_owner" });
}

/** Administrador da plataforma: o e-mail sai do perfil de quem consta em `platform_admins`. */
export async function unlockPlatformAdminAction(adminUserId: string): Promise<UnlockAccessState> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin || admin.role !== "MASTER") return { status: "error", message: admin ? NOT_ALLOWED : "Acesso restrito à equipe Only Seller." };

  const supabase = await createSupabaseServerClient();
  const { data: listed } = await supabase.from("platform_admins").select("user_id").eq("user_id", adminUserId).maybeSingle();
  if (!listed) return { status: "error", message: "Administrador não encontrado." };
  const { data: profile } = await supabase.from("profiles").select("email").eq("id", adminUserId).maybeSingle();
  return unlock({ userId: adminUserId, email: profile?.email ?? null, scope: "platform_admin" });
}
