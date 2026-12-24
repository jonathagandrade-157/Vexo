import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ChannelStockStatus } from "./stock-schema";
import { SALES_CHANNELS, VEXO_ORDER_STATUSES, type ConnectionStatus, type ConnectionSyncStatus, type SalesChannel, type VexoOrderStatus } from "@/lib/sales-channels/types";

/**
 * Leituras do painel com o cliente de SESSÃO: a RLS
 * (`sales_channels.view`) garante que uma loja só enxerga as próprias
 * conexões e pedidos, mesmo que o filtro por `tenant_id` falte aqui. Nenhum
 * campo de credencial existe nestas tabelas.
 */

export interface SalesChannelConnectionView {
  id: string;
  channel: SalesChannel;
  status: ConnectionStatus;
  externalAccountId: string;
  externalAccountName: string | null;
  connectedAt: string;
  syncStatus: ConnectionSyncStatus;
  lastSyncStartedAt: string | null;
  lastSyncFinishedAt: string | null;
  lastSuccessfulSyncAt: string | null;
  lastSyncErrorCode: string | null;
  catalogSyncedAt: string | null;
  catalogErrorCode: string | null;
}

export async function listSalesChannelConnections(tenantId: string): Promise<SalesChannelConnectionView[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("sales_channel_connections")
    .select(
      "id, channel, status, external_account_id, external_account_name, connected_at, sync_status, last_sync_started_at, last_sync_finished_at, last_successful_sync_at, last_sync_error_code, catalog_synced_at, catalog_error_code",
    )
    .eq("tenant_id", tenantId);
  if (error) throw new Error("Não foi possível carregar os canais de venda.");
  return (data ?? []).map((row) => ({
    id: row.id,
    channel: row.channel,
    status: row.status,
    externalAccountId: row.external_account_id,
    externalAccountName: row.external_account_name,
    connectedAt: row.connected_at,
    syncStatus: row.sync_status,
    lastSyncStartedAt: row.last_sync_started_at,
    lastSyncFinishedAt: row.last_sync_finished_at,
    lastSuccessfulSyncAt: row.last_successful_sync_at,
    lastSyncErrorCode: row.last_sync_error_code,
    catalogSyncedAt: row.catalog_synced_at,
    catalogErrorCode: row.catalog_error_code,
  }));
}

export async function countChannelListings(connectionId: string): Promise<number> {
  const supabase = await createSupabaseServerClient();
  const { count } = await supabase
    .from("sales_channel_listings")
    .select("id", { count: "exact", head: true })
    .eq("connection_id", connectionId)
    .eq("present", true);
  return count ?? 0;
}

export const CHANNEL_ORDER_PERIODS = ["7d", "30d", "90d", "365d"] as const;
export type ChannelOrderPeriod = (typeof CHANNEL_ORDER_PERIODS)[number];
export const CHANNEL_ORDER_PERIOD_LABELS: Record<ChannelOrderPeriod, string> = {
  "7d": "Últimos 7 dias",
  "30d": "Últimos 30 dias",
  "90d": "Últimos 90 dias",
  "365d": "Últimos 12 meses",
};
const PERIOD_DAYS: Record<ChannelOrderPeriod, number> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };

/** "unmapped" filtra pedidos cujo status original não tem correspondência no VEXO. */
export type ChannelOrderStatusFilter = VexoOrderStatus | "unmapped";

export interface ChannelOrderFilters {
  channel?: SalesChannel;
  status?: ChannelOrderStatusFilter;
  period?: ChannelOrderPeriod;
  /** "attention" = pedidos com estoque pendente, em revisão ou com erro. */
  stock?: "attention";
  page: number;
}

export function parseChannelOrderFilters(params: { channel?: string; status?: string; period?: string; stock?: string; page?: string }): ChannelOrderFilters {
  const channel = (SALES_CHANNELS as readonly string[]).includes(params.channel ?? "") ? (params.channel as SalesChannel) : undefined;
  const status =
    params.status === "unmapped" || (VEXO_ORDER_STATUSES as readonly string[]).includes(params.status ?? "")
      ? (params.status as ChannelOrderStatusFilter)
      : undefined;
  const period = (CHANNEL_ORDER_PERIODS as readonly string[]).includes(params.period ?? "") ? (params.period as ChannelOrderPeriod) : undefined;
  const pageNumber = Number(params.page);
  const stock = params.stock === "attention" ? "attention" : undefined;
  return { channel, status, period, stock, page: Number.isInteger(pageNumber) && pageNumber > 0 ? pageNumber : 1 };
}

export interface ChannelOrderItemView {
  title: string;
  variationLabel: string | null;
  sellerSku: string | null;
  quantity: number;
}

export interface ChannelOrderView {
  id: string;
  channel: SalesChannel;
  storeName: string | null;
  externalOrderId: string;
  externalPackId: string | null;
  externalStatus: string;
  vexoStatus: VexoOrderStatus | null;
  totalAmount: number | null;
  currency: string | null;
  orderedAt: string;
  itemCount: number;
  items: ChannelOrderItemView[];
  stockStatus: ChannelStockStatus;
  stockReason: string | null;
}

export const CHANNEL_ORDERS_PAGE_SIZE = 25;

export async function listChannelOrders(
  tenantId: string,
  filters: ChannelOrderFilters,
  now: Date = new Date(),
): Promise<{ orders: ChannelOrderView[]; total: number; pageCount: number }> {
  const supabase = await createSupabaseServerClient();
  const from = (filters.page - 1) * CHANNEL_ORDERS_PAGE_SIZE;
  let query = supabase
    .from("sales_channel_orders")
    .select(
      "id, channel, external_order_id, external_pack_id, external_status, vexo_status, total_amount, currency, ordered_at, item_count, stock_status, stock_reason, sales_channel_connections(external_account_name), sales_channel_order_items(title, variation_label, seller_sku, quantity, position)",
      { count: "exact" },
    )
    .eq("tenant_id", tenantId)
    .order("ordered_at", { ascending: false })
    .range(from, from + CHANNEL_ORDERS_PAGE_SIZE - 1);

  if (filters.channel) query = query.eq("channel", filters.channel);
  if (filters.status === "unmapped") query = query.is("vexo_status", null);
  else if (filters.status) query = query.eq("vexo_status", filters.status);
  if (filters.stock === "attention") query = query.in("stock_status", ["pending", "review", "error"]);
  if (filters.period) {
    query = query.gte("ordered_at", new Date(now.getTime() - PERIOD_DAYS[filters.period] * 86_400_000).toISOString());
  }

  const { data, count, error } = await query;
  if (error) throw new Error("Não foi possível carregar os pedidos dos canais.");
  const total = count ?? 0;

  type Row = {
    id: string;
    channel: SalesChannel;
    external_order_id: string;
    external_pack_id: string | null;
    external_status: string;
    vexo_status: VexoOrderStatus | null;
    total_amount: number | string | null;
    currency: string | null;
    ordered_at: string;
    item_count: number;
    stock_status: ChannelStockStatus;
    stock_reason: string | null;
    sales_channel_connections: { external_account_name: string | null } | { external_account_name: string | null }[] | null;
    sales_channel_order_items: { title: string; variation_label: string | null; seller_sku: string | null; quantity: number; position: number }[] | null;
  };

  const orders = ((data ?? []) as Row[]).map((row) => {
    const connection = Array.isArray(row.sales_channel_connections) ? row.sales_channel_connections[0] : row.sales_channel_connections;
    const items = [...(row.sales_channel_order_items ?? [])]
      .sort((a, b) => a.position - b.position)
      .map((item) => ({ title: item.title, variationLabel: item.variation_label, sellerSku: item.seller_sku, quantity: item.quantity }));
    return {
      id: row.id,
      channel: row.channel,
      storeName: connection?.external_account_name ?? null,
      externalOrderId: row.external_order_id,
      externalPackId: row.external_pack_id,
      externalStatus: row.external_status,
      vexoStatus: row.vexo_status,
      totalAmount: row.total_amount === null ? null : Number(row.total_amount),
      currency: row.currency,
      orderedAt: row.ordered_at,
      itemCount: row.item_count,
      items,
      stockStatus: row.stock_status,
      stockReason: row.stock_reason,
    };
  });

  return { orders, total, pageCount: Math.max(1, Math.ceil(total / CHANNEL_ORDERS_PAGE_SIZE)) };
}
