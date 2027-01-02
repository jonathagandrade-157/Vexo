import "server-only";

import * as Sentry from "@sentry/nextjs";
import { Resend } from "resend";

import { storeSender } from "@/lib/email/sender";
import { buildBuyerLoginCodeEmail } from "@/lib/email/templates/buyer-login-code";

/**
 * Envia o código. Só é chamado com RESEND_API_KEY e EMAIL_FROM presentes
 * (isBuyerOrdersEnabled): nunca cai no remetente de teste. Nenhum e-mail
 * nem código vai para log ou para o Sentry: só o nome do erro do Resend.
 */
export async function sendBuyerLoginCode(input: { to: string; storeName: string; code: string; minutes: number; tenantId: string }): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) return false;
  const { subject, html, text } = buildBuyerLoginCodeEmail(input);
  try {
    const { error } = await new Resend(apiKey).emails.send({ from: storeSender(from, input.storeName), to: input.to, subject, html, text });
    if (error) {
      Sentry.captureMessage("Meus pedidos: o Resend recusou o e-mail do código.", { level: "error", extra: { tenantId: input.tenantId, error: error.name } });
      return false;
    }
    return true;
  } catch (cause) {
    Sentry.captureMessage("Meus pedidos: falha ao chamar o Resend.", { level: "error", extra: { tenantId: input.tenantId, error: cause instanceof Error ? cause.name : "unknown" } });
    return false;
  }
}
