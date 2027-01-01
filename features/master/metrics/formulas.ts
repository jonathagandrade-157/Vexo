/**
 * JON-266 G — contas puras do painel de métricas do MASTER.
 *
 * Sem servidor nem banco: o teste roda sobre a mesma conta que a tela usa. Dinheiro em centavos inteiros.
 * Cada função diz a fórmula e a fonte (tabela.coluna); o painel repete essa frase na nota "Como calculamos".
 *
 * Regra que vale para tudo: divisão por zero e período sem dado viram `null` ("sem dado"), nunca 0% nem R$ 0,00 escondido.
 */

import { summarizeMrr, subscriptionMrrCents, variation, type BillingCycle, type MrrSummary, type Variation } from "@/features/master/attention";
import { monthKey, monthStartIso, nextMonthKey, type ChannelFilter, type MetricsFilters, type Window } from "@/features/master/metrics/filters";

export { variation, type Variation };

export interface MetricsSubscription {
  status: string;
  cycle: BillingCycle | null;
  planId: string | null;
  planName: string | null;
  monthlyPriceCents: number | null;
  yearlyPriceCents: number | null;
  createdAt: string;
  cancelledAt: string | null;
}

export interface MetricsTenant {
  id: string;
  name: string;
  createdAt: string;
  status: string;
  segment: string | null;
  onboardingCompletedAt: string | null;
  subscription: MetricsSubscription | null;
  trialStartedAt: string | null;
}

export interface MetricsInvoice {
  tenantId: string;
  amountCents: number;
  /** `PAID`, `FAILED`, `PENDING`… como em `billing_invoices.status`. */
  status: string;
  planName: string | null;
  cycle: BillingCycle | null;
  periodStart: string | null;
  periodEnd: string | null;
  paidAt: string | null;
  failedAt: string | null;
  dueAt: string | null;
}

/** Pedido que vendeu de verdade (já filtrado na leitura: pago/preparando/enviado/entregue). */
export interface MetricsSale {
  tenantId: string;
  channel: Exclude<ChannelFilter, "balcao">;
  at: string;
  cents: number;
}

const inWindow = (iso: string | null, window: Window) => iso !== null && iso >= window.from && iso < window.to;

// ─── Recorte (filtros que definem quais lojas entram) ──────────────────────────

/** Plano, situação da assinatura, segmento e loja. Canal não muda o conjunto de lojas: ele só filtra as vendas. */
export function filterTenants(tenants: readonly MetricsTenant[], filters: MetricsFilters): MetricsTenant[] {
  return tenants.filter((t) => {
    if (filters.store && t.id !== filters.store) return false;
    if (filters.plan && t.subscription?.planId !== filters.plan) return false;
    if (filters.status && t.subscription?.status !== filters.status) return false;
    if (filters.segment && (t.segment ?? "") !== filters.segment) return false;
    return true;
  });
}

// ─── Receita da plataforma ────────────────────────────────────────────────────

export function mrrOfTenants(tenants: readonly MetricsTenant[]): MrrSummary {
  return summarizeMrr(
    tenants
      .filter((t) => t.subscription)
      .map((t) => ({
        status: t.subscription!.status,
        cycle: t.subscription!.cycle,
        prices: {
          monthlyPrice: t.subscription!.monthlyPriceCents === null ? null : t.subscription!.monthlyPriceCents / 100,
          yearlyPrice: t.subscription!.yearlyPriceCents === null ? null : t.subscription!.yearlyPriceCents / 100,
        },
      })),
  );
}

/** ARPU = MRR ÷ assinaturas que entraram no MRR. `null` sem nenhuma assinatura paga. */
export function arpuCents(mrr: MrrSummary): number | null {
  return mrr.counted > 0 ? Math.round(mrr.cents / mrr.counted) : null;
}

/** Valor mensal de uma fatura: anual vale 1/12, arredondado ao centavo. */
export function invoiceMonthlyCents(invoice: Pick<MetricsInvoice, "amountCents" | "cycle">): number {
  return invoice.cycle === "yearly" ? Math.round(invoice.amountCents / 12) : invoice.amountCents;
}

/**
 * MRR de cada mês = soma, por loja, do valor mensal da fatura PAGA mais recente (maior `period_start`) cujo período cobre o
 * último instante do mês. Só UMA fatura por loja por mês: quem troca de plano no meio do mês (duas faturas cobrindo o mesmo
 * fim de mês) vale o plano novo, nunca a soma dos dois. Fonte: `billing_invoices` (status PAID, período e valor).
 */
export function mrrByMonth(invoices: readonly MetricsInvoice[], months: readonly string[]): number[] {
  const paid = invoices.filter((i) => i.status === "PAID" && i.periodStart && i.periodEnd);
  return months.map((key) => {
    const endExclusive = monthStartIso(nextMonthKey(key));
    const lastInstant = new Date(Date.parse(endExclusive) - 1).toISOString();
    const latest = new Map<string, MetricsInvoice>();
    for (const invoice of paid) {
      if (invoice.periodStart! > lastInstant || invoice.periodEnd! <= lastInstant) continue;
      const current = latest.get(invoice.tenantId);
      if (!current || invoice.periodStart! > current.periodStart!) latest.set(invoice.tenantId, invoice);
    }
    let cents = 0;
    for (const invoice of latest.values()) cents += invoiceMonthlyCents(invoice);
    return cents;
  });
}

export interface PlanSeries {
  months: string[];
  plans: string[];
  /** `values[plano][i]` = centavos recebidos pelo plano no mês `months[i]`. */
  values: Record<string, number[]>;
  totals: number[];
}

export const NO_PLAN_LABEL = "Sem plano";

/**
 * Receita por plano: faturas PAGAS agrupadas pelo mês de `paid_at` e pelo nome do plano GRAVADO NA FATURA
 * (`plan_name_snapshot`). Quem trocou de plano no meio do mês aparece nos dois planos, cada fatura no seu.
 */
export function revenueByPlan(invoices: readonly MetricsInvoice[], months: readonly string[]): PlanSeries {
  const index = new Map(months.map((m, i) => [m, i]));
  const values: Record<string, number[]> = {};
  const totals = months.map(() => 0);
  for (const invoice of invoices) {
    if (invoice.status !== "PAID" || !invoice.paidAt) continue;
    const at = index.get(monthKey(invoice.paidAt));
    if (at === undefined) continue;
    const plan = invoice.planName?.trim() || NO_PLAN_LABEL;
    (values[plan] ??= months.map(() => 0))[at]! += invoice.amountCents;
    totals[at]! += invoice.amountCents;
  }
  const plans = Object.keys(values).sort((a, b) => sum(values[b]!) - sum(values[a]!) || a.localeCompare(b, "pt-BR"));
  return { months: [...months], plans, values, totals };
}

export interface InvoiceSummary {
  paid: { count: number; cents: number };
  failed: { count: number; cents: number };
  /** Em aberto = `PENDING` com vencimento até o fim do período (fotografia de hoje, não evolução). */
  open: { count: number; cents: number };
}

/** Faturas do período: pagas (por `paid_at`), falhadas (por `failed_at`) e em aberto (PENDING vencidas até o fim da janela). */
export function summarizeInvoices(invoices: readonly MetricsInvoice[], window: Window): InvoiceSummary {
  const out: InvoiceSummary = { paid: { count: 0, cents: 0 }, failed: { count: 0, cents: 0 }, open: { count: 0, cents: 0 } };
  for (const invoice of invoices) {
    if (invoice.status === "PAID" && inWindow(invoice.paidAt, window)) {
      out.paid.count += 1;
      out.paid.cents += invoice.amountCents;
    } else if (invoice.status === "FAILED" && inWindow(invoice.failedAt, window)) {
      out.failed.count += 1;
      out.failed.cents += invoice.amountCents;
    } else if (invoice.status === "PENDING" && invoice.dueAt !== null && invoice.dueAt < window.to) {
      out.open.count += 1;
      out.open.cents += invoice.amountCents;
    }
  }
  return out;
}

/** MRR novo: assinaturas criadas na janela (valor mensal do plano de hoje). Fonte: `subscriptions.created_at` + preço do plano. */
export function newMrrCents(tenants: readonly MetricsTenant[], window: Window): number {
  return sumMrr(tenants.filter((t) => t.subscription && inWindow(t.subscription.createdAt, window)));
}

/** MRR perdido: assinaturas canceladas na janela (valor mensal do plano, como se ainda ativas). Fonte: `subscriptions.cancelled_at`. */
export function lostMrrCents(tenants: readonly MetricsTenant[], window: Window): number {
  return sumMrr(tenants.filter((t) => t.subscription?.cancelledAt && inWindow(t.subscription.cancelledAt, window)));
}

function sumMrr(tenants: readonly MetricsTenant[]): number {
  let cents = 0;
  for (const t of tenants) {
    const sub = t.subscription!;
    // Conta como se estivesse ativa: o que interessa é o tamanho da assinatura que entrou ou saiu.
    cents += subscriptionMrrCents("active", sub.cycle, {
      monthlyPrice: sub.monthlyPriceCents === null ? null : sub.monthlyPriceCents / 100,
      yearlyPrice: sub.yearlyPriceCents === null ? null : sub.yearlyPriceCents / 100,
    }) ?? 0;
  }
  return cents;
}

// ─── Lojas ─────────────────────────────────────────────────────────────────────

/** Loja ativa num instante: criada até lá e sem cancelamento de assinatura até lá. */
export function isActiveAt(tenant: MetricsTenant, instantIso: string): boolean {
  if (tenant.status === "deleted") return false;
  if (tenant.createdAt > instantIso) return false;
  const cancelled = tenant.subscription?.cancelledAt;
  return !(cancelled && cancelled <= instantIso);
}

export interface StoreMonth {
  month: string;
  /** Ativas no último instante do mês. */
  active: number;
  created: number;
  cancelled: number;
}

export function storesByMonth(tenants: readonly MetricsTenant[], months: readonly string[]): StoreMonth[] {
  return months.map((month) => {
    const from = monthStartIso(month);
    const to = monthStartIso(nextMonthKey(month));
    const last = new Date(Date.parse(to) - 1).toISOString();
    return {
      month,
      active: tenants.filter((t) => isActiveAt(t, last)).length,
      created: tenants.filter((t) => t.createdAt >= from && t.createdAt < to).length,
      cancelled: tenants.filter((t) => t.subscription?.cancelledAt && t.subscription.cancelledAt >= from && t.subscription.cancelledAt < to).length,
    };
  });
}

/**
 * Churn de lojas = cancelamentos na janela ÷ lojas ativas no início da janela, em % com uma casa.
 * `null` quando não havia nenhuma loja ativa no início (não existe taxa). Cancelamento de loja que nasceu na própria janela
 * não entra no numerador: ela não estava na base do início.
 */
export function churnPercent(tenants: readonly MetricsTenant[], window: Window): { percent: number | null; cancelled: number; base: number } {
  const base = tenants.filter((t) => isActiveAt(t, window.from));
  const cancelled = base.filter((t) => t.subscription?.cancelledAt && inWindow(t.subscription.cancelledAt, window)).length;
  return { percent: base.length > 0 ? Math.round((cancelled / base.length) * 1000) / 10 : null, cancelled, base: base.length };
}

export function countBy<T>(items: readonly T[], key: (item: T) => string | null | undefined, emptyLabel: string): Array<{ key: string; count: number }> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const k = key(item)?.trim() || emptyLabel;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts.entries()].map(([k, count]) => ({ key: k, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key, "pt-BR"));
}

// ─── Trial e ativação ──────────────────────────────────────────────────────────

export interface FunnelInput {
  /** Lojas criadas na janela (e dentro do recorte). */
  created: readonly MetricsTenant[];
  /** `tenant_id` que têm pelo menos um produto. */
  withProduct: ReadonlySet<string>;
  /** `tenant_id` com pelo menos uma venda. */
  withSale: ReadonlySet<string>;
}

export interface FunnelStage {
  key: "created" | "published" | "product" | "sale" | "paying";
  label: string;
  count: number;
  /** % da etapa anterior; `null` na primeira ou quando a anterior é zero. */
  ofPrevious: number | null;
  /** % da primeira etapa; `null` quando ninguém criou conta. */
  ofFirst: number | null;
}

const PAYING = ["active", "past_due"];

/**
 * Funil estrito: cada etapa só conta quem passou pela anterior.
 * conta criada → loja publicada (`tenants.onboarding_completed_at`) → primeiro produto (`products`) → primeira venda
 * (`orders`/`sales_channel_orders`) → pagante (assinatura `active`/`past_due`).
 */
export function buildFunnel(input: FunnelInput): FunnelStage[] {
  const created = input.created;
  const published = created.filter((t) => t.onboardingCompletedAt !== null);
  const product = published.filter((t) => input.withProduct.has(t.id));
  const sale = product.filter((t) => input.withSale.has(t.id));
  const paying = sale.filter((t) => t.subscription && PAYING.includes(t.subscription.status));
  const counts: Array<[FunnelStage["key"], string, number]> = [
    ["created", "Conta criada", created.length],
    ["published", "Loja publicada", published.length],
    ["product", "Primeiro produto", product.length],
    ["sale", "Primeira venda", sale.length],
    ["paying", "Pagante", paying.length],
  ];
  return counts.map(([key, label, count], i) => ({
    key,
    label,
    count,
    ofPrevious: i === 0 || counts[i - 1]![2] === 0 ? null : Math.round((count / counts[i - 1]![2]) * 100),
    ofFirst: created.length === 0 ? null : Math.round((count / created.length) * 100),
  }));
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const DAY_MS = 86_400_000;

/** Mediana, em dias (uma casa), entre o cadastro e a primeira venda, só das lojas que já venderam. `null` sem nenhuma. */
export function medianDaysToFirstSale(tenants: readonly MetricsTenant[], firstSaleAt: ReadonlyMap<string, string>): number | null {
  const days: number[] = [];
  for (const t of tenants) {
    const sale = firstSaleAt.get(t.id);
    if (!sale) continue;
    days.push(Math.max(0, (Date.parse(sale) - Date.parse(t.createdAt)) / DAY_MS));
  }
  const m = median(days);
  return m === null ? null : Math.round(m * 10) / 10;
}

export interface TrialCohort {
  month: string;
  started: number;
  converted: number;
  /** `null` quando ninguém começou trial no mês. */
  percent: number | null;
}

/** Coorte do mês = lojas que começaram o trial naquele mês; convertida = hoje com assinatura `active`/`past_due`. Fonte: `trial_records.started_at` + `subscriptions.status`. */
export function trialCohorts(tenants: readonly MetricsTenant[], months: readonly string[]): TrialCohort[] {
  return months.map((month) => {
    const cohort = tenants.filter((t) => t.trialStartedAt && monthKey(t.trialStartedAt) === month);
    const converted = cohort.filter((t) => t.subscription && PAYING.includes(t.subscription.status)).length;
    return { month, started: cohort.length, converted, percent: cohort.length > 0 ? Math.round((converted / cohort.length) * 100) : null };
  });
}

// ─── O que as lojas vendem (GMV) ───────────────────────────────────────────────

export function filterSalesByChannel(sales: readonly MetricsSale[], channel: ChannelFilter | undefined): MetricsSale[] {
  return channel ? sales.filter((s) => s.channel === channel) : [...sales];
}

export interface GmvTotals {
  cents: number;
  orders: number;
  /** Ticket médio; `null` sem pedido. */
  ticketCents: number | null;
}

export function gmvTotals(sales: readonly MetricsSale[], window: Window): GmvTotals {
  let cents = 0;
  let orders = 0;
  for (const sale of sales) {
    if (!inWindow(sale.at, window)) continue;
    cents += sale.cents;
    orders += 1;
  }
  return { cents, orders, ticketCents: orders > 0 ? Math.round(cents / orders) : null };
}

export interface ChannelSeries {
  months: string[];
  channels: Array<Exclude<ChannelFilter, "balcao">>;
  values: Record<string, number[]>;
  totals: number[];
}

export function gmvByChannelByMonth(sales: readonly MetricsSale[], months: readonly string[]): ChannelSeries {
  const index = new Map(months.map((m, i) => [m, i]));
  const values: Record<string, number[]> = {};
  const totals = months.map(() => 0);
  for (const sale of sales) {
    const at = index.get(monthKey(sale.at));
    if (at === undefined) continue;
    (values[sale.channel] ??= months.map(() => 0))[at]! += sale.cents;
    totals[at]! += sale.cents;
  }
  const channels = (Object.keys(values) as ChannelSeries["channels"]).sort((a, b) => sum(values[b]!) - sum(values[a]!) || a.localeCompare(b));
  return { months: [...months], channels, values, totals };
}

export interface TopRow {
  id: string;
  name: string;
  cents: number;
  orders: number;
}

/** Top N lojas por GMV na janela; empate pelo nome. */
export function topStores(sales: readonly MetricsSale[], window: Window, names: ReadonlyMap<string, string>, limit = 10): TopRow[] {
  const byStore = new Map<string, TopRow>();
  for (const sale of sales) {
    if (!inWindow(sale.at, window)) continue;
    const row = byStore.get(sale.tenantId) ?? { id: sale.tenantId, name: names.get(sale.tenantId) ?? "Loja", cents: 0, orders: 0 };
    row.cents += sale.cents;
    row.orders += 1;
    byStore.set(sale.tenantId, row);
  }
  return [...byStore.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, "pt-BR")).slice(0, limit);
}

export function topSegments(sales: readonly MetricsSale[], window: Window, segmentOf: ReadonlyMap<string, string | null>, limit = 10): Array<{ key: string; cents: number; orders: number }> {
  const bySegment = new Map<string, { key: string; cents: number; orders: number }>();
  for (const sale of sales) {
    if (!inWindow(sale.at, window)) continue;
    const key = segmentOf.get(sale.tenantId)?.trim() || "Sem segmento";
    const row = bySegment.get(key) ?? { key, cents: 0, orders: 0 };
    row.cents += sale.cents;
    row.orders += 1;
    bySegment.set(key, row);
  }
  return [...bySegment.values()].sort((a, b) => b.cents - a.cents || a.key.localeCompare(b.key, "pt-BR")).slice(0, limit);
}

/** Lojas com pelo menos um pedido em cada mês (evolução de "lojas vendendo"). */
export function sellingStoresByMonth(sales: readonly MetricsSale[], months: readonly string[]): number[] {
  const sets = months.map(() => new Set<string>());
  const index = new Map(months.map((m, i) => [m, i]));
  for (const sale of sales) {
    const at = index.get(monthKey(sale.at));
    if (at !== undefined) sets[at]!.add(sale.tenantId);
  }
  return sets.map((s) => s.size);
}

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}
