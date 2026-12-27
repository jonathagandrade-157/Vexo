import "server-only";
import { cookies } from "next/headers";
import { getPublicEnv, getServerEnv } from "@/lib/env";
import {
  openPendingSignup, openSignupAccount, PENDING_SIGNUP_COOKIE, PENDING_SIGNUP_TTL, sealPendingSignup, sealSignupAccount,
  SIGNUP_ACCOUNT_COOKIE, SIGNUP_ACCOUNT_TTL, type EnrollmentInput,
} from "./pending-signup";

const secureCookie = () => new URL(getPublicEnv().NEXT_PUBLIC_SITE_URL).protocol === "https:";

export async function rememberPendingSignup(input: EnrollmentInput) {
  (await cookies()).set(PENDING_SIGNUP_COOKIE, sealPendingSignup(input, getServerEnv().TRIAL_HASH_SECRET), {
    httpOnly: true, sameSite: "lax", secure: secureCookie(),
    path: "/", maxAge: PENDING_SIGNUP_TTL,
  });
}
export async function pendingSignupForUser(userId: string) {
  return openPendingSignup((await cookies()).get(PENDING_SIGNUP_COOKIE)?.value, userId, getServerEnv().TRIAL_HASH_SECRET);
}
export async function clearPendingSignup() { (await cookies()).delete(PENDING_SIGNUP_COOKIE); }

/** Etapa 1 do cadastro concluída por esta conta (aceite dos termos conferido no servidor). */
export async function rememberSignupAccount(userId: string) {
  (await cookies()).set(SIGNUP_ACCOUNT_COOKIE, sealSignupAccount(userId, getServerEnv().TRIAL_HASH_SECRET), {
    httpOnly: true, sameSite: "lax", secure: secureCookie(), path: "/", maxAge: SIGNUP_ACCOUNT_TTL,
  });
}
export async function readSignupAccount() {
  return openSignupAccount((await cookies()).get(SIGNUP_ACCOUNT_COOKIE)?.value, getServerEnv().TRIAL_HASH_SECRET);
}
export async function clearSignupAccount() { (await cookies()).delete(SIGNUP_ACCOUNT_COOKIE); }
