import "server-only";

import { toCents } from "@/features/master/attention";
import { computeHealth, HEALTH_RULES, type HealthBand, type HealthSignal, type HealthSignalResult } from "@/features/master/health";
import { chunk, fetchAll, IN_CHUNK, SOLD_STATUSES, UNSHIPPED_STATUSES, type PageResult } from "@/features/master/metrics/db";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * JON-266 K4 — leitura dos sinais da nota de saúde (fórmula em `features/master/health.ts`).
 *
 * Sem migration e sem chave de serviço: pedidos do site (`orders`), pedidos de marketplace (`sales_channel_orders`),
 * `products`, `sales_channel_connections` e `billing_invoices`, todos já liberados ao MASTER e ao suporte pela RLS
 * (`is_platform_admin()`). Só devolve nota, faixa e motivo: nenhum valor em dinheiro sai daqui, então o suporte vê a
 * nota sem ver receita. `pos_sales` (balcão) não tem política para a plataforma e fica de fora.
 */

const DAY_MS = 86_400_000;

type Db = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface HealthTenantInput {
  id: string;
  createdAt: string;
  onboardingCompletedAt: string | null;
  subscriptionStatus: string | null;
}

export interface TenantHealthView {
  tenantId: string;
  score: number;
  band: HealthBand;
  mainReason: string | null;
  missing: HealthSignal[];
  /** Cada sinal com o peso, o que tirou da nota e a frase do motivo (card "Saúde" no detalhe da loja). */
  signals: HealthSignalResult[];
}

interface SaleRow {
  tenantId: string;
  cents: number;
  at: string;
}

async function loadChunk(db: Db, ids: string[], now: Date) {
  const nowIso = now.toISOString();
  const lookbackIso = new Date(now.getTime() - HEALTH_RULES.lookbackDays * DAY_MS).toISOString();
  const overdueIso = new Date(now.getTime() - HEALTH_RULES.overdueAfterDays * DAY_MS).toISOString();
  const failedSinceIso = new Date(now.getTime() - 30 * DAY_MS).toISOString();

  const [sales, channelSales, overdue, channelOverdue, products, errors, failed] = await Promise.all([
    fetchAll<{ tenant_id: string; total: number | string; created_at: string }>(
      (a, b) =>
        db.from("orders").select("tenant_id, total, created_at").in("tenant_id", ids).in("status", [...SOLD_STATUSES]).gte("created_at", lookbackIso).lt("created_at", nowIso).order("created_at", { ascending: false }).range(a, b) as unknown as PageResult<{ tenant_id: string; total: number | string; created_at: string }>,
      "pedidos do site",
    ),
    fetchAll<{ tenant_id: string; total_amount: number | string | null; paid_amount: number | string | null; currency: string | null; ordered_at: string; external_closed_at: string | null }>(
      (a, b) =>
        db.from("sales_channel_orders").select("tenant_id, total_amount, paid_amount, currency, ordered_at, external_closed_at").in("tenant_id", ids).in("vexo_status", [...SOLD_STATUSES]).gte("ordered_at", lookbackIso).lt("ordered_at", nowIso).order("ordered_at", { ascending: false }).range(a, b) as unknown as PageResult<{ tenant_id: string; total_amount: number | string | null; paid_amount: number | string | null; currency: string | null; ordered_at: string; external_closed_at: string | null }>,
      "pedidos de marketplace",
    ),
    fetchAll<{ tenant_id: string }>(
      (a, b) => db.from("orders").select("tenant_id").in("tenant_id", ids).in("status", [...UNSHIPPED_STATUSES]).lt("created_at", overdueIso).order("created_at", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string }>,
      "pedidos do site atrasados",
    ),
    fetchAll<{ tenant_id: string }>(
      (a, b) => db.from("sales_channel_orders").select("tenant_id").in("tenant_id", ids).in("vexo_status", [...UNSHIPPED_STATUSES]).lt("ordered_at", overdueIso).order("ordered_at", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string }>,
      "pedidos de marketplace atrasados",
    ),
    fetchAll<{ tenant_id: string }>(
      (a, b) => db.from("products").select("tenant_id").in("tenant_id", ids).eq("status", "active").order("id", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string }>,
      "produtos ativos",
    ),
    fetchAll<{ tenant_id: string }>(
      (a, b) => db.from("sales_channel_connections").select("tenant_id").in("tenant_id", ids).or("status.eq.needs_reconnection,and(status.eq.connected,sync_status.eq.failed)").order("id", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string }>,
      "canais com erro",
    ),
    fetchAll<{ tenant_id: string }>(
      (a, b) => db.from("billing_invoices").select("tenant_id").in("tenant_id", ids).eq("status", "FAILED").gte("failed_at", failedSinceIso).order("id", { ascending: true }).range(a, b) as unknown as PageResult<{ tenant_id: string }>,
      "cobranças falhadas",
    ),
  ]);
  return { sales, channelSales, overdue, channelOverdue, products, errors, failed };
}

/**
 * Nota de cada loja pedida. Lê em blocos de 100 lojas (o `.in()` vai na URL). Bloco cortado no limite de leitura
 * devolve as lojas dele com os sinais de pedido "sem dado" (a nota se reescala; ver `computeHealth`).
 */
export async function loadTenantHealth(tenants: readonly HealthTenantInput[], now: Date = new Date()): Promise<Map<string, TenantHealthView>> {
  const out = new Map<string, TenantHealthView>();
  if (tenants.length === 0) return out;
  const db = await createSupabaseServerClient();
  const nowMs = now.getTime();
  const currentFrom = nowMs - 30 * DAY_MS;

  const blocks = chunk(tenants, IN_CHUNK);
  const loaded = await Promise.all(blocks.map((block) => loadChunk(db, block.map((t) => t.id), now)));

  blocks.forEach((block, index) => {
    const data = loaded[index]!;
    const sales = new Map<string, SaleRow[]>();
    const push = (tenantId: string, cents: number, at: string) => {
      const list = sales.get(tenantId) ?? [];
      list.push({ tenantId, cents, at });
      sales.set(tenantId, list);
    };
    for (const row of data.sales.rows) push(row.tenant_id, toCents(Number(row.total)), row.created_at);
    for (const row of data.channelSales.rows) {
      if (row.currency && row.currency.toUpperCase() !== "BRL") continue;
      push(row.tenant_id, toCents(Number(row.paid_amount ?? row.total_amount ?? 0)), row.external_closed_at ?? row.ordered_at);
    }
    const count = (rows: { tenant_id: string }[]) => {
      const map = new Map<string, number>();
      for (const row of rows) map.set(row.tenant_id, (map.get(row.tenant_id) ?? 0) + 1);
      return map;
    };
    const overdue = count([...data.overdue.rows, ...data.channelOverdue.rows]);
    const products = count(data.products.rows);
    const erroredChannels = new Set(data.errors.rows.map((r) => r.tenant_id));
    const failedBilling = new Set(data.failed.rows.map((r) => r.tenant_id));

    const ordersTruncated = data.sales.truncated || data.channelSales.truncated;
    const overdueTruncated = data.overdue.truncated || data.channelOverdue.truncated;

    for (const tenant of block) {
      const rows = sales.get(tenant.id) ?? [];
      let current = 0;
      let previous = 0;
      let last = 0;
      for (const row of rows) {
        const at = Date.parse(row.at);
        if (at >= currentFrom) current += row.cents;
        else previous += row.cents;
        if (at > last) last = at;
      }
      const result = computeHealth({
        ageDays: Math.max(0, Math.floor((nowMs - Date.parse(tenant.createdAt)) / DAY_MS)),
        salesCurrentCents: ordersTruncated ? null : current,
        salesPreviousCents: ordersTruncated ? null : previous,
        daysSinceLastOrder: last > 0 ? Math.max(0, Math.floor((nowMs - last) / DAY_MS)) : null,
        ordersKnown: !ordersTruncated,
        overdueOrders: overdueTruncated ? null : (overdue.get(tenant.id) ?? 0),
        activeProducts: data.products.truncated ? null : (products.get(tenant.id) ?? 0),
        channelError: erroredChannels.has(tenant.id),
        failedBilling: failedBilling.has(tenant.id) || tenant.subscriptionStatus === "past_due",
        onboardingComplete: tenant.onboardingCompletedAt !== null,
      });
      out.set(tenant.id, { tenantId: tenant.id, score: result.score, band: result.band, mainReason: result.mainReason, missing: result.missing, signals: result.signals });
    }
  });
  return out;
}

export interface AtRiskStore {
  id: string;
  name: string;
  score: number;
  reason: string | null;
}

export interface AtRiskSummary {
  items: AtRiskStore[];
  /** Quantas das lojas avaliadas estão em risco. */
  total: number;
  evaluated: number;
  /** `true` quando há mais lojas ativas do que o limite de avaliação. */
  capped: boolean;
}

const AT_RISK_EVALUATION_CAP = 500;

/**
 * Bloco "Lojas em risco" da visão geral (K4): as lojas ativas (das mais novas, até 500) com nota abaixo de 50, da menor nota
 * para cima. Só nome, nota e motivo: nenhum valor em dinheiro, então o suporte também vê.
 */
export async function loadAtRiskStores(options: { now?: Date; limit?: number } = {}): Promise<AtRiskSummary> {
  const now = options.now ?? new Date();
  const db = await createSupabaseServerClient();
  const { data, error } = await db
    .from("tenants")
    .select("id, name, created_at, onboarding_completed_at, subscriptions(status, cancelled_at)")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(AT_RISK_EVALUATION_CAP + 1);
  if (error) {
    console.error("[master-health] lojas ativas", { error: error.message });
    throw new Error("Não foi possível carregar a saúde das lojas.");
  }
  type Row = { id: string; name: string; created_at: string; onboarding_completed_at: string | null; subscriptions: { status: string; cancelled_at: string | null } | { status: string; cancelled_at: string | null }[] | null };
  const rows = ((data ?? []) as unknown as Row[])
    .map((row) => ({ row, sub: Array.isArray(row.subscriptions) ? (row.subscriptions[0] ?? null) : row.subscriptions }))
    .filter(({ sub }) => !sub?.cancelled_at);
  const capped = rows.length > AT_RISK_EVALUATION_CAP;
  const evaluated = rows.slice(0, AT_RISK_EVALUATION_CAP);
  const health = await loadTenantHealth(
    evaluated.map(({ row, sub }) => ({ id: row.id, createdAt: row.created_at, onboardingCompletedAt: row.onboarding_completed_at, subscriptionStatus: sub?.status ?? null })),
    now,
  );
  const names = new Map(evaluated.map(({ row }) => [row.id, row.name]));
  const risky = [...health.values()]
    .filter((view) => view.band === "risk")
    .map((view) => ({ id: view.tenantId, name: names.get(view.tenantId) ?? "Loja", score: view.score, reason: view.mainReason }))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name, "pt-BR"));
  return { items: risky.slice(0, options.limit ?? 5), total: risky.length, evaluated: evaluated.length, capped };
}
