import "server-only";

import { cache } from "react";
import { cookies } from "next/headers";
import type { SupabaseClient, User } from "@supabase/supabase-js";

import { createSupabaseServerClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { decideMfaGate, type MfaAudience, type MfaGate } from "./gate";

/** Só o laboratório descartável (CI + Supabase local, mesma trava das imagens em next.config.ts) aceita o cookie de teste. */
export const LAB_MFA_COOKIE = "os_e2e_mfa";

function isDisposableLab(): boolean {
  return (
    process.env.CI === "true" &&
    process.env.E2E_ISOLATED_SUPABASE === "1" &&
    /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "")
  );
}

/**
 * Todo master precisa ter 2FA? `MFA_MASTER_REQUIRED=1` no ambiente (o dono liga depois de habilitar o MFA no projeto do
 * Supabase, JON-235). Sem a variável, o master entra com aviso. No laboratório descartável, o e2e liga pelo cookie
 * `os_e2e_mfa=on` só nos testes do 2FA: os demais testes do master seguem sem ele.
 */
export async function masterMfaRequired(): Promise<boolean> {
  if (process.env.MFA_MASTER_REQUIRED === "1") return true;
  if (!isDisposableLab()) return false;
  return (await cookies()).get(LAB_MFA_COOKIE)?.value === "on";
}

/** `aal` do access token. O token é o mesmo que `getUser()` acabou de validar no servidor de autenticação. */
export function assuranceLevelOf(accessToken: string | undefined): "aal1" | "aal2" | null {
  if (!accessToken) return null;
  try {
    const payload = JSON.parse(Buffer.from(accessToken.split(".")[1] ?? "", "base64url").toString("utf8")) as { aal?: string };
    return payload.aal === "aal2" ? "aal2" : payload.aal === "aal1" ? "aal1" : null;
  } catch {
    return null;
  }
}

export interface MfaSession {
  userId: string;
  email: string | null;
  currentLevel: "aal1" | "aal2" | null;
  /** Id do fator TOTP verificado, se houver. */
  factorId: string | null;
  hasVerifiedFactor: boolean;
}

function verifiedTotp(user: Pick<User, "factors">) {
  return (user.factors ?? []).filter((factor) => factor.factor_type === "totp" && factor.status === "verified");
}

/** Estado do 2FA de quem já foi validado por `getUser()` (mesmo cliente). Sem consulta extra ao banco. */
export async function mfaSessionOf(supabase: SupabaseClient, user: User): Promise<MfaSession> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const totp = verifiedTotp(user);
  return {
    userId: user.id,
    email: user.email ?? null,
    currentLevel: assuranceLevelOf(session?.access_token),
    factorId: totp[0]?.id ?? null,
    hasVerifiedFactor: totp.length > 0,
  };
}

/** A pessoa tem 2FA ativo e ainda não digitou o código nesta sessão: nada do painel/master vale até digitar. */
export async function secondFactorPending(supabase: SupabaseClient, user: User): Promise<boolean> {
  if (verifiedTotp(user).length === 0) return false;
  const state = await mfaSessionOf(supabase, user);
  return state.currentLevel !== "aal2";
}

export const getMfaSession = cache(async (): Promise<MfaSession | null> => {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user ? mfaSessionOf(supabase, user) : null;
});

/** O recurso funciona de ponta a ponta: a tabela dos códigos de recuperação existe (janela de migration). */
export const isMfaAvailable = cache(async (): Promise<boolean> => {
  // GET, não HEAD: o PostgREST responde 404 sem corpo a um HEAD numa tabela que não existe e o cliente o trata como "sem erro".
  const { error } = await createSupabaseServiceRoleClient().from("mfa_recovery_codes").select("id").limit(1);
  return !error;
});

export const getMfaGate = cache(async (audience: MfaAudience): Promise<MfaGate> => {
  const session = await getMfaSession();
  if (!session) return "ok";
  // As duas consultas abaixo só importam para o master sem 2FA: o resto (todo request do painel) não paga por elas.
  const master = audience === "master" && !session.hasVerifiedFactor;
  const masterRequired = master ? await masterMfaRequired() : false;
  return decideMfaGate({
    audience,
    currentLevel: session.currentLevel,
    hasVerifiedFactor: session.hasVerifiedFactor,
    masterRequired,
    available: master && masterRequired ? await isMfaAvailable() : true,
  });
});
