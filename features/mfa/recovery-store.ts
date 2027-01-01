import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { generateRecoveryCodes, hashRecoveryCode, isRecoveryCodeShape, verifyRecoveryCode } from "./recovery-codes";

/** Só o servidor (service_role) toca em `mfa_recovery_codes`: quem usa um código perdeu o aparelho e está em aal1. */
const db = () => createSupabaseServiceRoleClient();

/** Troca TODOS os códigos da pessoa por 10 novos e devolve os códigos em texto (única vez em que existem). `null` se não gravou. */
export async function replaceRecoveryCodes(userId: string): Promise<string[] | null> {
  const codes = generateRecoveryCodes();
  const rows = codes.map((code) => {
    const { salt, hash } = hashRecoveryCode(code);
    return { user_id: userId, salt, code_hash: hash };
  });
  const { error: removed } = await db().from("mfa_recovery_codes").delete().eq("user_id", userId);
  if (removed) return null;
  const { error } = await db().from("mfa_recovery_codes").insert(rows);
  return error ? null : codes;
}

export async function deleteRecoveryCodes(userId: string): Promise<boolean> {
  const { error } = await db().from("mfa_recovery_codes").delete().eq("user_id", userId);
  return !error;
}

export async function countRecoveryCodes(userId: string): Promise<number | null> {
  const { count, error } = await db().from("mfa_recovery_codes").select("id", { head: true, count: "exact" }).eq("user_id", userId).is("used_at", null);
  return error ? null : (count ?? 0);
}

/** Confere o código digitado contra os não usados e o queima (uso único, atômico). */
export async function consumeRecoveryCode(userId: string, typed: string): Promise<"ok" | "invalid" | "error"> {
  if (!isRecoveryCodeShape(typed)) return "invalid";
  const { data, error } = await db().from("mfa_recovery_codes").select("id, salt, code_hash").eq("user_id", userId).is("used_at", null);
  if (error) return "error";
  const match = (data ?? []).find((row) => verifyRecoveryCode(typed, { salt: row.salt as string, hash: row.code_hash as string }));
  if (!match) return "invalid";
  const { data: burned, error: burnError } = await db()
    .from("mfa_recovery_codes")
    .update({ used_at: new Date().toISOString() })
    .eq("id", match.id)
    .is("used_at", null)
    .select("id");
  if (burnError) return "error";
  return burned && burned.length === 1 ? "ok" : "invalid";
}
