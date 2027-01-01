"use server";

import { after } from "next/server";
import { redirect } from "next/navigation";
import QRCode from "qrcode";

import { resolvePostLoginDestination } from "@/features/auth/post-login-destination";
import { getCurrentPlatformAdminIdentity } from "@/features/master/current-admin";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { createSupabaseServerClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { announceMfaChange } from "./notify";
import { consumeRecoveryCode, deleteRecoveryCodes, replaceRecoveryCodes } from "./recovery-store";
import { isMfaAvailable, masterMfaRequired, mfaSessionOf } from "./state";

export type MfaFormState = { status: "idle" | "error"; message?: string };
export const initialMfaFormState: MfaFormState = { status: "idle" };
export type EnrollStart = { status: "ok"; factorId: string; qr: { size: number; path: string }; secret: string } | { status: "error"; message: string };
export type EnrollDone = { status: "ok"; recoveryCodes: string[] } | { status: "error"; message: string };
export type CodesState = { status: "idle" } | { status: "error"; message: string } | { status: "ok"; recoveryCodes: string[] };
export type SimpleResult = { status: "ok" } | { status: "error"; message: string };

const SIGN_IN_AGAIN = "Sua sessão expirou. Entre novamente.";
const WRONG_CODE = "Código inválido. Confira o horário do celular e digite o código atual.";
const BAD_SHAPE = "Digite os 6 números do aplicativo autenticador.";
const UNAVAILABLE = "A verificação em duas etapas fica disponível depois da janela de manutenção.";
const TRY_LATER = "Muitas tentativas. Espere alguns minutos e tente de novo.";
const CODE_RE = /^\d{6}$/;
const cleanCode = (value: FormDataEntryValue | null) => (typeof value === "string" ? value.replace(/\s+/g, "") : "");

async function whoAmI() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  return { supabase, user, state: await mfaSessionOf(supabase, user) };
}

/** 10 tentativas de código por pessoa a cada 5 minutos (TOTP e recuperação somam); o limiter fora do ar nega. */
async function attemptsAllowed(userId: string): Promise<boolean> {
  const result = await checkRateLimit(`mfa:attempt:${userId}`, 300, 10);
  return Boolean(result?.allowed);
}

async function audit(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, action: string) {
  await supabase.rpc("record_mfa_event", { p_action: action });
}

/** QR desenhado por nós (o CSP não aceita imagem `data:` do Auth): um único <path> de quadradinhos, sem HTML solto. */
function qrPath(uri: string): { size: number; path: string } {
  const { size, data } = QRCode.create(uri, { errorCorrectionLevel: "M" }).modules;
  let path = "";
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) if (data[y * size + x]) path += `M${x} ${y}h1v1h-1z`;
  return { size, path };
}

export async function startEnrollAction(): Promise<EnrollStart> {
  const me = await whoAmI();
  if (!me) return { status: "error", message: SIGN_IN_AGAIN };
  if (!(await isMfaAvailable())) return { status: "error", message: UNAVAILABLE };
  if (me.state.hasVerifiedFactor) return { status: "error", message: "A verificação em duas etapas já está ativa." };
  const { data: listed } = await me.supabase.auth.mfa.listFactors();
  for (const factor of listed?.all ?? []) if (factor.factor_type === "totp" && factor.status === "unverified") await me.supabase.auth.mfa.unenroll({ factorId: factor.id });
  const { data, error } = await me.supabase.auth.mfa.enroll({ factorType: "totp", issuer: "Only Seller", friendlyName: `Aplicativo ${Date.now().toString(36)}` });
  if (error || !data) {
    const unsupported = (error as { code?: string } | null)?.code === "mfa_totp_enroll_not_enabled";
    return { status: "error", message: unsupported ? "Este ambiente ainda não aceita verificação em duas etapas." : "Não foi possível iniciar a ativação. Tente de novo." };
  }
  return { status: "ok", factorId: data.id, qr: qrPath(data.totp.uri), secret: data.totp.secret };
}

export async function confirmEnrollAction(factorId: string, rawCode: string): Promise<EnrollDone> {
  const me = await whoAmI();
  if (!me) return { status: "error", message: SIGN_IN_AGAIN };
  const code = rawCode.replace(/\s+/g, "");
  if (!CODE_RE.test(code)) return { status: "error", message: BAD_SHAPE };
  if (!(await attemptsAllowed(me.user.id))) return { status: "error", message: TRY_LATER };
  const { error } = await me.supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) return { status: "error", message: WRONG_CODE };
  const recoveryCodes = await replaceRecoveryCodes(me.user.id);
  if (!recoveryCodes) {
    // Sem os códigos de recuperação o 2FA seria uma armadilha (perdeu o aparelho, perdeu a conta): desfaz a ativação.
    await me.supabase.auth.mfa.unenroll({ factorId });
    return { status: "error", message: "Não foi possível gerar os códigos de recuperação. A ativação foi desfeita; tente de novo." };
  }
  await audit(me.supabase, "MFA_ENROLLED");
  after(() => announceMfaChange({ userId: me.user.id, email: me.user.email ?? null, kind: "enabled" }));
  return { status: "ok", recoveryCodes };
}

/** Tela de verificação depois da senha: o código do aplicativo sobe a sessão para aal2. */
export async function verifyCodeAction(_prev: MfaFormState, formData: FormData): Promise<MfaFormState> {
  const me = await whoAmI();
  if (!me) return { status: "error", message: SIGN_IN_AGAIN };
  if (!me.state.factorId) redirect(await resolvePostLoginDestination());
  const code = cleanCode(formData.get("code"));
  if (!CODE_RE.test(code)) return { status: "error", message: BAD_SHAPE };
  if (!(await attemptsAllowed(me.user.id))) return { status: "error", message: TRY_LATER };
  const { error } = await me.supabase.auth.mfa.challengeAndVerify({ factorId: me.state.factorId, code });
  if (error) return { status: "error", message: WRONG_CODE };
  redirect(await resolvePostLoginDestination());
}

/**
 * Perdeu o aparelho: um código de recuperação (uso único) remove o 2FA da conta e encerra as outras sessões; quem é
 * administrador precisa ativar de novo no próximo acesso, e os outros administradores são avisados.
 */
export async function redeemRecoveryCodeAction(_prev: MfaFormState, formData: FormData): Promise<MfaFormState> {
  const me = await whoAmI();
  if (!me) return { status: "error", message: SIGN_IN_AGAIN };
  if (!me.state.hasVerifiedFactor) redirect(await resolvePostLoginDestination());
  const typed = typeof formData.get("recovery") === "string" ? (formData.get("recovery") as string) : "";
  if (!(await attemptsAllowed(me.user.id))) return { status: "error", message: TRY_LATER };
  const consumed = await consumeRecoveryCode(me.user.id, typed);
  if (consumed === "error") return { status: "error", message: "Não foi possível conferir o código agora. Tente de novo." };
  if (consumed === "invalid") return { status: "error", message: "Código de recuperação inválido ou já usado." };

  const admin = createSupabaseServiceRoleClient();
  const { data: listed } = await admin.auth.admin.mfa.listFactors({ userId: me.user.id });
  for (const factor of listed?.factors ?? []) await admin.auth.admin.mfa.deleteFactor({ userId: me.user.id, id: factor.id });
  await deleteRecoveryCodes(me.user.id);
  await audit(me.supabase, "MFA_RECOVERY_USED");
  await me.supabase.auth.signOut({ scope: "others" });
  after(() => announceMfaChange({ userId: me.user.id, email: me.user.email ?? null, kind: "recovery_used" }));
  redirect(await resolvePostLoginDestination());
}

async function verifyFreshCode(me: NonNullable<Awaited<ReturnType<typeof whoAmI>>>, code: string): Promise<SimpleResult> {
  if (!me.state.factorId) return { status: "error", message: "A verificação em duas etapas não está ativa." };
  if (!CODE_RE.test(code)) return { status: "error", message: BAD_SHAPE };
  if (!(await attemptsAllowed(me.user.id))) return { status: "error", message: TRY_LATER };
  const { error } = await me.supabase.auth.mfa.challengeAndVerify({ factorId: me.state.factorId, code });
  return error ? { status: "error", message: WRONG_CODE } : { status: "ok" };
}

export async function regenerateRecoveryCodesAction(_prev: CodesState, formData: FormData): Promise<CodesState> {
  const me = await whoAmI();
  if (!me) return { status: "error", message: SIGN_IN_AGAIN };
  const checked = await verifyFreshCode(me, cleanCode(formData.get("code")));
  if (checked.status === "error") return checked;
  const recoveryCodes = await replaceRecoveryCodes(me.user.id);
  if (!recoveryCodes) return { status: "error", message: "Não foi possível gerar os códigos agora. Os anteriores continuam valendo." };
  await audit(me.supabase, "MFA_RECOVERY_REGENERATED");
  after(() => announceMfaChange({ userId: me.user.id, email: me.user.email ?? null, kind: "recovery_regenerated" }));
  return { status: "ok", recoveryCodes };
}

export async function disableMfaAction(_prev: MfaFormState, formData: FormData): Promise<MfaFormState> {
  const me = await whoAmI();
  if (!me) return { status: "error", message: SIGN_IN_AGAIN };
  if ((await getCurrentPlatformAdminIdentity()) && (await masterMfaRequired())) {
    return { status: "error", message: "A verificação em duas etapas é obrigatória para administradores." };
  }
  const checked = await verifyFreshCode(me, cleanCode(formData.get("code")));
  if (checked.status === "error") return checked;
  const { error } = await me.supabase.auth.mfa.unenroll({ factorId: me.state.factorId! });
  if (error) return { status: "error", message: "Não foi possível desativar agora. Tente de novo." };
  await deleteRecoveryCodes(me.user.id);
  await audit(me.supabase, "MFA_DISABLED");
  after(() => announceMfaChange({ userId: me.user.id, email: me.user.email ?? null, kind: "disabled" }));
  redirect("/painel/configuracoes/seguranca?2fa=desativado");
}

export async function signOutOthersAction(): Promise<SimpleResult> {
  const me = await whoAmI();
  if (!me) return { status: "error", message: SIGN_IN_AGAIN };
  const { error } = await me.supabase.auth.signOut({ scope: "others" });
  if (error) return { status: "error", message: "Não foi possível encerrar as outras sessões. Tente de novo." };
  await audit(me.supabase, "MFA_OTHERS_SIGNED_OUT");
  after(() => announceMfaChange({ userId: me.user.id, email: me.user.email ?? null, kind: "others_signed_out" }));
  return { status: "ok" };
}
