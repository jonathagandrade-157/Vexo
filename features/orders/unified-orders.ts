import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { MarginOrderRow } from "@/features/margin/margin-data";
import { ORDER_STATUS_LABELS, ORDER_STATUSES, type OrderStatus } from "./schema";
import {
  mergeOrderRows,
  rowsNeededPerSource,
  sourcesForScope,
  type OrderChannelKey,
  type OrderScope,
  type OrderStatusTone,
  type ProfitCell,
  type SourceAccess,
  type UnifiedOrderRow,
} from "./unified-orders-logic";

/**
 * JON-266 F — leitura da lista única de pedidos: site (`orders`), balcão
 * (`pos_sales`) e marketplaces (`sales_channel_orders`). Nenhuma tabela nova:
 * cada fonte é lida com a sessão da pessoa (RLS) e escopada ao tenant.
 * "Sobrou", Nota e Etiqueta vêm das mesmas peças das telas de detalhe
 * (`sale_margins` + `margin_report`, `fiscal_documents`, `fulfillments`), em
 * consultas em lote para a página inteira (nunca uma por linha).
 */
export const UNIFIED_PAGE_SIZE = 20;
export const MAX_MIXED_PAGES = 25;

const STATUS_TONE: Record<OrderStatus, OrderStatusTone> = {
  PENDING: "neutral",
  PAID: "brand",
  PREPARING: "warning",
  SHIPPED: "neutral",
  DELIVERED: "success",
  CANCELLED: "critical",
};

const CHANNEL_KEYS: readonly string[] = ["mercadolivre", "shopee", "tiktokshop"];

export interface UnifiedOrdersAccess extends SourceAccess {
  margin: boolean;
  fiscal: boolean;
  fulfillment: boolean;
}

export interface UnifiedOrdersQuery {
  scope: OrderScope;
  q?: string;
  /** Situação (mesmo vocabulário do pedido do site e do canal). */
  status?: OrderStatus;
  /** Só na aba Marketplaces: um canal específico. */
  channel?: string;
  page: number;
}

export interface UnifiedOrderView extends UnifiedOrderRow {
  /** `null` = a pessoa não tem permissão de ver lucro: a coluna nem aparece. */
  profit: ProfitCell | null;
  noteHref: string | null;
  labelHref: string | null;
}

export interface UnifiedOrdersResult {
  rows: UnifiedOrderView[];
  /** Total da aba atual (com a busca e a situação aplicadas). */
  total: number;
  pageCount: number;
  /** Alguma fonte falhou: a tela diz que a lista pode estar incompleta, nunca "nenhum pedido". */
  failedSources: Array<"site" | "balcao" | "marketplaces">;
}

function cleanTerm(raw: string | undefined): string {
  return (raw ?? "")
    .replace(/[,()]/g, " ")
    .replace(/[%_\\]/g, (c) => `\\${c}`)
    .trim()
    .slice(0, 100);
}

export function parseOrderStatus(raw: string | undefined): OrderStatus | undefined {
  return (ORDER_STATUSES as readonly string[]).includes(raw ?? "") ? (raw as OrderStatus) : undefined;
}

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

async function readSite(supabase: Supabase, tenantId: string, q: UnifiedOrdersQuery, limit: number) {
  let query = supabase
    .from("orders")
    .select("id, order_number, customer_name, total, status, created_at", { count: "exact" })
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(limit);
  const term = cleanTerm(q.q);
  if (term) query = query.or(`order_number.ilike.%${term}%,customer_name.ilike.%${term}%,customer_email.ilike.%${term}%,customer_phone.ilike.%${term}%`);
  if (q.status) query = query.eq("status", q.status);
  const { data, count, error } = await query;
  if (error) return null;
  const rows: UnifiedOrderRow[] = ((data ?? []) as Array<{ id: string; order_number: string; customer_name: string; total: number | string; status: OrderStatus; created_at: string }>).map((o) => ({
    key: `site:${o.id}`,
    kind: "site",
    id: o.id,
    reference: o.order_number,
    channel: "site",
    customer: o.customer_name,
    total: Number(o.total),
    currency: null,
    orderedAt: o.created_at,
    statusLabel: ORDER_STATUS_LABELS[o.status],
    statusTone: STATUS_TONE[o.status],
    href: `/painel/pedidos/${o.id}`,
    source: { type: "site_order", id: o.id },
  }));
  return { rows, count: count ?? 0 };
}

async function readBalcao(supabase: Supabase, tenantId: string, q: UnifiedOrdersQuery, limit: number) {
  // Venda de balcão não tem a situação de um pedido (já nasce concluída): com filtro de situação ela não entra.
  if (q.status) return { rows: [] as UnifiedOrderRow[], count: 0 };
  let query = supabase
    .from("pos_sales")
    .select("id, sale_number, total, created_at", { count: "exact" })
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(limit);
  const term = cleanTerm(q.q);
  if (term) query = query.ilike("sale_number", `%${term}%`);
  const { data, count, error } = await query;
  if (error) return null;
  const rows: UnifiedOrderRow[] = ((data ?? []) as Array<{ id: string; sale_number: string; total: number | string; created_at: string }>).map((s) => ({
    key: `balcao:${s.id}`,
    kind: "balcao",
    id: s.id,
    reference: s.sale_number,
    channel: "balcao",
    customer: "Consumidor (balcão)",
    total: Number(s.total),
    currency: null,
    orderedAt: s.created_at,
    statusLabel: "Concluída",
    statusTone: "success",
    href: `/painel/pdv/vendas/${s.id}`,
    source: { type: "pos_sale", id: s.id },
  }));
  return { rows, count: count ?? 0 };
}

async function readMarketplaces(supabase: Supabase, tenantId: string, q: UnifiedOrdersQuery, limit: number, channelOverride?: string) {
  let query = supabase
    .from("sales_channel_orders")
    .select("id, channel, external_order_id, external_status, vexo_status, total_amount, currency, ordered_at, sales_channel_connections(external_account_name)", { count: "exact" })
    .eq("tenant_id", tenantId)
    .order("ordered_at", { ascending: false })
    .limit(limit);
  const term = cleanTerm(q.q);
  if (term) query = query.ilike("external_order_id", `%${term}%`);
  if (q.status) query = query.eq("vexo_status", q.status);
  const channel = channelOverride ?? q.channel;
  if (channel && CHANNEL_KEYS.includes(channel)) query = query.eq("channel", channel);
  const { data, count, error } = await query;
  if (error) return null;
  type Row = {
    id: string;
    channel: OrderChannelKey;
    external_order_id: string;
    external_status: string;
    vexo_status: OrderStatus | null;
    total_amount: number | string | null;
    currency: string | null;
    ordered_at: string;
    sales_channel_connections: { external_account_name: string | null } | { external_account_name: string | null }[] | null;
  };
  const rows: UnifiedOrderRow[] = ((data ?? []) as Row[]).map((o) => {
    const connection = Array.isArray(o.sales_channel_connections) ? o.sales_channel_connections[0] : o.sales_channel_connections;
    return {
      key: `canal:${o.id}`,
      kind: "canal",
      id: o.id,
      reference: o.external_order_id,
      channel: o.channel,
      customer: connection?.external_account_name ?? "Conta conectada",
      total: o.total_amount === null ? null : Number(o.total_amount),
      currency: o.currency,
      orderedAt: o.ordered_at,
      statusLabel: o.vexo_status ? ORDER_STATUS_LABELS[o.vexo_status] : "Sem correspondência",
      statusTone: o.vexo_status ? STATUS_TONE[o.vexo_status] : "neutral",
      href: `/painel/canais/pedidos/${o.id}`,
      source: { type: "channel_order", id: o.id },
    };
  });
  return { rows, count: count ?? 0 };
}

/** Lucro, Nota e Etiqueta da página, em lote. */
async function decorate(supabase: Supabase, tenantId: string, rows: UnifiedOrderRow[], access: UnifiedOrdersAccess): Promise<UnifiedOrderView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.source.id);

  const profitBySource = new Map<string, ProfitCell>();
  if (access.margin) {
    const margins = await supabase.from("sale_margins").select("id, source_type, source_id").eq("tenant_id", tenantId).in("source_id", ids);
    if (margins.error) {
      for (const row of rows) profitBySource.set(row.source.id, { kind: "error" });
    } else {
      const marginIdBySource = new Map((margins.data ?? []).map((m) => [`${m.source_type}:${m.source_id}`, m.id as string]));
      const times = rows.map((r) => Date.parse(r.orderedAt));
      const day = 86_400_000;
      const from = new Date(Math.min(...times) - day).toISOString().slice(0, 10);
      const to = new Date(Math.max(...times) + 2 * day).toISOString().slice(0, 10);
      const report = await supabase.rpc("margin_report", { p_tenant_id: tenantId, p_from: from, p_to: to, p_channel: null });
      const byMargin = new Map<string, MarginOrderRow>();
      for (const o of ((report.data as { orders?: MarginOrderRow[] } | null)?.orders ?? [])) byMargin.set(o.margin_id, o);
      for (const row of rows) {
        const marginId = marginIdBySource.get(`${row.source.type}:${row.source.id}`);
        if (!marginId) {
          profitBySource.set(row.source.id, { kind: "pending" });
          continue;
        }
        const margin = byMargin.get(marginId);
        if (report.error || !margin) profitBySource.set(row.source.id, { kind: "error" });
        else if (margin.missing_cost_lines > 0) profitBySource.set(row.source.id, { kind: "incomplete" });
        else profitBySource.set(row.source.id, { kind: "value", cents: margin.contribution_cents });
      }
    }
  }

  const noteBySource = new Map<string, string>();
  if (access.fiscal) {
    const { data } = await supabase.from("fiscal_documents").select("id, source_id, created_at").eq("tenant_id", tenantId).in("source_id", ids).order("created_at", { ascending: false });
    for (const d of (data ?? []) as Array<{ id: string; source_id: string }>) if (!noteBySource.has(d.source_id)) noteBySource.set(d.source_id, `/painel/fiscal/${d.id}`);
  }

  const labelBySource = new Map<string, string>();
  if (access.fulfillment) {
    const { data } = await supabase
      .from("fulfillments")
      .select("id, source_id, fulfillment_packages(id, method, label_generated_at)")
      .eq("tenant_id", tenantId)
      .in("source_id", ids);
    for (const f of (data ?? []) as unknown as Array<{ id: string; source_id: string; fulfillment_packages: Array<{ id: string; method: string; label_generated_at: string | null }> }>) {
      const pkg = f.fulfillment_packages.find((p) => p.method === "shipping");
      labelBySource.set(f.source_id, pkg ? `/painel/expedicao/etiqueta/${pkg.id}` : `/painel/expedicao/${f.id}`);
    }
  }

  return rows.map((row) => ({
    ...row,
    profit: access.margin ? (profitBySource.get(row.source.id) ?? { kind: "pending" }) : null,
    noteHref: noteBySource.get(row.source.id) ?? null,
    labelHref: labelBySource.get(row.source.id) ?? null,
  }));
}

export async function listUnifiedOrders(tenantId: string, query: UnifiedOrdersQuery, access: UnifiedOrdersAccess): Promise<UnifiedOrdersResult> {
  const supabase = await createSupabaseServerClient();
  const wanted = sourcesForScope(query.scope, access);
  const limit = rowsNeededPerSource(query.page, UNIFIED_PAGE_SIZE);
  const failedSources: UnifiedOrdersResult["failedSources"] = [];

  const [site, balcao, marketplaces] = await Promise.all([
    wanted.site ? readSite(supabase, tenantId, query, limit) : null,
    wanted.balcao ? readBalcao(supabase, tenantId, query, limit) : null,
    wanted.marketplaces ? readMarketplaces(supabase, tenantId, query, limit) : null,
  ]);
  if (wanted.site && !site) failedSources.push("site");
  if (wanted.balcao && !balcao) failedSources.push("balcao");
  if (wanted.marketplaces && !marketplaces) failedSources.push("marketplaces");

  const counts = { site: site?.count ?? 0, balcao: balcao?.count ?? 0, marketplaces: marketplaces?.count ?? 0 };
  const total = counts.site + counts.balcao + counts.marketplaces;
  const pageRows = mergeOrderRows([site?.rows ?? [], balcao?.rows ?? [], marketplaces?.rows ?? []], query.page, UNIFIED_PAGE_SIZE);
  const rows = await decorate(supabase, tenantId, pageRows, access);
  // A lista misturada busca page × tamanho de cada fonte; passada a 25.ª página o filtro (busca ou situação) é o caminho.
  const pageCount = Math.max(1, Math.ceil(total / UNIFIED_PAGE_SIZE));
  return { rows, total, pageCount: query.scope === "todos" ? Math.min(pageCount, MAX_MIXED_PAGES) : pageCount, failedSources };
}

/** Contagem de cada aba, sem filtro: o número ao lado do nome da aba. `null` = a leitura daquela fonte falhou (a aba fica sem número). */
export async function getScopeCounts(
  tenantId: string,
  access: SourceAccess,
): Promise<{ todos: number | null; site: number | null; balcao: number | null; marketplaces: number | null }> {
  const supabase = await createSupabaseServerClient();
  const query: UnifiedOrdersQuery = { scope: "todos", page: 1 };
  const [site, balcao, marketplaces] = await Promise.all([
    access.site ? readSite(supabase, tenantId, query, 1) : null,
    access.balcao ? readBalcao(supabase, tenantId, query, 1) : null,
    access.marketplaces ? readMarketplaces(supabase, tenantId, query, 1) : null,
  ]);
  const pick = (enabled: boolean, result: { count: number } | null): number | null => (enabled ? (result ? result.count : null) : 0);
  const counts = { site: pick(access.site, site), balcao: pick(access.balcao, balcao), marketplaces: pick(access.marketplaces, marketplaces) };
  const parts = Object.values(counts);
  return { ...counts, todos: parts.some((n) => n === null) ? null : parts.reduce<number>((sum, n) => sum + (n ?? 0), 0) };
}
