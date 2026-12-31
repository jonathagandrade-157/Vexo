import "server-only";

import {
  comparisonWindows,
  conversionPercent,
  daysSince,
  daysUntil,
  FAILED_PAYMENT_WINDOW_DAYS,
  INDICATOR_WINDOW_DAYS,
  sortChannelErrors,
  sortFailedPayments,
  sortOverdue,
  sortTrials,
  summarizeMrr,
  toCents,
  TRIALS_ENDING_WINDOW_DAYS,
  variation,
  type AttentionChannelError,
  type AttentionFailedPayment,
  type AttentionOverdue,
  type AttentionTrial,
  type BillingCycle,
  type MrrSummary,
  type Variation,
} from "@/features/master/attention";
import { ACCESS_SUBSCRIPTION_STATUSES, effectiveTrialStatus } from "@/features/master/trial-status";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * JON-266 D — dados da visão geral do MASTER.
 *
 * Só leitura, só o que já existe no banco, sem migration. Toda consulta passa pela RLS do usuário logado
 * (`is_platform_admin()` já libera tenants, trial_records, subscriptions, billing_invoices e sales_channel_connections
 * para a equipe da plataforma). Dinheiro (MRR, cobranças, valores) só é consultado para MASTER: SUPPORT_AGENT nunca
 * recebe esses números no HTML, porque a consulta nem roda.
 *
 * Limite de linhas: o PostgREST corta em 1.000 por resposta sem avisar. As somas (MRR, recebido) paginam de 1.000 em 1.000
 * até `MAX_ROWS`; se passar disso o resultado volta com `truncated: true` e a tela avisa, em vez de somar parte e chamar de total.
 */

const PAGE = 1000;
const MAX_ROWS = 20_000;
const LIST_LIMIT = 200;

type Db = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

async function fetchAll<T>(build: (from: number, to: number) => PageResult<T>, label: string): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) {
      console.error(`[master-overview] ${label}`, { error: error.message });
      throw new Error("Não foi possível carregar a visão geral.");
    }
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

function fail(label: string, error: { message: string } | null) {
  if (!error) return;
  console.error(`[master-overview] ${label}`, { error: error.message });
  throw new Error("Não foi possível carregar a visão geral.");
}

function one<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

export interface AttentionGroup<T> {
  items: T[];
  /** Total real do grupo (a lista mostra só os primeiros). */
  total: number;
  /** `true` quando o banco devolveu mais linhas do que a tela carrega. */
  capped: boolean;
}

export interface MasterAttention {
  overdue: AttentionGroup<AttentionOverdue>;
  failedPayments: AttentionGroup<AttentionFailedPayment>;
  channelErrors: AttentionGroup<AttentionChannelError>;
  trialsEnding: AttentionGroup<AttentionTrial>;
}

export interface CountIndicator {
  value: number;
  variation: Variation;
}
export interface PercentIndicator {
  /** `null` quando nenhum trial terminou no período (não existe taxa para calcular). */
  percent: number | null;
  ended: number;
  converted: number;
  /** Diferença em pontos percentuais contra os 30 dias anteriores; `null` quando um dos períodos não tem taxa. */
  deltaPoints: number | null;
}
export interface MoneyIndicators {
  mrr: MrrSummary;
  /** Soma de `billing_invoices` pagas nos últimos 30 dias, em centavos. */
  receivedCents: number;
  receivedVariation: Variation;
  /** Só no MRR: o banco não guarda o MRR de ontem, então não há como comparar. */
  mrrVariation: Variation;
  truncated: boolean;
}
export interface MasterIndicators {
  activeTenants: number;
  activeTrials: number;
  newTenants: CountIndicator;
  trialConversion: PercentIndicator;
  cancellations: CountIndicator;
  /** `null` para quem não é MASTER: os valores nem são consultados. */
  money: MoneyIndicators | null;
}

export interface MasterOverview {
  generatedAt: string;
  attention: MasterAttention;
  indicators: MasterIndicators;
}

function group<T>(items: T[], total: number, capped: boolean): AttentionGroup<T> {
  return { items, total, capped };
}

async function loadTrialsEnding(db: Db, now: Date): Promise<AttentionGroup<AttentionTrial>> {
  const endIso = new Date(now.getTime() + TRIALS_ENDING_WINDOW_DAYS * 86_400_000).toISOString();
  const { data, error } = await db
    .from("trial_records")
    .select("tenant_id, ends_at, tenants!inner(name, status, subscriptions(status))")
    .eq("status", "active")
    .gt("ends_at", now.toISOString())
    .lte("ends_at", endIso)
    .order("ends_at", { ascending: true })
    .limit(LIST_LIMIT);
  fail("trials que terminam", error);
  type Row = { tenant_id: string; ends_at: string; tenants: { name: string; status: string; subscriptions: { status: string } | { status: string }[] | null } | { name: string; status: string; subscriptions: { status: string } | { status: string }[] | null }[] | null };
  const items: AttentionTrial[] = [];
  for (const row of (data ?? []) as unknown as Row[]) {
    const tenant = one(row.tenants);
    if (!tenant || !["active", "pending"].includes(tenant.status)) continue;
    // Loja que já paga (assinatura com acesso) não está "com o trial acabando".
    const sub = one(tenant.subscriptions);
    if (sub && (ACCESS_SUBSCRIPTION_STATUSES as readonly string[]).includes(sub.status)) continue;
    items.push({ tenantId: row.tenant_id, tenantName: tenant.name, endsAt: row.ends_at, daysLeft: daysUntil(row.ends_at, now) });
  }
  const sorted = sortTrials(items);
  return group(sorted.slice(0, 5), sorted.length, (data ?? []).length >= LIST_LIMIT);
}

async function loadOverdue(db: Db, now: Date, withMoney: boolean): Promise<AttentionGroup<AttentionOverdue>> {
  const { data, error } = await db
    .from("subscriptions")
    .select("tenant_id, current_period_end, plans!subscriptions_plan_id_fkey(name), tenants(name)")
    .eq("status", "past_due")
    .limit(LIST_LIMIT);
  fail("assinaturas vencidas", error);
  type Row = { tenant_id: string; current_period_end: string | null; plans: { name: string } | { name: string }[] | null; tenants: { name: string } | { name: string }[] | null };
  const rows = (data ?? []) as unknown as Row[];
  const ids = rows.map((r) => r.tenant_id);
  const open = new Map<string, { due: string; cents: number }>();
  if (ids.length > 0) {
    const { data: invoices, error: invoiceError } = await db
      .from("billing_invoices")
      .select("tenant_id, amount, due_at")
      .in("status", ["PENDING", "FAILED"])
      .in("tenant_id", ids);
    fail("cobranças em aberto", invoiceError);
    for (const inv of (invoices ?? []) as unknown as { tenant_id: string; amount: number | string; due_at: string }[]) {
      const prev = open.get(inv.tenant_id);
      open.set(inv.tenant_id, {
        due: prev && prev.due < inv.due_at ? prev.due : inv.due_at,
        cents: (prev?.cents ?? 0) + toCents(Number(inv.amount)),
      });
    }
  }
  const items = rows.map<AttentionOverdue>((row) => {
    const invoice = open.get(row.tenant_id);
    const since = invoice?.due ?? row.current_period_end;
    return {
      tenantId: row.tenant_id,
      tenantName: one(row.tenants)?.name ?? "Loja",
      planName: one(row.plans)?.name ?? null,
      daysOverdue: since ? daysSince(since, now) : 0,
      amountCents: withMoney && invoice ? invoice.cents : null,
    };
  });
  const sorted = sortOverdue(items);
  return group(sorted.slice(0, 5), sorted.length, rows.length >= LIST_LIMIT);
}

async function loadFailedPayments(db: Db, now: Date): Promise<AttentionGroup<AttentionFailedPayment>> {
  const since = new Date(now.getTime() - FAILED_PAYMENT_WINDOW_DAYS * 86_400_000).toISOString();
  const { data, error, count } = await db
    .from("billing_invoices")
    .select("tenant_id, amount, failed_at, failure_reason, tenants(name)", { count: "exact" })
    .eq("status", "FAILED")
    .gte("failed_at", since)
    .order("failed_at", { ascending: true })
    .limit(LIST_LIMIT);
  fail("cobranças que falharam", error);
  type Row = { tenant_id: string; amount: number | string; failed_at: string | null; failure_reason: string | null; tenants: { name: string } | { name: string }[] | null };
  const items = ((data ?? []) as unknown as Row[]).map<AttentionFailedPayment>((row) => ({
    tenantId: row.tenant_id,
    tenantName: one(row.tenants)?.name ?? "Loja",
    failedAt: row.failed_at ?? since,
    amountCents: toCents(Number(row.amount)),
    reason: row.failure_reason ? row.failure_reason.slice(0, 80) : null,
  }));
  const sorted = sortFailedPayments(items);
  return group(sorted.slice(0, 5), count ?? sorted.length, (count ?? 0) > LIST_LIMIT);
}

async function loadChannelErrors(db: Db): Promise<AttentionGroup<AttentionChannelError>> {
  const { data, error, count } = await db
    .from("sales_channel_connections")
    .select("tenant_id, channel, status, sync_status, last_sync_error_code, last_sync_finished_at, updated_at, tenants(name)", { count: "exact" })
    .or("status.eq.needs_reconnection,and(status.eq.connected,sync_status.eq.failed)")
    .limit(LIST_LIMIT);
  fail("canais com erro", error);
  type Row = {
    tenant_id: string;
    channel: string;
    status: string;
    sync_status: string;
    last_sync_error_code: string | null;
    last_sync_finished_at: string | null;
    updated_at: string;
    tenants: { name: string } | { name: string }[] | null;
  };
  const items = ((data ?? []) as unknown as Row[]).map<AttentionChannelError>((row) => ({
    tenantId: row.tenant_id,
    tenantName: one(row.tenants)?.name ?? "Loja",
    channel: row.channel,
    kind: row.status === "needs_reconnection" ? "needs_reconnection" : "sync_failed",
    errorCode: row.last_sync_error_code,
    since: row.last_sync_finished_at ?? row.updated_at,
  }));
  const sorted = sortChannelErrors(items);
  return group(sorted.slice(0, 5), count ?? sorted.length, (count ?? 0) > LIST_LIMIT);
}

async function countTenantsCreated(db: Db, from: string, to: string): Promise<number> {
  const { count, error } = await db.from("tenants").select("id", { count: "exact", head: true }).gte("created_at", from).lt("created_at", to);
  fail("lojas novas", error);
  return count ?? 0;
}

async function countCancellations(db: Db, from: string, to: string): Promise<number> {
  const { count, error } = await db.from("subscriptions").select("id", { count: "exact", head: true }).gte("cancelled_at", from).lt("cancelled_at", to);
  fail("cancelamentos", error);
  return count ?? 0;
}

/** Trials que terminaram na janela e quantos deles hoje têm assinatura com acesso (mesma regra de `effectiveTrialStatus`). */
async function trialsEnded(db: Db, from: string, to: string, now: Date): Promise<{ ended: number; converted: number }> {
  const { rows } = await fetchAll<{ status: string; ends_at: string; tenants: { subscriptions: { status: string } | { status: string }[] | null } | { subscriptions: { status: string } | { status: string }[] | null }[] | null }>(
    (a, b) =>
      db
        .from("trial_records")
        .select("status, ends_at, tenants!inner(subscriptions(status))")
        .gte("ends_at", from)
        .lt("ends_at", to)
        .lte("ends_at", now.toISOString())
        .range(a, b) as unknown as PageResult<{ status: string; ends_at: string; tenants: { subscriptions: { status: string } | { status: string }[] | null } | { subscriptions: { status: string } | { status: string }[] | null }[] | null }>,
    "trials encerrados",
  );
  let converted = 0;
  for (const row of rows) {
    const sub = one(one(row.tenants)?.subscriptions);
    if (effectiveTrialStatus(row.status, row.ends_at, now, sub?.status ?? null) === "converted") converted += 1;
  }
  return { ended: rows.length, converted };
}

async function loadMoney(db: Db, now: Date): Promise<MoneyIndicators> {
  const windows = comparisonWindows(now, INDICATOR_WINDOW_DAYS);
  const subs = await fetchAll<{ status: string; billing_cycle: BillingCycle | null; plans: { monthly_price: number | string | null; yearly_price: number | string | null } | { monthly_price: number | string | null; yearly_price: number | string | null }[] | null }>(
    (a, b) =>
      db
        .from("subscriptions")
        .select("status, billing_cycle, plans!subscriptions_plan_id_fkey(monthly_price, yearly_price)")
        .eq("status", "active")
        .order("id", { ascending: true })
        .range(a, b) as unknown as PageResult<{ status: string; billing_cycle: BillingCycle | null; plans: { monthly_price: number | string | null; yearly_price: number | string | null } | { monthly_price: number | string | null; yearly_price: number | string | null }[] | null }>,
    "assinaturas ativas",
  );
  const mrr = summarizeMrr(
    subs.rows.map((row) => {
      const plan = one(row.plans);
      return {
        status: row.status,
        cycle: row.billing_cycle,
        prices: {
          monthlyPrice: plan?.monthly_price == null ? null : Number(plan.monthly_price),
          yearlyPrice: plan?.yearly_price == null ? null : Number(plan.yearly_price),
        },
      };
    }),
  );

  const paid = await fetchAll<{ amount: number | string; paid_at: string }>(
    (a, b) =>
      db
        .from("billing_invoices")
        .select("amount, paid_at")
        .eq("status", "PAID")
        .gte("paid_at", windows.previous.from)
        .lt("paid_at", windows.current.to)
        .order("paid_at", { ascending: true })
        .range(a, b) as unknown as PageResult<{ amount: number | string; paid_at: string }>,
    "cobranças pagas",
  );
  let current = 0;
  let previous = 0;
  for (const row of paid.rows) {
    const cents = toCents(Number(row.amount));
    if (row.paid_at >= windows.current.from) current += cents;
    else previous += cents;
  }
  return {
    mrr,
    receivedCents: current,
    receivedVariation: variation(current, previous),
    // O banco guarda só o estado atual das assinaturas: não existe MRR de 30 dias atrás para comparar.
    mrrVariation: { kind: "none" },
    truncated: subs.truncated || paid.truncated,
  };
}

/** `isMaster`: dinheiro (MRR, valores de cobrança) só é consultado para MASTER. */
export async function getMasterOverview(options: { isMaster: boolean; now?: Date }): Promise<MasterOverview> {
  const now = options.now ?? new Date();
  const db = await createSupabaseServerClient();
  const windows = comparisonWindows(now, INDICATOR_WINDOW_DAYS);

  const [trialsEnding, overdue, failedPayments, channelErrors, activeTenants, activeTrials, newCurrent, newPrevious, cancelCurrent, cancelPrevious, endedCurrent, endedPrevious, money] =
    await Promise.all([
      loadTrialsEnding(db, now),
      loadOverdue(db, now, options.isMaster),
      options.isMaster ? loadFailedPayments(db, now) : Promise.resolve(group<AttentionFailedPayment>([], 0, false)),
      loadChannelErrors(db),
      db.from("tenants").select("id", { count: "exact", head: true }).eq("status", "active"),
      db.from("trial_records").select("id", { count: "exact", head: true }).eq("status", "active").gt("ends_at", now.toISOString()),
      countTenantsCreated(db, windows.current.from, windows.current.to),
      countTenantsCreated(db, windows.previous.from, windows.previous.to),
      countCancellations(db, windows.current.from, windows.current.to),
      countCancellations(db, windows.previous.from, windows.previous.to),
      trialsEnded(db, windows.current.from, windows.current.to, now),
      trialsEnded(db, windows.previous.from, windows.previous.to, now),
      options.isMaster ? loadMoney(db, now) : Promise.resolve(null),
    ]);
  fail("lojas ativas", activeTenants.error);
  fail("trials ativos", activeTrials.error);

  const currentRate = conversionPercent(endedCurrent.ended, endedCurrent.converted);
  const previousRate = conversionPercent(endedPrevious.ended, endedPrevious.converted);

  return {
    generatedAt: now.toISOString(),
    attention: { overdue, failedPayments, channelErrors, trialsEnding },
    indicators: {
      activeTenants: activeTenants.count ?? 0,
      activeTrials: activeTrials.count ?? 0,
      newTenants: { value: newCurrent, variation: variation(newCurrent, newPrevious) },
      trialConversion: {
        percent: currentRate,
        ended: endedCurrent.ended,
        converted: endedCurrent.converted,
        // Sem taxa num dos períodos não há como comparar; com as duas, a diferença é em pontos percentuais.
        deltaPoints: currentRate === null || previousRate === null ? null : currentRate - previousRate,
      },
      cancellations: { value: cancelCurrent, variation: variation(cancelCurrent, cancelPrevious) },
      money,
    },
  };
}
