import "server-only";

import { getPublicEnv } from "@/lib/env";
import { isCaptchaFailure } from "@/lib/security/turnstile";
import { createSupabasePublicClient, createSupabaseServerClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { authEmailKey, isAuthAttemptLimited } from "../rate-limit";
import { clearCodeAttempts, countCodeAttempt, markCodeBurned, markCodeIssued, resendWaitRemaining } from "./guard";
import { RECOVERY_POLICY } from "./policy";

export type IssueCodeResult =
  | { status: "sent" }
  | { status: "wait"; seconds: number }
  | { status: "limited" }
  | { status: "captcha" }
  | { status: "unavailable" };

/**
 * Pede o código de 6 dígitos. Não diz se a conta existe: a espera e o limite
 * valem para qualquer e-mail, e o Auth devolve sucesso também sem conta.
 * `stateless` usa um cliente sem cookies (pedido feito pelo master em nome
 * de outra pessoa não pode deixar nada no navegador dele).
 */
export async function issueRecoveryCode(input: { email: string; captchaToken?: string; stateless?: boolean }): Promise<IssueCodeResult> {
  const emailKey = authEmailKey(input.email);
  const waiting = await resendWaitRemaining(emailKey);
  if (waiting === null) return { status: "unavailable" };
  if (waiting > 0) return { status: "wait", seconds: waiting };
  if (await isAuthAttemptLimited("password_reset", input.email)) return { status: "limited" };

  const supabase = input.stateless ? createSupabasePublicClient() : await createSupabaseServerClient();
  const { error } = await supabase.auth.resetPasswordForEmail(input.email, {
    redirectTo: `${getPublicEnv().NEXT_PUBLIC_SITE_URL}/auth/confirm?purpose=recovery`,
    ...(input.captchaToken ? { captchaToken: input.captchaToken } : {}),
  });
  // A recusa do CAPTCHA não depende da conta, então avisar não revela se o e-mail existe.
  if (isCaptchaFailure(error)) return { status: "captcha" };

  await markCodeIssued(emailKey);
  return { status: "sent" };
}

export type ConsumeCodeResult =
  | { status: "ok"; userId: string }
  | { status: "wrong" }
  | { status: "burned" }
  | { status: "unavailable" };

/**
 * Confere o código (`verifyOtp`), que abre uma sessão de recuperação. O
 * palpite é contado antes; no 3º errado o código é invalidado no Auth com um
 * `generateLink` (gera outro e descarta o valor, sem mandar e-mail), então
 * nem o código certo vale mais.
 */
export async function consumeRecoveryCode(input: { email: string; token: string }): Promise<ConsumeCodeResult> {
  const emailKey = authEmailKey(input.email);
  const attempt = await countCodeAttempt(emailKey);
  if (!attempt) return { status: "unavailable" };
  if (attempt.burned) return { status: "burned" };

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.verifyOtp({ email: input.email, token: input.token, type: "recovery" });
  if (error || !data.user) {
    if (attempt.count >= RECOVERY_POLICY.maxWrongCodes) {
      try {
        await createSupabaseServiceRoleClient().auth.admin.generateLink({ type: "recovery", email: input.email });
      } catch {
        // Sem conta (ou Auth fora): não há código a invalidar. O contador já nega os próximos palpites.
      }
      await markCodeBurned(emailKey);
      return { status: "burned" };
    }
    return { status: "wrong" };
  }
  await clearCodeAttempts(emailKey);
  return { status: "ok", userId: data.user.id };
}
