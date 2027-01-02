/**
 * K0 — regras do bloqueio por senha errada. Só números e textos: nenhuma
 * chamada de rede, banco ou cookie aqui, para a regra caber em teste
 * unitário e aparecer em leitura em /master/configuracoes.
 *
 * Os números ficam no código. Tornar cada um ajustável pelo master depende
 * de ampliar `platform_settings` (supabase/migrations/20270102121000_platform_settings.sql: hoje só guarda a
 * paleta padrão, com lista fechada de chaves e valor em texto); até lá o master os vê em leitura.
 */
export const LOCKOUT_POLICY = {
  /** Senhas erradas seguidas (sem acerto no meio) que bloqueiam a conta. */
  maxFailures: 3,
  /** "Resta 1 tentativa" só aparece depois desta falha (nunca antes). */
  warnAfterFailure: 2,
  /** Quanto tempo uma falha conta: acerto zera antes disso. Cabe nos 25 h que a limpeza do contador guarda. */
  failureWindowSeconds: 86_400,
  /** Bloqueios seguidos da mesma conta dentro desta janela escalam 1º → 2º → 3º. */
  escalationWindowSeconds: 86_400,
  merchantLockSeconds: [900, 3_600, 86_400],
  masterLockSeconds: [1_800, 3_600, 86_400],
  /** Falhas de qualquer e-mail vindas do mesmo IP. */
  ipMaxFailures: 10,
  ipWindowSeconds: 900,
  ipLockSeconds: 3_600,
} as const;

/**
 * Todas as durações de bloqueio que existem. A chave do bloqueio leva a
 * duração, então quem lê o estado (sem saber se a conta é do master) olha
 * estas quatro e não precisa de um papel para interpretar o resultado.
 */
export const LOCK_DURATIONS: readonly number[] = [
  ...new Set<number>([...LOCKOUT_POLICY.merchantLockSeconds, ...LOCKOUT_POLICY.masterLockSeconds]),
].sort((a, b) => a - b);

export type LockoutRole = "merchant" | "master";

/** Duração do bloqueio número `level` (1, 2, 3…): a última faixa vale para os seguintes. */
export function lockSecondsFor(role: LockoutRole, level: number): number {
  const steps = role === "master" ? LOCKOUT_POLICY.masterLockSeconds : LOCKOUT_POLICY.merchantLockSeconds;
  return steps[Math.min(Math.max(level, 1), steps.length) - 1]!;
}

/**
 * Textos. O bloqueio e o erro de senha são iguais exista a conta ou não,
 * e a mensagem do bloqueio não traz o tempo: ele difere entre lojista e
 * master, e dizê-lo revelaria que o e-mail é de um administrador.
 */
export const LOCKED_MESSAGE =
  "Por segurança, o acesso foi bloqueado temporariamente. Tente novamente mais tarde ou redefina sua senha.";
export const INVALID_CREDENTIALS_MESSAGE = "E-mail ou senha inválidos.";
export const LAST_ATTEMPT_MESSAGE = "E-mail ou senha inválidos. Resta 1 tentativa antes do bloqueio temporário.";
export const LOCKOUT_UNAVAILABLE_MESSAGE = "Não foi possível verificar o acesso agora. Tente novamente em instantes.";

export function describeDuration(seconds: number): string {
  if (seconds % 86_400 === 0) return seconds === 86_400 ? "24 horas" : `${seconds / 86_400} dias`;
  if (seconds % 3_600 === 0) return seconds === 3_600 ? "1 hora" : `${seconds / 3_600} horas`;
  return `${Math.round(seconds / 60)} minutos`;
}

/** Leitura para /master/configuracoes: o que vale hoje e de onde vem. */
export function lockoutPolicyRows(): { label: string; value: string }[] {
  const steps = (values: readonly number[]) => values.map(describeDuration).join(" → ");
  return [
    { label: "Senhas erradas seguidas até bloquear", value: String(LOCKOUT_POLICY.maxFailures) },
    { label: "Bloqueio do lojista (1º → 2º → 3º)", value: steps(LOCKOUT_POLICY.merchantLockSeconds) },
    { label: "Bloqueio do master (1º → 2º → 3º)", value: steps(LOCKOUT_POLICY.masterLockSeconds) },
    {
      label: "Falhas por IP até bloquear o IP",
      value: `${LOCKOUT_POLICY.ipMaxFailures} em ${describeDuration(LOCKOUT_POLICY.ipWindowSeconds)} → ${describeDuration(LOCKOUT_POLICY.ipLockSeconds)}`,
    },
  ];
}
