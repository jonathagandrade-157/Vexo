import "server-only";

import * as Sentry from "@sentry/nextjs";
import { Resend } from "resend";

import { getEmailEnv } from "@/lib/env";
import type { AuthNoticeEmail } from "./templates/auth-notices";

/**
 * Envia um aviso de segurança. Sem `RESEND_API_KEY` não há e-mail e a
 * função devolve `false` sem erro (estado esperado fora de produção); o
 * registro do evento continua existindo por outro caminho. Nunca lança.
 */
export async function sendAuthNotice(to: string, email: AuthNoticeEmail): Promise<boolean> {
  let env: ReturnType<typeof getEmailEnv>;
  try {
    env = getEmailEnv();
  } catch {
    return false;
  }
  try {
    const from = env.EMAIL_FROM.replace(/^(?:"VEXO"|VEXO)\s*(?=<)/i, "Only Seller ");
    const { error } = await new Resend(env.RESEND_API_KEY).emails.send({ from, to, subject: email.subject, html: email.html });
    if (error) {
      Sentry.captureException(new Error(`Resend: falha ao enviar aviso de segurança (${error.name})`));
      return false;
    }
    return true;
  } catch (cause) {
    Sentry.captureException(cause);
    return false;
  }
}
