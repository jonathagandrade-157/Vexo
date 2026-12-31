/**
 * JON-266 D — contas puras do painel MASTER: "o que precisa de atenção", MRR e variação contra o período anterior.
 *
 * Sem servidor e sem banco, para o teste (inclusive o de propriedade) rodar sobre a mesma conta que a tela usa.
 * Tudo em centavos inteiros: o preço do plano vem como `numeric(10,2)` e é convertido uma vez, na borda.
 *
 * Regras que a conta não pode violar:
 *  - MRR só conta assinatura `active` com preço definido no plano e ciclo conhecido. Plano anual vale 1/12 do preço anual,
 *    arredondado para o centavo (`Math.round`). Assinatura sem preço fica FORA e é contada à parte ("sem preço"), nunca
 *    vira R$ 0,00 escondido dentro do total.
 *  - Variação só existe quando há base de comparação: período anterior zerado não gera percentual (divisão por zero vira
 *    "novo" ou "sem dado", nunca +∞ nem 0%).
 */

export const TRIALS_ENDING_WINDOW_DAYS = 7;
export const FAILED_PAYMENT_WINDOW_DAYS = 30;
export const INDICATOR_WINDOW_DAYS = 30;

const DAY_MS = 86_400_000;

export type BillingCycle = "monthly" | "yearly";

export interface PlanPrices {
  /** `plans.monthly_price` em reais (numeric(10,2)), ou `null` quando o MASTER ainda não definiu. */
  monthlyPrice: number | null;
  yearlyPrice: number | null;
}

/** Reais com no máximo duas casas → centavos inteiros (sem erro de ponto flutuante: 19.9 * 100 = 1990.0000000000002). */
export function toCents(reais: number): number {
  return Math.round(reais * 100);
}

/**
 * Receita recorrente mensal de UMA assinatura, em centavos, ou `null` quando ela não entra no MRR.
 * Só `active` conta (past_due ainda tem acesso, mas a receita está em risco e não entra no número fechado).
 */
export function subscriptionMrrCents(status: string, cycle: BillingCycle | null, prices: PlanPrices): number | null {
  if (status !== "active") return null;
  // Sem ciclo escolhido (assinatura atribuída à mão, sem cobrança) vale o preço mensal do plano, se existir.
  if (cycle === "yearly") {
    return prices.yearlyPrice === null ? null : Math.round(toCents(prices.yearlyPrice) / 12);
  }
  return prices.monthlyPrice === null ? null : toCents(prices.monthlyPrice);
}

export interface MrrSummary {
  /** Soma em centavos das assinaturas ativas com preço. */
  cents: number;
  /** Quantas assinaturas entraram na soma. */
  counted: number;
  /** Assinaturas ativas que ficaram fora por falta de preço no plano. */
  withoutPrice: number;
}

export function summarizeMrr(rows: ReadonlyArray<{ status: string; cycle: BillingCycle | null; prices: PlanPrices }>): MrrSummary {
  let cents = 0;
  let counted = 0;
  let withoutPrice = 0;
  for (const row of rows) {
    if (row.status !== "active") continue;
    const value = subscriptionMrrCents(row.status, row.cycle, row.prices);
    if (value === null) withoutPrice += 1;
    else {
      cents += value;
      counted += 1;
    }
  }
  return { cents, counted, withoutPrice };
}

export type Variation =
  | { kind: "none" } // sem base para comparar (dado que não existe no banco)
  | { kind: "new" } // período anterior zerado e o atual não
  | { kind: "flat" } // os dois zerados ou iguais
  | { kind: "change"; percent: number; direction: "up" | "down" };

/**
 * Variação do período atual contra o anterior. `previous === null` é "sem dado" (o banco não guarda esse histórico);
 * `previous === 0` é um dado real: nada no período anterior.
 */
export function variation(current: number, previous: number | null): Variation {
  if (previous === null) return { kind: "none" };
  if (previous === 0) return current === 0 ? { kind: "flat" } : { kind: "new" };
  if (current === previous) return { kind: "flat" };
  const percent = Math.round((Math.abs(current - previous) / Math.abs(previous)) * 100);
  return { kind: "change", percent, direction: current > previous ? "up" : "down" };
}

/** Texto curto e honesto da variação, para a tela e para o leitor de tela. */
export function variationText(v: Variation, windowDays: number): string {
  switch (v.kind) {
    case "none":
      return "Sem dado do período anterior";
    case "new":
      return `Novo: nada nos ${windowDays} dias anteriores`;
    case "flat":
      return `Igual aos ${windowDays} dias anteriores`;
    case "change":
      return `${v.direction === "up" ? "+" : "−"}${v.percent}% contra os ${windowDays} dias anteriores`;
  }
}

/** Dias inteiros entre duas datas (arredonda para cima: faltam 6,2 dias = "6 dias"? não: = 7; a loja ainda tem o 7º dia). */
export function daysUntil(iso: string, now: Date): number {
  return Math.ceil((new Date(iso).getTime() - now.getTime()) / DAY_MS);
}

/** Dias inteiros de atraso (floor: venceu há 2,9 dias = 2 dias de atraso; hoje às 10h de um vencimento de hoje às 8h = 0). */
export function daysSince(iso: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / DAY_MS));
}

export interface AttentionTrial {
  tenantId: string;
  tenantName: string;
  endsAt: string;
  daysLeft: number;
}
export interface AttentionOverdue {
  tenantId: string;
  tenantName: string;
  planName: string | null;
  daysOverdue: number;
  /** Soma das cobranças em aberto (PENDING/FAILED); `null` quando não há cobrança registrada. */
  amountCents: number | null;
}
export interface AttentionFailedPayment {
  tenantId: string;
  tenantName: string;
  failedAt: string;
  amountCents: number;
  reason: string | null;
}
export interface AttentionChannelError {
  tenantId: string;
  tenantName: string;
  channel: string;
  kind: "needs_reconnection" | "sync_failed";
  errorCode: string | null;
  since: string | null;
}

export type AttentionKind = "overdue" | "failed_payment" | "channel_error" | "trial_ending";

/** Ordem de urgência: dinheiro já atrasado, cobrança que falhou, loja sem vender no canal, trial prestes a vencer. */
export const ATTENTION_ORDER: readonly AttentionKind[] = ["overdue", "failed_payment", "channel_error", "trial_ending"];

export function attentionRank(kind: AttentionKind): number {
  return ATTENTION_ORDER.indexOf(kind);
}

/** Dentro de cada grupo: o mais urgente primeiro (mais atrasado, falha mais antiga, trial que vence antes). */
export function sortOverdue(items: AttentionOverdue[]): AttentionOverdue[] {
  return [...items].sort((a, b) => b.daysOverdue - a.daysOverdue || (b.amountCents ?? 0) - (a.amountCents ?? 0) || a.tenantName.localeCompare(b.tenantName, "pt-BR"));
}
export function sortFailedPayments(items: AttentionFailedPayment[]): AttentionFailedPayment[] {
  return [...items].sort((a, b) => a.failedAt.localeCompare(b.failedAt) || b.amountCents - a.amountCents);
}
export function sortChannelErrors(items: AttentionChannelError[]): AttentionChannelError[] {
  // Reconexão pendente (a loja não recebe nada) vem antes de uma sincronização que falhou.
  const weight = (item: AttentionChannelError) => (item.kind === "needs_reconnection" ? 0 : 1);
  return [...items].sort((a, b) => weight(a) - weight(b) || (a.since ?? "").localeCompare(b.since ?? "") || a.tenantName.localeCompare(b.tenantName, "pt-BR"));
}
export function sortTrials(items: AttentionTrial[]): AttentionTrial[] {
  return [...items].sort((a, b) => a.endsAt.localeCompare(b.endsAt) || a.tenantName.localeCompare(b.tenantName, "pt-BR"));
}

/** Taxa de conversão do trial em pontos percentuais inteiros, ou `null` sem trials encerrados no período. */
export function conversionPercent(ended: number, converted: number): number | null {
  if (ended <= 0) return null;
  return Math.round((Math.min(converted, ended) / ended) * 100);
}

/** Início (inclusive) e fim (exclusivo) das duas janelas de comparação, a partir de `now`. */
export function comparisonWindows(now: Date, days: number = INDICATOR_WINDOW_DAYS) {
  const end = now.getTime();
  const mid = end - days * DAY_MS;
  const start = mid - days * DAY_MS;
  return {
    current: { from: new Date(mid).toISOString(), to: new Date(end).toISOString() },
    previous: { from: new Date(start).toISOString(), to: new Date(mid).toISOString() },
  };
}
