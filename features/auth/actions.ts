"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { getPublicEnv, getServerEnv } from "@/lib/env";
import { LEGAL_VERSIONS } from "@/features/legal/versions";
import { hashDocument } from "@/lib/security/hash-identifier";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { resolvePostLoginDestination } from "./post-login-destination";
import { completeEnrollment } from "./enrollment";
import type { EnrollmentInput } from "./pending-signup";
import { clearSignupAccount, pendingSignupForUser, readSignupAccount, rememberPendingSignup, rememberSignupAccount } from "./pending-signup-cookie";
import {
  beginLockoutCheck,
  finishLockoutCheck,
  INVALID_CREDENTIALS_MESSAGE,
  LAST_ATTEMPT_MESSAGE,
  LOCKED_MESSAGE,
  LOCKOUT_UNAVAILABLE_MESSAGE,
} from "./lockout";
import { notifyAccountLocked } from "./lockout/notify";
import { announcePasswordChanged, unlockAfterPasswordChange } from "./recovery/after-change";
import {
  RECOVERY_BURNED_MESSAGE,
  RECOVERY_POLICY,
  RECOVERY_REQUESTED_MESSAGE,
  RECOVERY_UNAVAILABLE_MESSAGE,
  RECOVERY_WRONG_CODE_MESSAGE,
  recoveryWaitMessage,
} from "./recovery/policy";
import { consumeRecoveryCode, issueRecoveryCode } from "./recovery/service";
import { AUTH_RATE_LIMIT_MESSAGE, isAuthAttemptLimited } from "./rate-limit";
import { getClientIp } from "@/lib/security/rate-limit";
import { CAPTCHA_REQUIRED_MESSAGE, isCaptchaFailure, readCaptchaToken } from "@/lib/security/turnstile";
import {
  resetPasswordRequestSchema,
  resetWithCodeSchema,
  signInSchema,
  signUpAccountSchema,
  storeDetailsSchema,
  updatePasswordSchema,
  type ResetPasswordRequestState,
  type ResetWithCodeInput,
  type ResetWithCodeState,
  type SignInActionState,
  type SignInInput,
  type SignUpActionState,
  type SignUpInput,
  type UpdatePasswordActionState,
  type UpdatePasswordInput,
} from "./schema";


/**
 * Full signup flow (architecture §13, §24 Etapa 3; split in two steps since
 * JON-222 visual 4 — signUpAction then completeSignupAction):
 *
 *   1. validate input (Zod, allowlist — architecture §10/§18)
 *   2. create the Supabase Auth account
 *   3. enrich the profile (full name, phone, cpf_hash — never plaintext)
 *   4. create the tenant (public.create_tenant, Etapa 2, untouched)
 *   5. claim the trial (public.start_trial_for_tenant, Etapa 3) — this is
 *      where eligibility is actually enforced, in the database, not here
 *
 * Eligibility is checked server-side inside start_trial_for_tenant AFTER
 * signup (not before) so this route never needs an `anon`-callable
 * "is this document eligible" RPC, which would itself be a probing
 * surface (architecture §25.1 reasoning applied to a new case — see
 * docs/architecture/etapa-3-auth-trial.md).
 */
async function submitEnrollment(input: EnrollmentInput): Promise<SignUpActionState> {
  const result = await completeEnrollment(input);
  if (result.status === "complete") redirect(result.destination);
  return result;
}

function fieldErrorsOf(issues: readonly { path: PropertyKey[]; message: string }[]): SignUpActionState["fieldErrors"] {
  const fieldErrors: SignUpActionState["fieldErrors"] = {};
  for (const issue of issues) fieldErrors[issue.path[0] as keyof SignUpInput] ??= issue.message;
  return fieldErrors;
}

const typed = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value.slice(0, 160) : "";
};
/** O aceite marcado volta marcado num erro (o React limpa o formulário depois da action). */
const termsEcho = (formData: FormData) => (formData.get("acceptTerms") === "on" ? { acceptTerms: "on" } : {});

/**
 * JON-222 visual 4 (item B) — etapa 1 do cadastro: só a conta. E-mail, senha,
 * aceite dos termos e anti-robô conferidos aqui, no servidor, antes de
 * qualquer chamada ao Auth. Depois de criada, a etapa 2 (dados da loja)
 * abre em /cadastro — com sessão (e-mail já confirmado) ou, sem sessão, pela
 * prova selada desta conta. Quem para aqui retoma: entrando na conta, ou
 * pelo link de confirmação, /cadastro abre direto na etapa 2.
 */
export async function signUpAction(
  _prevState: SignUpActionState,
  formData: FormData,
): Promise<SignUpActionState> {
  const values = { email: typed(formData, "email"), ...termsEcho(formData) };
  const parsed = signUpAccountSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    acceptTerms: formData.get("acceptTerms"),
  });

  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error.issues), message: "Verifique os campos destacados.", values };
  }

  const { email, password } = parsed.data;
  const captcha = readCaptchaToken(formData);
  if (!captcha.ok) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE, values };
  if (await isAuthAttemptLimited("sign_up", email)) return { status: "error", message: AUTH_RATE_LIMIT_MESSAGE, values };

  const supabase = await createSupabaseServerClient();

  const { data: signUpData, error: signUpError } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: `${getPublicEnv().NEXT_PUBLIC_SITE_URL}/auth/confirm?purpose=signup`,
      ...(captcha.captchaToken ? { captchaToken: captcha.captchaToken } : {}),
    },
  });

  if (signUpError || !signUpData.user) {
    if (isCaptchaFailure(signUpError)) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE, values };
    if (signUpError?.code === "user_already_exists") {
      return {
        status: "error",
        message: "Este e-mail já está cadastrado. Tente entrar na sua conta.",
        values,
      };
    }
    return {
      status: "error",
      message: "Não foi possível criar sua conta. Tente novamente em instantes.",
      values,
    };
  }

  await rememberSignupAccount(signUpData.user.id);
  redirect("/cadastro");
}

/**
 * Etapa 2: dados da loja (nome, loja, telefone, CPF/CNPJ). O teste grátis
 * por documento continua decidido no banco (completeEnrollment →
 * start_trial_for_tenant); o documento só sai daqui como HMAC.
 *
 * - Com sessão e e-mail confirmado: conclui agora. O aceite vem da prova
 *   da etapa 1 desta mesma conta ou, sem ela, do formulário.
 * - Sem sessão (o e-mail ainda vai ser confirmado), com a prova da etapa 1:
 *   guarda os dados no envelope selado e manda confirmar; o link conclui.
 */
export async function completeSignupAction(_prevState: SignUpActionState, formData: FormData): Promise<SignUpActionState> {
  const values = {
    storeName: typed(formData, "storeName"),
    fullName: typed(formData, "fullName"),
    phone: typed(formData, "phone"),
    document: typed(formData, "document"),
    ...termsEcho(formData),
  };
  const parsed = storeDetailsSchema.safeParse({ ...values, acceptTerms: formData.get("acceptTerms") ?? undefined });
  if (!parsed.success) {
    return { status: "error", fieldErrors: fieldErrorsOf(parsed.error.issues), message: "Verifique os campos destacados.", values };
  }
  const account = await readSignupAccount();
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  const details = {
    storeName: parsed.data.storeName,
    fullName: parsed.data.fullName,
    phone: parsed.data.phone,
    documentHash: hashDocument(parsed.data.document, getServerEnv().TRIAL_HASH_SECRET),
  };

  if (user?.email_confirmed_at) {
    if (account?.userId !== user.id && parsed.data.acceptTerms !== "on") {
      return {
        status: "error",
        fieldErrors: { acceptTerms: "É necessário aceitar os termos para continuar." },
        message: "Verifique os campos destacados.",
        values,
      };
    }
    // Aceite da etapa 1 desta conta (hora da prova) ou, sem ela, o do formulário agora.
    const terms =
      account?.userId === user.id
        ? { termsAcceptedAt: account.termsAcceptedAt, termsSource: "signup_account" as const, termsVersions: account.termsVersions }
        : { termsAcceptedAt: Date.now(), termsSource: "store_details_form" as const, termsVersions: { ...LEGAL_VERSIONS } };
    const result = await completeEnrollment({ ...details, ...terms, userId: user.id });
    if (result.status === "complete") {
      await clearSignupAccount();
      redirect(result.destination);
    }
    return { ...result, values };
  }

  if (!user && account) {
    await rememberPendingSignup({
      ...details,
      userId: account.userId,
      termsAcceptedAt: account.termsAcceptedAt,
      termsSource: "signup_account",
      termsVersions: account.termsVersions,
    });
    redirect("/confirmar-email");
  }
  return { status: "error", message: "Entre na conta com o e-mail confirmado para continuar.", values };
}

export async function finishPendingSignupAction(_prevState: SignUpActionState, _formData: FormData): Promise<SignUpActionState> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  const input = user?.email_confirmed_at ? await pendingSignupForUser(user.id) : null;
  if (!input) return { status: "error", message: "Entre na conta e preencha novamente os dados da loja para concluir o cadastro." };
  return submitEnrollment(input);
}

export async function resendConfirmationAction(_prevState: ResetPasswordRequestState, formData: FormData): Promise<ResetPasswordRequestState> {
  const parsed = resetPasswordRequestSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) return { status: "error", message: "Informe um e-mail válido." };
  const captcha = readCaptchaToken(formData);
  if (!captcha.ok) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE };
  if (await isAuthAttemptLimited("resend_confirmation", parsed.data.email)) return { status: "error", message: AUTH_RATE_LIMIT_MESSAGE };
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.resend({ type: "signup", email: parsed.data.email,
    options: {
      emailRedirectTo: `${getPublicEnv().NEXT_PUBLIC_SITE_URL}/auth/confirm?purpose=signup`,
      ...(captcha.captchaToken ? { captchaToken: captcha.captchaToken } : {}),
    } });
  // A recusa do CAPTCHA não depende da conta, então avisar não revela se o e-mail existe.
  if (isCaptchaFailure(error)) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE };
  return { status: "success", message: "Se houver uma confirmação pendente para este e-mail, você receberá um novo link." };
}

export async function signInAction(
  _prevState: SignInActionState,
  formData: FormData,
): Promise<SignInActionState> {
  const parsed = signInSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });

  if (!parsed.success) {
    const fieldErrors: SignInActionState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof SignInInput;
      fieldErrors[key] ??= issue.message;
    }
    return { status: "error", fieldErrors };
  }

  const captcha = readCaptchaToken(formData);
  if (!captcha.ok) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE };

  // K0 — bloqueio por senhas erradas. Conta a tentativa antes de conferir a
  // senha; o acerto zera. A mensagem é a mesma exista a conta ou não.
  const begun = await beginLockoutCheck({ email: parsed.data.email, ip: getClientIp(await headers()) });
  if (begun.kind === "blocked") return { status: "error", message: LOCKED_MESSAGE, locked: true, challenge: true };
  if (begun.kind === "unavailable") return { status: "error", message: LOCKOUT_UNAVAILABLE_MESSAGE };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    ...parsed.data,
    ...(captcha.captchaToken ? { options: { captchaToken: captcha.captchaToken } } : {}),
  });

  if (error) {
    if (isCaptchaFailure(error)) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE, challenge: true };
    // Deliberately generic — never confirm/deny whether the email exists.
    const outcome = await finishLockoutCheck(begun, false);
    if (outcome.locked) {
      after(() => notifyAccountLocked({ userId: begun.userId, role: begun.noticeRole, ...outcome.locked! }));
      return { status: "error", message: LOCKED_MESSAGE, locked: true, challenge: true };
    }
    return { status: "error", message: outcome.lastAttempt ? LAST_ATTEMPT_MESSAGE : INVALID_CREDENTIALS_MESSAGE, challenge: true };
  }
  await finishLockoutCheck(begun, true);

  // Etapa 19 — destino automático pós-login (MASTER/SUPPORT_AGENT →
  // /master, sem tenant → /cadastro, onboarding pendente do OWNER →
  // /onboarding, senão /painel), em vez de sempre "/". Ver
  // resolvePostLoginDestination para a decisão completa.
  const { data: { user } } = await supabase.auth.getUser();
  const pending = user?.email_confirmed_at ? await pendingSignupForUser(user.id) : null;
  if (pending) {
    await submitEnrollment(pending);
    redirect("/cadastro?notice=enrollment_retry");
  }
  redirect(await resolvePostLoginDestination());
}

/**
 * K0 — pede o código de 6 dígitos de recuperação por e-mail, sem revelar se a
 * conta existe: a resposta, a espera de 60 s e o limite valem igual para
 * qualquer e-mail. O link do mesmo e-mail continua valendo como alternativa
 * (callback /auth/confirm antes de abrir o formulário).
 */
export async function resetPasswordRequestAction(
  _prevState: ResetPasswordRequestState,
  formData: FormData,
): Promise<ResetPasswordRequestState> {
  const parsed = resetPasswordRequestSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { status: "error", message: "Informe um e-mail válido." };
  }

  const captcha = readCaptchaToken(formData);
  if (!captcha.ok) return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE, email: parsed.data.email };

  const result = await issueRecoveryCode({ email: parsed.data.email, ...(captcha.captchaToken ? { captchaToken: captcha.captchaToken } : {}) });
  const email = parsed.data.email;
  switch (result.status) {
    case "captcha":
      return { status: "error", message: CAPTCHA_REQUIRED_MESSAGE, email };
    case "limited":
      return { status: "error", message: AUTH_RATE_LIMIT_MESSAGE, email };
    case "wait":
      // A espera vale para qualquer e-mail que já pediu (exista conta ou não), então dizer quanto falta não revela nada.
      return { status: "error", message: recoveryWaitMessage(result.seconds), email, waitSeconds: result.seconds };
    case "unavailable":
      return { status: "error", message: RECOVERY_UNAVAILABLE_MESSAGE, email };
    default:
      return { status: "success", message: RECOVERY_REQUESTED_MESSAGE, email, waitSeconds: RECOVERY_POLICY.resendWaitSeconds };
  }
}

/**
 * K0 — segunda tela: código de 6 dígitos + nova senha. Confere o código
 * (3 erros invalidam), troca a senha, desbloqueia a conta, encerra todas as
 * sessões e avisa por e-mail. A mensagem de erro é a mesma exista a conta ou
 * não; o código só vale uma vez.
 */
export async function resetPasswordWithCodeAction(
  _prevState: ResetWithCodeState,
  formData: FormData,
): Promise<ResetWithCodeState> {
  const parsed = resetWithCodeSchema.safeParse({
    email: formData.get("email"),
    code: formData.get("code"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });
  if (!parsed.success) {
    const fieldErrors: ResetWithCodeState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path[0] as keyof ResetWithCodeInput] ??= issue.message;
    return { status: "error", fieldErrors, message: "Verifique os campos destacados." };
  }

  const { email, code, password } = parsed.data;
  const consumed = await consumeRecoveryCode({ email, token: code });
  if (consumed.status === "unavailable") return { status: "error", message: RECOVERY_UNAVAILABLE_MESSAGE };
  if (consumed.status === "burned") return { status: "error", message: RECOVERY_BURNED_MESSAGE, burned: true };
  if (consumed.status === "wrong") return { status: "error", message: RECOVERY_WRONG_CODE_MESSAGE };

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    // O código já foi usado: encerra a sessão de recuperação e pede outro, em vez de deixá-la aberta.
    await supabase.auth.signOut({ scope: "global" });
    return {
      status: "error",
      burned: true,
      message:
        error.code === "same_password"
          ? "A nova senha precisa ser diferente da atual. Peça um novo código e escolha outra senha."
          : "Não foi possível atualizar sua senha. Peça um novo código e tente novamente.",
    };
  }

  await supabase.rpc("accept_tenant_invite");
  await unlockAfterPasswordChange(email);
  await supabase.auth.signOut({ scope: "global" });
  after(() => announcePasswordChanged({ userId: consumed.userId, email, via: "code" }));
  return { status: "success", message: "Senha atualizada. Entre novamente com a nova senha." };
}

/** Changes only the verified session user's password, then signs out.
 * New links arrive through /auth/confirm; legacy implicit invite links
 * remain supported by the browser initializer on /redefinir-senha. */
export async function updatePasswordAction(
  _prevState: UpdatePasswordActionState,
  formData: FormData,
): Promise<UpdatePasswordActionState> {
  const parsed = updatePasswordSchema.safeParse({
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });

  if (!parsed.success) {
    const fieldErrors: UpdatePasswordActionState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] as keyof UpdatePasswordInput;
      fieldErrors[key] ??= issue.message;
    }
    return { status: "error", fieldErrors, message: "Verifique os campos destacados." };
  }

  const supabase = await createSupabaseServerClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return {
      status: "error",
      message: "Este link de redefinição expirou ou já foi utilizado. Solicite um novo link.",
    };
  }

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) {
    // Nunca repassa error.message bruto do Supabase (arquitetura: nenhum
    // detalhe interno ao usuário) — mesma postura defensiva de signInAction.
    return {
      status: "error",
      message: "Não foi possível atualizar sua senha. Tente novamente.",
    };
  }

  // D18.3 — mesma página/Action também é o destino do link de CONVITE de
  // equipe (`inviteTeamMemberAction`, `supabase.auth.admin.inviteUserByEmail`
  // com `redirectTo` apontando para cá): o link de convite do Supabase Auth
  // estabelece sessão por fragmento de URL exatamente como o de recovery
  // (por isso `UpdatePasswordForm` já escuta tanto `PASSWORD_RECOVERY`
  // quanto `SIGNED_IN`), então este é o único ponto que precisa saber a
  // diferença. `accept_tenant_invite()` (RPC, 20260817220105) só transiciona
  // linha(s) `tenant_members` já 'invited' do PRÓPRIO usuário (auth.uid()
  // interno) para 'active' — no-op silencioso e seguro para o fluxo comum
  // de "esqueci minha senha", que nunca tem nenhuma linha 'invited'.
  await supabase.rpc("accept_tenant_invite");

  // K0: a nova senha desbloqueia a conta, e todas as sessões abertas (as outras também) terminam.
  await unlockAfterPasswordChange(user.email);
  await supabase.auth.signOut({ scope: "global" });
  after(() => announcePasswordChanged({ userId: user.id, email: user.email, via: "link" }));

  return {
    status: "success",
    message: "Senha atualizada com sucesso. Entre novamente com sua nova senha.",
  };
}
