import "server-only";

import { toCents, type MrrSummary } from "@/features/master/attention";
import { loadTenantHealth, type TenantHealthView } from "@/features/master/health-data";
import { countBands, sortByHealth, type HealthBand } from "@/features/master/health";
import { chunk, fetchAll, IN_CHUNK, one, SOLD_STATUSES, type PageResult } from "@/features/master/metrics/db";
import {
  arpuCents,
  buildFunnel,
  churnPercent,
  countBy,
  filterSalesByChannel,
  filterTenants,
  gmvByChannelByMonth,
  gmvTotals,
  lostMrrCents,
  medianDaysToFirstSale,
  mrrByMonth,
  mrrOfTenants,
  newMrrCents,
  revenueByPlan,
  sellingStoresByMonth,
  storesByMonth,
  summarizeInvoices,
  topSegments,
  topStores,
  trialCohorts,
  variation,
  type ChannelSeries,
  type FunnelStage,
  type GmvTotals,
  type InvoiceSummary,
  type MetricsInvoice,
  type MetricsSale,
  type MetricsSubscription,
  type MetricsTenant,
  type PlanSeries,
  type StoreMonth,
  type TopRow,
  type TrialCohort,
  type Variation,
} from "@/features/master/metrics/formulas";
import { monthStartIso, resolvePeriod, seriesMonths, type MetricsFilters, type ResolvedPeriod } from "@/features/master/metrics/filters";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * JON-266 G — leitura e montagem do painel de métricas (`/master/metricas`).
 *
 * Sem migration, sem chave de serviço: todo dado vem de tabelas que a RLS já libera a `is_platform_admin()` e passa pelo
 * cliente do usuário logado. A tela só é aberta para MASTER (a página redireciona o suporte antes de chegar aqui).
 * O que não dá para ler sem view ou RPC sai em `unavailable`, com o motivo, e a tela mostra "precisa de view (janela)".
 *
 * Limites: tenants até `MAX_TENANTS`; faturas, pedidos e pedidos de marketplace até 20.000 linhas cada (ver `fetchAll`).
 * Passou do limite: o bloco volta marcado `truncated` e a tela avisa, em vez de somar uma parte e chamar de total.
 */

const MAX_TENANTS = 5_000;
const HEALTH_LIMIT = 500;

type Db = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface Delta<T = number> {
  current: T;
  previous: T;
  variation: Variation;
}

export interface UnavailableMetric {
  key: string;
  label: string;
  /** Frase pronta da tela: o que falta para calcular. */
  reason: string;
}

export interface OptionItem {
  id: string;
  name: string;
}

export interface AtRiskStore {
  id: string;
  name: string;
  score: number;
  reason: string | null;
}

export interface MetricsReport {
  generatedAt: string;
  filters: MetricsFilters;
  period: ResolvedPeriod;
  months: string[];
  totalStores: number;
  cohortSize: number;
  options: { plans: OptionItem[]; segments: string[]; stores: OptionItem[] };
  revenue: {
    mrr: MrrSummary;
    arpuCents: number | null;
    mrrSeries: number[];
    byPlan: PlanSeries;
    invoices: { current: InvoiceSummary; previous: InvoiceSummary };
    newMrr: Delta;
    lostMrr: Delta;
    received: Delta;
    truncated: boolean;
  };
  stores: {
    active: number;
    monthly: StoreMonth[];
    created: Delta;
    cancelled: Delta;
    churn: { percent: number | null; previousPercent: number | null; cancelled: number; base: number };
    bySegment: Array<{ key: string; count: number }>;
    byPlan: Array<{ key: string; count: number }>;
  };
  activation: {
    funnel: FunnelStage[];
    funnelTruncated: boolean;
    medianDaysToFirstSale: number | null;
    cohorts: TrialCohort[];
  };
  gmv: {
    totals: { current: GmvTotals; previous: GmvTotals };
    byChannel: ChannelSeries;
    top: TopRow[];
    topSegments: Array<{ key: string; cents: number; orders: number }>;
    sellingByMonth: number[];
    truncated: boolean;
  };
  operations: {
    channelErrors: { connections: number; stores: number };
    failedPayments: { count: number; cents: number };
    storesWithoutFeeRule: number;
  };
  health: {
    distribution: Record<HealthBand, number>;
    evaluated: number;
    capped: boolean;
    atRisk: AtRiskStore[];
  };
  unavailable: UnavailableMetric[];
}

/** O que o painel não consegue medir hoje, com o motivo. Vai na tela e na lista da parte E (janela). */
export const UNAVAILABLE: UnavailableMetric[] = [
  { key: "pos_gmv", label: "Vendas do balcão", reason: "precisa de RPC (janela): a tabela de vendas do balcão não tem leitura para a plataforma" },
  { key: "mrr_upgrade", label: "MRR de upgrade", reason: "precisa de histórico de troca de plano (janela): o banco guarda só o plano atual" },
  { key: "mrr_history", label: "MRR de cada dia", reason: "precisa de view (janela): o MRR por mês é reconstruído das faturas pagas" },
  { key: "last_access", label: "Lojas sem acesso há 14 dias ou mais", reason: "precisa de RPC (janela): o último acesso fica em auth.users, que o painel não lê" },
  { key: "health_history", label: "Evolução da nota de saúde", reason: "precisa de view (janela): a nota é calculada na hora e não há histórico gravado" },
];

interface TenantRow {
  id: string;
  name: string;
  created_at: string;
  status: string;
  business_type: string | null;
  onboarding_completed_at: string | null;
  trial_records: { started_at: string } | { started_at: string }[] | null;
  subscriptions: SubscriptionRow | SubscriptionRow[] | null;
}
interface SubscriptionRow {
  status: string;
  billing_cycle: "monthly" | "yearly" | null;
  plan_id: string | null;
  created_at: string;
  cancelled_at: string | null;
  plans: PlanRow | PlanRow[] | null;
}
interface PlanRow {
  name: string;
  monthly_price: number | string | null;
  yearly_price: number | string | null;
}

const priceCents = (value: number | string | null | undefined) => (value === null || value === undefined ? null : toCents(Number(value)));

function toTenant(row: TenantRow): MetricsTenant {
  const sub = one(row.subscriptions);
  const plan = sub ? one(sub.plans) : null;
  const subscription: MetricsSubscription | null = sub
    ? {
        status: sub.status,
        cycle: sub.billing_cycle,
        planId: sub.plan_id,
        planName: plan?.name ?? null,
        monthlyPriceCents: priceCents(plan?.monthly_price),
        yearlyPriceCents: priceCents(plan?.yearly_price),
        createdAt: sub.created_at,
        cancelledAt: sub.cancelled_at,
      }
    : null;
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    status: row.status,
    segment: row.business_type,
    onboardingCompletedAt: row.onboarding_completed_at,
    subscription,
    trialStartedAt: one(row.trial_records)?.started_at ?? null,
  };
}

async function loadTenants(db: Db): Promise<{ tenants: MetricsTenant[]; truncated: boolean }> {
  const { rows, truncated } = await fetchAll<TenantRow>(
    (a, b) =>
      db
        .from("tenants")
        .select(
          "id, name, created_at, status, business_type, onboarding_completed_at, trial_records(started_at), subscriptions(status, billing_cycle, plan_id, created_at, cancelled_at, plans!subscriptions_plan_id_fkey(name, monthly_price, yearly_price))",
        )
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
        .range(a, b) as unknown as PageResult<TenantRow>,
    "lojas",
  );
  return { tenants: rows.slice(0, MAX_TENANTS).map(toTenant), truncated: truncated || rows.length > MAX_TENANTS };
}

async function loadInvoices(db: Db, fromIso: string): Promise<{ invoices: MetricsInvoice[]; truncated: boolean }> {
  interface Row {
    tenant_id: string;
    amount: number | string;
    status: string;
    plan_name_snapshot: string | null;
    billing_cycle: "monthly" | "yearly" | null;
    period_start: string | null;
    period_end: string | null;
    paid_at: string | null;
    failed_at: string | null;
    due_at: string | null;
  }
  const { rows, truncated } = await fetchAll<Row>(
    (a, b) =>
      db
        .from("billing_invoices")
        .select("tenant_id, amount, status, plan_name_snapshot, billing_cycle, period_start, period_end, paid_at, failed_at, due_at")
        .or(`period_end.gte.${fromIso},paid_at.gte.${fromIso},failed_at.gte.${fromIso},status.eq.PENDING`)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(a, b) as unknown as PageResult<Row>,
    "faturas",
  );
  return {
    truncated,
    invoices: rows.map((r) => ({
      tenantId: r.tenant_id,
      amountCents: toCents(Number(r.amount)),
      status: r.status,
      planName: r.plan_name_snapshot,
      cycle: r.billing_cycle,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      paidAt: r.paid_at,
      failedAt: r.failed_at,
      dueAt: r.due_at,
    })),
  };
}

async function loadSales(db: Db, fromIso: string, toIso: string): Promise<{ sales: MetricsSale[]; truncated: boolean }> {
  const [site, market] = await Promise.all([
    fetchAll<{ tenant_id: string; total: number | string; created_at: string }>(
      (a, b) =>
        db.from("orders").select("tenant_id, total, created_at").in("status", [...SOLD_STATUSES]).gte("created_at", fromIso).lt("created_at", toIso).order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string; total: number | string; created_at: string }>,
      "pedidos do site",
    ),
    fetchAll<{ tenant_id: string; channel: string; total_amount: number | string | null; paid_amount: number | string | null; currency: string | null; ordered_at: string; external_closed_at: string | null }>(
      (a, b) =>
        db
          .from("sales_channel_orders")
          .select("tenant_id, channel, total_amount, paid_amount, currency, ordered_at, external_closed_at")
          .in("vexo_status", [...SOLD_STATUSES])
          .gte("ordered_at", fromIso)
          .lt("ordered_at", toIso)
          .order("ordered_at", { ascending: true })
          .order("id", { ascending: true })
          .range(a, b) as unknown as PageResult<{ tenant_id: string; channel: string; total_amount: number | string | null; paid_amount: number | string | null; currency: string | null; ordered_at: string; external_closed_at: string | null }>,
      "pedidos de marketplace",
    ),
  ]);
  const sales: MetricsSale[] = site.rows.map((r) => ({ tenantId: r.tenant_id, channel: "site", at: r.created_at, cents: toCents(Number(r.total)) }));
  for (const r of market.rows) {
    if (r.currency && r.currency.toUpperCase() !== "BRL") continue;
    if (r.channel !== "mercadolivre" && r.channel !== "shopee" && r.channel !== "tiktokshop") continue;
    sales.push({ tenantId: r.tenant_id, channel: r.channel, at: r.external_closed_at ?? r.ordered_at, cents: toCents(Number(r.paid_amount ?? r.total_amount ?? 0)) });
  }
  return { sales, truncated: site.truncated || market.truncated };
}

async function tenantIdsWithProduct(db: Db, ids: readonly string[]): Promise<{ set: Set<string>; truncated: boolean }> {
  const set = new Set<string>();
  let truncated = false;
  await Promise.all(
    chunk(ids, IN_CHUNK).map(async (block) => {
      const { rows, truncated: cut } = await fetchAll<{ tenant_id: string }>(
        (a, b) => db.from("products").select("tenant_id").in("tenant_id", block).order("id", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string }>,
        "produtos das lojas novas",
      );
      if (cut) truncated = true;
      for (const row of rows) set.add(row.tenant_id);
    }),
  );
  return { set, truncated };
}

const delta = (current: number, previous: number): Delta => ({ current, previous, variation: variation(current, previous) });

export async function loadMetricsReport(filters: MetricsFilters, now: Date = new Date()): Promise<MetricsReport> {
  const db = await createSupabaseServerClient();
  const period = resolvePeriod(filters, now);
  const months = seriesMonths(period, now);
  const seriesFrom = monthStartIso(months[0]!);
  const dataFrom = seriesFrom < period.previous.from ? seriesFrom : period.previous.from;
  const dataTo = period.current.to > now.toISOString() ? period.current.to : now.toISOString();

  const [tenantsResult, invoicesResult, salesResult, connectionsResult, feeRulesResult] = await Promise.all([
    loadTenants(db),
    loadInvoices(db, seriesFrom < period.previous.from ? seriesFrom : period.previous.from),
    loadSales(db, dataFrom, dataTo),
    fetchAll<{ tenant_id: string; status: string; sync_status: string }>(
      (a, b) =>
        db.from("sales_channel_connections").select("tenant_id, status, sync_status").in("status", ["connected", "needs_reconnection"]).order("id", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string; status: string; sync_status: string }>,
      "canais",
    ),
    fetchAll<{ tenant_id: string }>(
      (a, b) => db.from("margin_fee_rules").select("tenant_id").order("id", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string }>,
      "regras de taxa",
    ),
  ]);

  const all = tenantsResult.tenants;
  const cohort = filterTenants(all, filters);
  const cohortIds = new Set(cohort.map((t) => t.id));
  const invoices = invoicesResult.invoices.filter((i) => cohortIds.has(i.tenantId));
  const sales = filterSalesByChannel(salesResult.sales.filter((s) => cohortIds.has(s.tenantId)), filters.channel);

  // ─── Receita ────────────────────────────────────────────────────────────────
  const mrr = mrrOfTenants(cohort);
  const invoiceNow = summarizeInvoices(invoices, period.current);
  const invoicePrev = summarizeInvoices(invoices, period.previous);
  const revenue: MetricsReport["revenue"] = {
    mrr,
    arpuCents: arpuCents(mrr),
    mrrSeries: mrrByMonth(invoices, months),
    byPlan: revenueByPlan(invoices, months),
    invoices: { current: invoiceNow, previous: invoicePrev },
    newMrr: delta(newMrrCents(cohort, period.current), newMrrCents(cohort, period.previous)),
    lostMrr: delta(lostMrrCents(cohort, period.current), lostMrrCents(cohort, period.previous)),
    received: delta(invoiceNow.paid.cents, invoicePrev.paid.cents),
    truncated: invoicesResult.truncated || tenantsResult.truncated,
  };

  // ─── Lojas ──────────────────────────────────────────────────────────────────
  const createdIn = (window: { from: string; to: string }) => cohort.filter((t) => t.createdAt >= window.from && t.createdAt < window.to).length;
  const cancelledIn = (window: { from: string; to: string }) => cohort.filter((t) => t.subscription?.cancelledAt && t.subscription.cancelledAt >= window.from && t.subscription.cancelledAt < window.to).length;
  const churn = churnPercent(cohort, period.current);
  const active = cohort.filter((t) => t.status !== "deleted" && !t.subscription?.cancelledAt).length;
  const stores: MetricsReport["stores"] = {
    active,
    monthly: storesByMonth(cohort, months),
    created: delta(createdIn(period.current), createdIn(period.previous)),
    cancelled: delta(cancelledIn(period.current), cancelledIn(period.previous)),
    churn: { percent: churn.percent, previousPercent: churnPercent(cohort, period.previous).percent, cancelled: churn.cancelled, base: churn.base },
    bySegment: countBy(cohort, (t) => t.segment, "Sem segmento"),
    byPlan: countBy(cohort, (t) => t.subscription?.planName, "Sem plano"),
  };

  // ─── Trial e ativação ────────────────────────────────────────────────────────
  const created = cohort.filter((t) => t.createdAt >= period.current.from && t.createdAt < period.current.to);
  const product = await tenantIdsWithProduct(db, created.map((t) => t.id));
  const allSales = filterSalesByChannel(salesResult.sales.filter((s) => cohortIds.has(s.tenantId)), undefined);
  const withSale = new Set(allSales.map((s) => s.tenantId));
  const firstSale = new Map<string, string>();
  for (const s of allSales) if (!firstSale.has(s.tenantId) || s.at < firstSale.get(s.tenantId)!) firstSale.set(s.tenantId, s.at);
  const activation: MetricsReport["activation"] = {
    funnel: buildFunnel({ created, withProduct: product.set, withSale }),
    funnelTruncated: product.truncated || salesResult.truncated,
    medianDaysToFirstSale: medianDaysToFirstSale(created, firstSale),
    cohorts: trialCohorts(cohort, months),
  };

  // ─── GMV ────────────────────────────────────────────────────────────────────
  const names = new Map(cohort.map((t) => [t.id, t.name]));
  const segmentOf = new Map(cohort.map((t) => [t.id, t.segment]));
  const gmv: MetricsReport["gmv"] = {
    totals: { current: gmvTotals(sales, period.current), previous: gmvTotals(sales, period.previous) },
    byChannel: gmvByChannelByMonth(sales, months),
    top: topStores(sales, period.current, names, 10),
    topSegments: topSegments(sales, period.current, segmentOf, 10),
    sellingByMonth: sellingStoresByMonth(allSales, months),
    truncated: salesResult.truncated,
  };

  // ─── Saúde operacional ───────────────────────────────────────────────────────
  const erroredConnections = connectionsResult.rows.filter((c) => cohortIds.has(c.tenant_id) && (c.status === "needs_reconnection" || (c.status === "connected" && c.sync_status === "failed")));
  const connectedStores = new Set(connectionsResult.rows.filter((c) => cohortIds.has(c.tenant_id) && c.status === "connected").map((c) => c.tenant_id));
  const withFeeRule = new Set(feeRulesResult.rows.map((r) => r.tenant_id));
  const operations: MetricsReport["operations"] = {
    channelErrors: { connections: erroredConnections.length, stores: new Set(erroredConnections.map((c) => c.tenant_id)).size },
    failedPayments: { count: invoiceNow.failed.count, cents: invoiceNow.failed.cents },
    storesWithoutFeeRule: [...connectedStores].filter((id) => !withFeeRule.has(id)).length,
  };

  // ─── Nota de saúde (K4) ──────────────────────────────────────────────────────
  const evaluated = cohort.filter((t) => t.status !== "deleted" && !t.subscription?.cancelledAt);
  const capped = evaluated.length > HEALTH_LIMIT;
  const healthInput = evaluated.slice(0, HEALTH_LIMIT).map((t) => ({ id: t.id, createdAt: t.createdAt, onboardingCompletedAt: t.onboardingCompletedAt, subscriptionStatus: t.subscription?.status ?? null }));
  const healthMap = await loadTenantHealth(healthInput, now);
  const views: TenantHealthView[] = [...healthMap.values()];
  const atRisk = sortByHealth(views.filter((v) => v.band === "risk").map((v) => ({ id: v.tenantId, name: names.get(v.tenantId) ?? "Loja", score: v.score, reason: v.mainReason }))).slice(0, 10);

  return {
    generatedAt: now.toISOString(),
    filters,
    period,
    months,
    totalStores: all.length,
    cohortSize: cohort.length,
    options: {
      plans: uniquePlans(all),
      segments: [...new Set(all.map((t) => t.segment?.trim()).filter((s): s is string => Boolean(s)))].sort((a, b) => a.localeCompare(b, "pt-BR")),
      stores: all.map((t) => ({ id: t.id, name: t.name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")).slice(0, 300),
    },
    revenue,
    stores,
    activation,
    gmv,
    operations,
    health: { distribution: countBands(views.map((v) => v.score)), evaluated: views.length, capped, atRisk },
    unavailable: UNAVAILABLE,
  };
}

function uniquePlans(tenants: readonly MetricsTenant[]): OptionItem[] {
  const map = new Map<string, string>();
  for (const t of tenants) if (t.subscription?.planId && t.subscription.planName) map.set(t.subscription.planId, t.subscription.planName);
  return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

