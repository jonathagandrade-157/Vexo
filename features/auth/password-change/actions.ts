"use server";

import { after } from "next/server";
import { headers } from "next/headers";

import { AUTH_RATE_LIMIT_MESSAGE } from "@/features/auth/rate-limit";
import { beginLockoutCheck, finishLockoutCheck, LAST_ATTEMPT_MESSAGE, LOCKED_MESSAGE, LOCKOUT_UNAVAILABLE_MESSAGE } from "@/features/auth/lockout";
import { notifyAccountLocked } from "@/features/auth/lockout/notify";
import { announcePasswordChanged, unlockAfterPasswordChange } from "@/features/auth/recovery/after-change";
import {
  RECOVERY_BURNED_MESSAGE,
  RECOVERY_POLICY,
  RECOVERY_UNAVAILABLE_MESSAGE,
  RECOVERY_WRONG_CODE_MESSAGE,
  recoveryWaitMessage,
} from "@/features/auth/recovery/policy";
import { consumeRecoveryCode, issueRecoveryCode } from "@/features/auth/recovery/service";
import {
  changePasswordSchema,
  changePasswordWithCodeSchema,
  type ChangePasswordState,
} from "@/features/auth/schema";
import { getClientIp } from "@/lib/security/rate-limit";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaFailure, readCaptchaToken } from "@/lib/security/turnstile";
import { createSupabasePublicClient, createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * K0 — trocar a senha com a sessão aberta (lojista e master usam a mesma
 * ação; o master só muda a página). Exige a senha atual OU um código enviado
 * ao e-mail da própria conta; a identidade é SEMPRE a da sessão, nunca algo
 * vindo do formulário. Depois: as outras sessões encerram, o dono recebe o
 * aviso e, se for administrador, os outros administradores também.
 */
const SESSION_EXPIRED = "Sua sessão expirou. Entre novamente para trocar a senha.";
const SAME_PASSWORD = "A nova senha precisa ser diferente da atual.";
const UPDATE_FAILED = "Não foi possível atualizar sua senha agora. Tente novamente.";

function fieldErrorsOf(error: { issues: { path: PropertyKey[]; message: string }[] }): NonNullable<ChangePasswordState["fieldErrors"]> {
  const out: NonNullable<ChangePasswordState["fieldErrors"]> = {};
  for (const issue of error.issues) out[issue.path[0] as keyof typeof out] ??= issue.message;
  return out;
}

async function sessionUser() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user: user?.email ? { id: user.id, email: user.email } : null };
}

/** Troca a senha da sessão e fecha as outras; o chamador já provou quem é (senha atual ou código). */
async function applyNewPassword(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  user: { id: string; email: string },
  password: string,
  via: "logged_in_password" | "logged_in_code",
): Promise<ChangePasswordState> {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    return { status: "error", message: error.code === "same_password" ? SAME_PASSWORD : UPDATE_FAILED, fieldErrors: error.code === "same_password" ? { password: SAME_PASSWORD } : undefined };
  }
  await unlockAfterPasswordChange(user.email);
  await supabase.auth.signOut({ scope: "others" });
  after(() => announcePasswordChanged({ userId: user.id, email: user.email, via }));
  return { status: "success", message: "Senha alterada. As outras sessões foram encerradas e enviamos um aviso para o seu e-mail." };
}

export async function changePasswordWithCurrentAction(_prev: ChangePasswordState, formData: FormData): Promise<ChangePasswordState> {
  const parsed = changePasswordSchema.safeParse({
    currentPassword: formData.get("currentPassword"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });
  if (!parsed.success) return { status: "error", message: "Verifique os campos destacados.", fieldErrors: fieldErrorsOf(parsed.error) };

  const captcha = readCaptchaToken(formData);
  if (!captcha.ok) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE };

  const { supabase, user } = await sessionUser();
  if (!user) return { status: "error", message: SESSION_EXPIRED };

  // A conferência da senha atual conta como tentativa de login: a mesma regra de bloqueio vale aqui.
  const begun = await beginLockoutCheck({ email: user.email, ip: getClientIp(await headers()) });
  if (begun.kind === "blocked") return { status: "error", message: LOCKED_MESSAGE };
  if (begun.kind === "unavailable") return { status: "error", message: LOCKOUT_UNAVAILABLE_MESSAGE };

  // Cliente sem cookies: conferir a senha não pode mexer na sessão aberta.
  const { error } = await createSupabasePublicClient().auth.signInWithPassword({
    email: user.email,
    password: parsed.data.currentPassword,
    ...(captcha.captchaToken ? { options: { captchaToken: captcha.captchaToken } } : {}),
  });
  if (error) {
    // Como no login: a recusa do desafio mantém a tentativa contada (nunca zera a contagem).
    if (isCaptchaFailure(error)) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE };
    const outcome = await finishLockoutCheck(begun, false);
    if (outcome.locked) {
      after(() => notifyAccountLocked({ userId: begun.userId, role: begun.noticeRole, level: outcome.locked!.level, seconds: outcome.locked!.seconds }));
      return { status: "error", message: LOCKED_MESSAGE };
    }
    const message = outcome.lastAttempt ? LAST_ATTEMPT_MESSAGE.replace("E-mail ou senha inválidos.", "Senha atual incorreta.") : "Senha atual incorreta.";
    return { status: "error", message, fieldErrors: { currentPassword: "Senha atual incorreta." } };
  }
  await finishLockoutCheck(begun, true);

  return applyNewPassword(supabase, user, parsed.data.password, "logged_in_password");
}

/** Envia o código de 6 dígitos para o e-mail DA SESSÃO (nada vem do formulário além do desafio anti-robô). */
export async function requestChangeCodeAction(_prev: ChangePasswordState, formData: FormData): Promise<ChangePasswordState> {
  const captcha = readCaptchaToken(formData);
  if (!captcha.ok) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE };

  const { user } = await sessionUser();
  if (!user) return { status: "error", message: SESSION_EXPIRED };

  const result = await issueRecoveryCode({ email: user.email, ...(captcha.captchaToken ? { captchaToken: captcha.captchaToken } : {}) });
  switch (result.status) {
    case "sent":
      return { status: "success", codeSent: true, waitSeconds: RECOVERY_POLICY.resendWaitSeconds, message: "Enviamos um código de 6 dígitos para o seu e-mail. Ele vale por 10 minutos." };
    case "wait":
      return { status: "error", waitSeconds: result.seconds, codeSent: true, message: recoveryWaitMessage(result.seconds) };
    case "limited":
      return { status: "error", message: AUTH_RATE_LIMIT_MESSAGE };
    case "captcha":
      return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE };
    default:
      return { status: "error", message: RECOVERY_UNAVAILABLE_MESSAGE };
  }
}

export async function changePasswordWithCodeAction(_prev: ChangePasswordState, formData: FormData): Promise<ChangePasswordState> {
  const parsed = changePasswordWithCodeSchema.safeParse({
    code: formData.get("code"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });
  if (!parsed.success) return { status: "error", message: "Verifique os campos destacados.", fieldErrors: fieldErrorsOf(parsed.error), codeSent: true };

  const { supabase, user } = await sessionUser();
  if (!user) return { status: "error", message: SESSION_EXPIRED };

  const consumed = await consumeRecoveryCode({ email: user.email, token: parsed.data.code });
  if (consumed.status === "unavailable") return { status: "error", message: RECOVERY_UNAVAILABLE_MESSAGE, codeSent: true };
  if (consumed.status === "burned") return { status: "error", message: RECOVERY_BURNED_MESSAGE };
  if (consumed.status === "wrong") return { status: "error", message: RECOVERY_WRONG_CODE_MESSAGE, codeSent: true };
  // O código abre uma sessão de recuperação do dono do e-mail; só segue se for a própria conta da sessão.
  if (consumed.userId !== user.id) return { status: "error", message: RECOVERY_WRONG_CODE_MESSAGE, codeSent: true };

  return applyNewPassword(supabase, user, parsed.data.password, "logged_in_code");
}
