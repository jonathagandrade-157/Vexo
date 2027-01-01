import "server-only";

import * as Sentry from "@sentry/nextjs";

import { unlockAccountByEmail } from "@/features/auth/lockout";
import { sendAuthNotice } from "@/lib/email/send-auth-notice";
import { passwordChangedEmail } from "@/lib/email/templates/auth-notices";

/**
 * Tudo que vale depois de a senha mudar (por código, por link ou logado):
 * desbloqueia a conta do bloqueio por senha errada e zera a contagem. O
 * encerramento das sessões é feito por quem chama, com o cliente da
 * requisição (`signOut({ scope: "global" })`). Nunca lança.
 */
export async function unlockAfterPasswordChange(email: string | null | undefined): Promise<void> {
  if (!email) return;
  try {
    await unlockAccountByEmail(email);
  } catch (cause) {
    Sentry.captureException(cause);
  }
}

/** Aviso "sua senha foi alterada" + registro do evento (id da conta, sem e-mail). Chamar dentro de `after()`. */
export async function announcePasswordChanged(input: { userId: string; email: string | null | undefined; via: "code" | "link" | "logged_in" }): Promise<void> {
  console.warn("[auth-password] senha alterada", { user: input.userId, via: input.via });
  Sentry.captureMessage("K0: senha alterada", { level: "info", extra: { via: input.via } });
  if (input.email) await sendAuthNotice(input.email, passwordChangedEmail());
}
