import "server-only";

import { accountLockRemainingByEmail } from "@/features/auth/lockout";

/**
 * K0 — estado de bloqueio por senha errada, só leitura, para as telas do
 * master. Devolve, por e-mail, o instante em que o bloqueio acaba; quem não
 * está bloqueado (ou cujo estado não pôde ser lido) não aparece no mapa.
 * Cada e-mail custa 5 leituras no contador; o SQL da janela troca isso por
 * uma chamada só (supabase/migrations/20270102120000_k0_auth_lockout.sql, `auth_lockout_status`).
 */
export async function lockedUntilByEmail(emails: readonly (string | null)[], now: Date = new Date()): Promise<Map<string, string>> {
  const unique = [...new Set(emails.filter((email): email is string => Boolean(email)).map((email) => email.trim().toLowerCase()))];
  const entries = await Promise.all(
    unique.map(async (email) => {
      try {
        const remaining = await accountLockRemainingByEmail(email);
        return remaining && remaining > 0 ? ([email, new Date(now.getTime() + remaining * 1000).toISOString()] as const) : null;
      } catch {
        return null;
      }
    }),
  );
  return new Map(entries.filter((entry): entry is readonly [string, string] => entry !== null));
}

export function lockedUntilFor(map: Map<string, string>, email: string | null): string | null {
  return email ? (map.get(email.trim().toLowerCase()) ?? null) : null;
}
