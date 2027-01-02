import "server-only";

import * as Sentry from "@sentry/nextjs";

import { accountLockedEmail, masterLockedEmail } from "@/lib/email/templates/auth-notices";
import { sendAuthNotice } from "@/lib/email/send-auth-notice";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import type { LockoutRole } from "./policy";

export interface AccountLockedEvent {
  userId: string | null;
  role: LockoutRole;
  level: number;
  seconds: number;
}

/**
 * Tudo que acontece depois de um bloqueio, fora do caminho da resposta (o
 * chamador agenda com `after()`): registro, aviso ao dono da conta e, no
 * caso do master, aviso aos outros masters.
 *
 * O registro em `audit_logs` não existe ainda: a tabela só aceita escrita
 * por `private.log_audit()`, que nenhum cliente da aplicação alcança, e a
 * função pública que a chamaria é migration (supabase/migrations/20270102120000_k0_auth_lockout.sql,
 * `auth_lockout_record`). Enquanto isso o evento vai para o log estruturado
 * e para o Sentry, sem e-mail nem IP. Também não há sininho do master: a
 * tabela `notifications` aceita só `new_order` e exige loja, então o aviso
 * aos masters vai por e-mail (se houver RESEND_API_KEY).
 */
export async function notifyAccountLocked(event: AccountLockedEvent): Promise<void> {
  console.warn("[auth-lockout] conta bloqueada", { user: event.userId, role: event.role, level: event.level, seconds: event.seconds });
  Sentry.captureMessage("K0: conta bloqueada por tentativas de senha", {
    level: event.role === "master" ? "error" : "warning",
    extra: { role: event.role, level: event.level, seconds: event.seconds },
  });
  if (!event.userId) return;
  try {
    const supabase = createSupabaseServiceRoleClient();
    if (event.role === "master") {
      const { data: admins } = await supabase.from("platform_admins").select("user_id").neq("user_id", event.userId);
      const ids = (admins ?? []).map((row) => row.user_id);
      if (ids.length === 0) return;
      const { data: profiles } = await supabase.from("profiles").select("email").in("id", ids);
      await Promise.all((profiles ?? []).flatMap((row) => (row.email ? [sendAuthNotice(row.email, masterLockedEmail())] : [])));
      return;
    }
    const { data: profile } = await supabase.from("profiles").select("email").eq("id", event.userId).maybeSingle();
    if (profile?.email) await sendAuthNotice(profile.email, accountLockedEmail());
  } catch (cause) {
    Sentry.captureException(cause);
  }
}
