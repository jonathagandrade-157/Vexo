import "server-only";

import * as Sentry from "@sentry/nextjs";

import { sendAuthNotice } from "@/lib/email/send-auth-notice";
import { masterMfaChangedEmail, mfaNoticeEmail, type MfaNoticeKind } from "@/lib/email/templates/auth-notices";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

/** Aviso à própria pessoa; se for administrador e o evento enfraquece a conta (desativar/recuperar), os outros também. Nunca lança. */
export async function announceMfaChange(input: { userId: string; email: string | null; kind: MfaNoticeKind }): Promise<void> {
  console.warn("[auth-mfa] mudança no 2FA", { user: input.userId, kind: input.kind });
  try {
    if (input.email) await sendAuthNotice(input.email, mfaNoticeEmail(input.kind));
    if (input.kind !== "disabled" && input.kind !== "recovery_used") return;
    const supabase = createSupabaseServiceRoleClient();
    const { data: self } = await supabase.from("platform_admins").select("user_id").eq("user_id", input.userId).maybeSingle();
    if (!self) return;
    const { data: admins } = await supabase.from("platform_admins").select("user_id").neq("user_id", input.userId);
    const ids = (admins ?? []).map((row) => row.user_id);
    if (ids.length === 0) return;
    const { data: profiles } = await supabase.from("profiles").select("email").in("id", ids);
    await Promise.all((profiles ?? []).flatMap((row) => (row.email ? [sendAuthNotice(row.email, masterMfaChangedEmail())] : [])));
  } catch (cause) {
    Sentry.captureException(cause);
  }
}
