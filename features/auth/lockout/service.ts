import { LOCKOUT_POLICY, type LockoutRole } from "./policy";
import type { LockoutStore } from "./store";

/**
 * K0 — a regra do bloqueio, sem saber de Supabase, cookies ou e-mail.
 * `beginSignIn` roda antes de conferir a senha; `finishSignIn`, depois.
 */
export interface AccountInfo {
  role: LockoutRole;
  /** `null` = o e-mail não tem conta (ou a consulta falhou): recebe a mesma regra do lojista, só sem avisos. */
  userId: string | null;
  /**
   * A consulta do tipo de conta falhou e valeu a regra estrita por precaução: não se sabe se é master. O rigor fica, mas o
   * aviso da conta bloqueada vai ao próprio dono (nunca "avisar os outros masters" por uma conta que pode ser de lojista).
   */
  strictFallback?: boolean;
}

export interface LockoutDeps {
  store: LockoutStore;
  /** Só escolhe o rigor (duração, falha fechada); nunca autoriza nada. */
  accountOf(email: string): Promise<AccountInfo>;
  emailKey(email: string): string;
  log(event: string, data: Record<string, unknown>): void;
}

export interface SignInContext {
  email: string;
  /** IP confiável da requisição; `null` quando não há (nenhuma regra por IP). */
  ip: string | null;
}

export type BeginResult =
  | { kind: "blocked" }
  | { kind: "unavailable" }
  | { kind: "go"; attempt: number; role: LockoutRole; noticeRole: LockoutRole; userId: string | null; emailKey: string; ip: string | null };

export async function beginSignIn(context: SignInContext, deps: LockoutDeps): Promise<BeginResult> {
  const emailKey = deps.emailKey(context.email);
  const account = await deps.accountOf(context.email);
  const strict = account.role === "master";

  const [accountLock, ipLock] = await Promise.all([
    deps.store.accountLockRemaining(emailKey),
    context.ip ? deps.store.ipLockRemaining(context.ip) : Promise.resolve(0),
  ]);
  if (accountLock === null || ipLock === null) {
    deps.log("store_unavailable", { phase: "read", strict });
    if (strict) return { kind: "unavailable" };
  } else if (accountLock > 0 || ipLock > 0) {
    return { kind: "blocked" };
  }

  const attempt = await deps.store.beginAttempt(emailKey);
  if (attempt === null) {
    deps.log("store_unavailable", { phase: "attempt", strict });
    if (strict) return { kind: "unavailable" };
    // Lojista com o contador fora do ar: a senha continua sendo conferida pelo Auth (falha aberta).
    return { kind: "go", attempt: 0, role: account.role, noticeRole: account.strictFallback ? "merchant" : account.role, userId: account.userId, emailKey, ip: context.ip };
  }
  // Acima do teto só chega quem correu em paralelo com a 3ª tentativa: nega sem conferir a senha.
  if (attempt > LOCKOUT_POLICY.maxFailures) return { kind: "blocked" };
  return { kind: "go", attempt, role: account.role, noticeRole: account.strictFallback ? "merchant" : account.role, userId: account.userId, emailKey, ip: context.ip };
}

export interface FinishResult {
  /** A conta acabou de ser bloqueada por esta falha. */
  locked: { level: number; seconds: number } | null;
  /** Mostrar "resta 1 tentativa" (só depois da 2ª falha). */
  lastAttempt: boolean;
}

export async function finishSignIn(
  begun: Extract<BeginResult, { kind: "go" }>,
  passwordOk: boolean,
  deps: LockoutDeps,
): Promise<FinishResult> {
  if (passwordOk) {
    await deps.store.clearAttempts(begun.emailKey);
    return { locked: null, lastAttempt: false };
  }

  if (begun.ip) {
    const failures = await deps.store.recordIpFailure(begun.ip);
    if (failures !== null && failures >= LOCKOUT_POLICY.ipMaxFailures) {
      await deps.store.lockIp(begun.ip);
      deps.log("ip_locked", { failures });
    }
  }

  if (begun.attempt >= LOCKOUT_POLICY.maxFailures) {
    const locked = await deps.store.lockAccount(begun.emailKey, begun.role);
    if (locked) deps.log("account_locked", { role: begun.role, level: locked.level, seconds: locked.seconds });
    else deps.log("lock_failed", { role: begun.role });
    return { locked, lastAttempt: false };
  }

  return { locked: null, lastAttempt: begun.attempt === LOCKOUT_POLICY.warnAfterFailure };
}
