import "server-only";

import { countRateLimit, cooldownRemaining, startCooldown } from "@/lib/security/rate-limit";
import { LOCKOUT_POLICY, LOCK_DURATIONS, lockSecondsFor, type LockoutRole } from "./policy";

/**
 * Onde o bloqueio guarda estado. Tudo que a regra precisa cabe nesta
 * interface, e cada método devolve `null`/`false` quando o contador está
 * fora do ar (quem chama decide: o master falha fechado, o lojista aberto).
 *
 * Hoje a implementação usa só as funções que já existem no banco
 * (`check_rate_limit`, `rate_limit_cooldown_remaining`,
 * `rate_limit_cooldown_start`), sem migration. Ela é exata em quase tudo e
 * aproximada em dois pontos, que o SQL da janela (supabase/migrations/20270102120000_k0_auth_lockout.sql)
 * fecha com funções próprias:
 *   - "acerto zera" e "desbloquear" não apagam linhas: cada um grava uma
 *     marca de horário, e o estado compara as marcas (resolução de ~1 s);
 *   - a falha conta numa janela fixa de 24 h, não em "seguidas" sem limite.
 */
export interface LockoutStore {
  /** Segundos que faltam do bloqueio da conta (0 = livre). */
  accountLockRemaining(emailKey: string): Promise<number | null>;
  /** Segundos que faltam do bloqueio do IP (0 = livre). */
  ipLockRemaining(ip: string): Promise<number | null>;
  /**
   * Conta uma tentativa ANTES de conferir a senha (atômico): várias
   * requisições ao mesmo tempo não conseguem mais do que `maxFailures`
   * palpites. Devolve quantas já foram (esta inclusive).
   */
  beginAttempt(emailKey: string): Promise<number | null>;
  /** Zera a contagem (acerto, bloqueio iniciado ou redefinição). */
  clearAttempts(emailKey: string): Promise<boolean>;
  /** Começa o próximo bloqueio da conta; devolve a faixa e a duração. */
  lockAccount(emailKey: string, role: LockoutRole): Promise<{ level: number; seconds: number } | null>;
  /** Tira o bloqueio, zera a contagem e a escalada. */
  unlockAccount(emailKey: string): Promise<boolean>;
  /** Conta uma falha do IP (qualquer e-mail). */
  recordIpFailure(ip: string): Promise<number | null>;
  lockIp(ip: string): Promise<boolean>;
}

const key = {
  attempts: (h: string) => `authlock:at:${h}`,
  level: (h: string) => `authlock:lv:${h}`,
  lock: (h: string, seconds: number) => `authlock:lk:${h}:${seconds}`,
  unlock: (h: string) => `authlock:ul:${h}`,
  ipFailures: (ip: string) => `authlock:ipf:${ip}`,
  ipLock: (ip: string) => `authlock:ipl:${ip}`,
};

/** Janela com que a marca de desbloqueio é lida: tão longa quanto o maior bloqueio. */
const UNLOCK_MARK_SECONDS = Math.max(...LOCK_DURATIONS);

/** Resolução do horário do Postgres é em segundos inteiros; uma diferença de até 1 s entre duas marcas é empate. */
const CLOCK_TOLERANCE_SECONDS = 1;

/**
 * Lê o bloqueio sem gastar tentativa. `remaining` de cada faixa e da marca
 * de desbloqueio viram idades (`duração − restante`); o bloqueio vale se
 * começou depois do desbloqueio.
 */
export function activeLockRemaining(
  locks: readonly { seconds: number; remaining: number }[],
  unlockRemaining: number,
  unlockWindowSeconds: number,
): number {
  const unlockAge = unlockRemaining > 0 ? unlockWindowSeconds - unlockRemaining : Number.POSITIVE_INFINITY;
  let longest = 0;
  for (const lock of locks) {
    if (lock.remaining <= 0) continue;
    const lockAge = lock.seconds - lock.remaining;
    if (lockAge < unlockAge - CLOCK_TOLERANCE_SECONDS) longest = Math.max(longest, lock.remaining);
  }
  return longest;
}

export const rpcLockoutStore: LockoutStore = {
  async accountLockRemaining(emailKey) {
    const reads = await Promise.all([
      ...LOCK_DURATIONS.map((seconds) => cooldownRemaining(key.lock(emailKey, seconds), seconds)),
      cooldownRemaining(key.unlock(emailKey), UNLOCK_MARK_SECONDS),
    ]);
    if (reads.some((value) => value === null)) return null;
    const unlockRemaining = reads.pop() as number;
    const locks = LOCK_DURATIONS.map((seconds, index) => ({ seconds, remaining: reads[index] as number }));
    return activeLockRemaining(locks, unlockRemaining, UNLOCK_MARK_SECONDS);
  },

  async ipLockRemaining(ip) {
    return cooldownRemaining(key.ipLock(ip), LOCKOUT_POLICY.ipLockSeconds);
  },

  async beginAttempt(emailKey) {
    const counted = await countRateLimit(key.attempts(emailKey), LOCKOUT_POLICY.failureWindowSeconds, LOCKOUT_POLICY.maxFailures);
    return counted ? counted.count : null;
  },

  async clearAttempts(emailKey) {
    return startCooldown(key.attempts(emailKey));
  },

  async lockAccount(emailKey, role) {
    const escalation = await countRateLimit(key.level(emailKey), LOCKOUT_POLICY.escalationWindowSeconds, 1_000);
    if (!escalation) return null;
    const seconds = lockSecondsFor(role, escalation.count);
    if (!(await startCooldown(key.lock(emailKey, seconds)))) return null;
    await startCooldown(key.attempts(emailKey));
    return { level: escalation.count, seconds };
  },

  async unlockAccount(emailKey) {
    const marked = await startCooldown(key.unlock(emailKey));
    const cleared = await Promise.all([startCooldown(key.attempts(emailKey)), startCooldown(key.level(emailKey))]);
    return marked && cleared.every(Boolean);
  },

  async recordIpFailure(ip) {
    const counted = await countRateLimit(key.ipFailures(ip), LOCKOUT_POLICY.ipWindowSeconds, LOCKOUT_POLICY.ipMaxFailures);
    return counted ? counted.count : null;
  },

  async lockIp(ip) {
    return startCooldown(key.ipLock(ip));
  },
};
