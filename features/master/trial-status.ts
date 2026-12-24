/**
 * JON-222 etapa 8 — situação EFETIVA do trial de cadastro.
 *
 * Nada no banco grava trial_records.status = 'expired': o trial vencido
 * continua 'active' com ends_at no passado. O acesso da loja já trata assim
 * (tenant_access_status: só vale `status = 'active' and ends_at > now()`).
 * Indicadores, filtros e linhas do MASTER usam a mesma regra, para o card
 * "Trials expirados" e o filtro "Expirados" mostrarem o estado real.
 */
export type EffectiveTrialStatus = "active" | "expired" | "converted";

export function effectiveTrialStatus(status: string, endsAt: string | null, now: Date = new Date()): EffectiveTrialStatus | null {
  if (status === "converted") return "converted";
  if (status === "expired") return "expired";
  if (status !== "active") return null;
  return endsAt && new Date(endsAt).getTime() > now.getTime() ? "active" : "expired";
}

/** Filtro PostgREST (em trial_records) equivalente a effectiveTrialStatus === "expired". */
export function expiredTrialFilter(nowIso: string): string {
  return `status.eq.expired,and(status.eq.active,ends_at.lte.${nowIso})`;
}
