/**
 * JON-222 etapa 8 — situação EFETIVA do trial de cadastro.
 *
 * Nada no banco grava trial_records.status = 'expired': o trial vencido
 * continua 'active' com ends_at no passado. O acesso da loja já trata assim
 * (tenant_access_status: só vale `status = 'active' and ends_at > now()`).
 * Indicadores, filtros e linhas do MASTER usam a mesma regra, para o card
 * "Trials expirados" e o filtro "Expirados" mostrarem o estado real.
 *
 * Assinatura que já dá acesso: tenant_access_status dá prioridade à
 * assinatura ('active' ou 'past_due' = ACTIVE). Só o webhook de cobrança
 * marca o trial como 'converted'; uma assinatura atribuída no MASTER, sem
 * webhook, deixa o trial 'active' com prazo passado. Essa loja tem acesso,
 * então não é "trial expirado": card, filtro e linha a tratam como
 * convertida.
 */
export type EffectiveTrialStatus = "active" | "expired" | "converted";

/** Status de assinatura com acesso garantido (mesma regra de tenant_access_status). */
export const ACCESS_SUBSCRIPTION_STATUSES = ["active", "past_due"] as const;

export function effectiveTrialStatus(
  status: string,
  endsAt: string | null,
  now: Date = new Date(),
  subscriptionStatus: string | null = null,
): EffectiveTrialStatus | null {
  if (status === "converted") return "converted";
  const inTrial = status === "active" && Boolean(endsAt) && new Date(endsAt!).getTime() > now.getTime();
  if (inTrial) return "active";
  if (status !== "active" && status !== "expired") return null;
  return (ACCESS_SUBSCRIPTION_STATUSES as readonly string[]).includes(subscriptionStatus ?? "") ? "converted" : "expired";
}

/** Embed (em tenants) da assinatura que dá acesso; usado com `withExpiredTrialFilter`. */
export const PAYING_SUBSCRIPTION_EMBED = "paying:subscriptions(status)";

export interface TenantTrialQuery<Q> {
  or(filters: string, options: { referencedTable: string }): Q;
  in(column: string, values: readonly string[]): Q;
  is(column: string, value: null): Q;
}

/**
 * "Trials expirados" numa consulta de tenants com `trial_records!inner` e
 * PAYING_SUBSCRIPTION_EMBED: trial vencido E sem assinatura que dê acesso
 * (anti-join do PostgREST: embed filtrado + `paying is null`). Card e
 * filtro usam esta mesma função, para a contagem bater com a lista.
 */
export function withExpiredTrialFilter<Q extends TenantTrialQuery<Q>>(query: Q, nowIso: string): Q {
  return query
    .or(expiredTrialFilter(nowIso), { referencedTable: "trial_records" })
    .in("paying.status", ACCESS_SUBSCRIPTION_STATUSES)
    .is("paying", null);
}

/**
 * "Trials que terminam em breve" (JON-266 D): trial ainda dentro do prazo, com fim até `endIso`, E sem assinatura que dê
 * acesso. Mesma estrutura de `withExpiredTrialFilter` (embed `paying` + anti-join), para a lista bater com a visão geral.
 */
export function withEndingTrialFilter<Q extends TenantTrialQuery<Q> & TenantEndingQuery<Q>>(query: Q, nowIso: string, endIso: string): Q {
  return query
    .eq("trial_records.status", "active")
    .gt("trial_records.ends_at", nowIso)
    .lte("trial_records.ends_at", endIso)
    .in("paying.status", ACCESS_SUBSCRIPTION_STATUSES)
    .is("paying", null);
}

export interface TenantEndingQuery<Q> {
  eq(column: string, value: string): Q;
  gt(column: string, value: string): Q;
  lte(column: string, value: string): Q;
}

/** Filtro PostgREST (em trial_records) equivalente a effectiveTrialStatus === "expired". */
export function expiredTrialFilter(nowIso: string): string {
  return `status.eq.expired,and(status.eq.active,ends_at.lte.${nowIso})`;
}
