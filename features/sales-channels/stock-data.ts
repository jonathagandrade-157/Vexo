import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { SalesChannel, VexoOrderStatus } from "@/lib/sales-channels/types";
import type { ChannelStockStatus } from "./stock-schema";

/**
 * Leituras do estoque dos canais com o cliente de SESSÃO: a RLS
 * (`sales_channels.view`) limita tudo à loja do usuário.
 */

export interface StockActivationView {
  id: string;
  startedAt: string;
  startedByName: string | null;
  endedAt: string | null;
  endedByName: string | null;
}

export async function listStockActivations(connectionId: string): Promise<StockActivationView[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase
    .from("sales_channel_stock_activations")
    .select("id, started_at, started_by_name, ended_at, ended_by_name")
    .eq("connection_id", connectionId)
    .order("started_at", { ascending: false })
    .limit(20);
  if (error) throw new Error("Não foi possível carregar a atualização de estoque.");
  return (data ?? []).map((r) => ({
    id: r.id,
    startedAt: r.started_at,
    startedByName: r.started_by_name,
    endedAt: r.ended_at,
    endedByName: r.ended_by_name,
  }));
}

export async function countStockAttention(tenantId: string, connectionId?: string): Promise<{ pending: number; review: number }> {
  const supabase = await createSupabaseServerClient();
  const base = () => {
    const q = supabase.from("sales_channel_orders").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
    return connectionId ? q.eq("connection_id", connectionId) : q;
  };
  const [pending, review] = await Promise.all([base().in("stock_status", ["pending", "error"]), base().eq("stock_status", "review")]);
  return { pending: pending.count ?? 0, review: review.count ?? 0 };
}

export interface StockLineView {
  id: string;
  externalItemId: string;
  externalVariationId: string;
  title: string;
  variationLabel: string | null;
  sellerSku: string | null;
  quantity: number;
  present: boolean;
  status: string;
  reason: string | null;
  link: {
    productId: string;
    variantId: string | null;
    productName: string | null;
    variantLabel: string | null;
    confirmedByName: string | null;
    confirmedAt: string;
  } | null;
}

export interface StockMovementView {
  id: string;
  kind: "sale" | "reversal";
  productName: string;
  variantLabel: string | null;
  quantity: number;
  stockTracked: boolean;
  reason: string;
  createdByName: string | null;
  createdAt: string;
  lineId: string;
}

export interface StockEventView {
  kind: string;
  createdAt: string;
  detail: Record<string, unknown>;
}

export interface ChannelOrderDetail {
  id: string;
  channel: SalesChannel;
  externalOrderId: string;
  externalPackId: string | null;
  externalStatus: string;
  externalStatusDetail: string | null;
  vexoStatus: VexoOrderStatus | null;
  totalAmount: number | null;
  currency: string | null;
  orderedAt: string;
  closedAt: string | null;
  shipmentStatus: string | null;
  shipmentShippedAt: string | null;
  stockStatus: ChannelStockStatus;
  stockReason: string | null;
  stockReviewReason: string | null;
  stockCancelledAt: string | null;
  reviewResolvedByName: string | null;
  reviewResolvedAt: string | null;
  reviewDecision: "restock" | "keep" | null;
  lines: StockLineView[];
  movements: StockMovementView[];
  events: StockEventView[];
}

export async function getChannelOrderDetail(tenantId: string, orderId: string): Promise<ChannelOrderDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data: order, error } = await supabase
    .from("sales_channel_orders")
    .select(
      "id, channel, external_order_id, external_pack_id, external_status, external_status_detail, vexo_status, total_amount, currency, ordered_at, external_closed_at, shipment_status, shipment_shipped_at, stock_status, stock_reason, stock_review_reason, stock_cancelled_at, stock_review_resolved_by_name, stock_review_resolved_at, stock_review_decision",
    )
    .eq("tenant_id", tenantId)
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível carregar o pedido.");
  if (!order) return null;

  const [linesResult, movementsResult, eventsResult, linksResult] = await Promise.all([
    supabase
      .from("sales_channel_stock_lines")
      .select("id, external_item_id, external_variation_id, title, variation_label, seller_sku, quantity, present, status, reason")
      .eq("order_id", orderId)
      .order("line_key"),
    supabase
      .from("sales_channel_stock_movements")
      .select("id, kind, product_name, variant_label, quantity, stock_tracked, reason, created_by_name, created_at, line_id")
      .eq("order_id", orderId)
      .order("created_at"),
    supabase.from("sales_channel_stock_events").select("kind, created_at, detail").eq("order_id", orderId).order("created_at"),
    supabase.rpc("sales_channel_order_line_links", { p_tenant_id: tenantId, p_order_id: orderId }),
  ]);
  if (linesResult.error || movementsResult.error || eventsResult.error || linksResult.error) {
    throw new Error("Não foi possível carregar o estoque do pedido.");
  }

  type LinkRow = {
    line_id: string;
    product_id: string;
    variant_id: string | null;
    product_name: string;
    variant_label: string | null;
    confirmed_by_name: string | null;
    confirmed_at: string;
  };
  const linkByLine = new Map(((linksResult.data ?? []) as LinkRow[]).map((k) => [k.line_id, k]));
  const lineRows = linesResult.data ?? [];

  const lines: StockLineView[] = lineRows.map((l) => {
    const link = linkByLine.get(l.id);
    return {
      id: l.id,
      externalItemId: l.external_item_id,
      externalVariationId: l.external_variation_id,
      title: l.title,
      variationLabel: l.variation_label,
      sellerSku: l.seller_sku,
      quantity: l.quantity,
      present: l.present,
      status: l.status,
      reason: l.reason,
      link: link
        ? {
            productId: link.product_id,
            variantId: link.variant_id,
            productName: link.product_name,
            variantLabel: link.variant_label,
            confirmedByName: link.confirmed_by_name,
            confirmedAt: link.confirmed_at,
          }
        : null,
    };
  });

  return {
    id: order.id,
    channel: order.channel,
    externalOrderId: order.external_order_id,
    externalPackId: order.external_pack_id,
    externalStatus: order.external_status,
    externalStatusDetail: order.external_status_detail,
    vexoStatus: order.vexo_status,
    totalAmount: order.total_amount === null ? null : Number(order.total_amount),
    currency: order.currency,
    orderedAt: order.ordered_at,
    closedAt: order.external_closed_at,
    shipmentStatus: order.shipment_status,
    shipmentShippedAt: order.shipment_shipped_at,
    stockStatus: order.stock_status,
    stockReason: order.stock_reason,
    stockReviewReason: order.stock_review_reason,
    stockCancelledAt: order.stock_cancelled_at,
    reviewResolvedByName: order.stock_review_resolved_by_name,
    reviewResolvedAt: order.stock_review_resolved_at,
    reviewDecision: order.stock_review_decision,
    lines,
    movements: (movementsResult.data ?? []).map((m) => ({
      id: m.id,
      kind: m.kind,
      productName: m.product_name,
      variantLabel: m.variant_label,
      quantity: m.quantity,
      stockTracked: m.stock_tracked,
      reason: m.reason,
      createdByName: m.created_by_name,
      createdAt: m.created_at,
      lineId: m.line_id,
    })),
    events: (eventsResult.data ?? []).map((e) => ({ kind: e.kind, createdAt: e.created_at, detail: (e.detail ?? {}) as Record<string, unknown> })),
  };
}

export interface StockPublishView {
  enabled: boolean;
  pending: number;
  confirmed: number;
  blocked: number;
  failed: number;
  lastConfirmedAt: string | null;
  /** Prévia para ligar: anúncios vinculados e o efeito do envio. */
  preview: { linked: number; willChange: number; toZero: number; untracked: number; unknownChannelStock: number } | null;
}

/** Estado da distribuição de estoque para o canal (contagens da fila, sem ids). */
export async function getStockPublishView(tenantId: string, connectionId: string): Promise<StockPublishView> {
  const supabase = await createSupabaseServerClient();
  const count = (statuses: string[]) =>
    supabase.from("sales_channel_stock_publications").select("id", { count: "exact", head: true }).eq("connection_id", connectionId).in("status", statuses);
  const [conn, pending, confirmed, blocked, failed, last, preview] = await Promise.all([
    supabase.from("sales_channel_connections").select("stock_publish_enabled").eq("id", connectionId).maybeSingle(),
    count(["pending", "sending"]),
    count(["confirmed"]),
    count(["blocked"]),
    count(["failed"]),
    supabase
      .from("sales_channel_stock_publications")
      .select("confirmed_at")
      .eq("connection_id", connectionId)
      .not("confirmed_at", "is", null)
      .order("confirmed_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.rpc("sales_channel_stock_publish_preview", { p_tenant_id: tenantId, p_connection_id: connectionId }),
  ]);
  const p = (Array.isArray(preview.data) ? preview.data[0] : preview.data) as
    | { linked: number | string; will_change: number | string; to_zero: number | string; untracked: number | string; unknown_channel_stock: number | string }
    | null
    | undefined;
  return {
    enabled: Boolean((conn.data as { stock_publish_enabled?: boolean } | null)?.stock_publish_enabled),
    pending: pending.count ?? 0,
    confirmed: confirmed.count ?? 0,
    blocked: blocked.count ?? 0,
    failed: failed.count ?? 0,
    lastConfirmedAt: (last.data as { confirmed_at?: string } | null)?.confirmed_at ?? null,
    preview: p
      ? {
          linked: Number(p.linked),
          willChange: Number(p.will_change),
          toZero: Number(p.to_zero),
          untracked: Number(p.untracked),
          unknownChannelStock: Number(p.unknown_channel_stock),
        }
      : null,
  };
}

export interface StockDivergenceView {
  externalItemId: string;
  externalVariationId: string;
  title: string | null;
  variationLabel: string | null;
  productName: string;
  vexoQuantity: number;
  channelQuantity: number | null;
  channelReadAt: string | null;
  publishStatus: string | null;
  confirmedQuantity: number | null;
  confirmedAt: string | null;
  lastErrorCode: string | null;
}

/** Lê as divergências de uma conexão; `null` = a leitura falhou (a tela não pode dizer "nenhuma divergência"). */
export async function fetchStockDivergences(tenantId: string, connectionId: string): Promise<StockDivergenceView[] | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("sales_channel_stock_reconciliation", {
    p_tenant_id: tenantId,
    p_connection_id: connectionId,
    p_only_divergent: true,
  });
  if (error) return null;
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    externalItemId: String(r.external_item_id),
    externalVariationId: String(r.external_variation_id ?? ""),
    title: (r.title as string | null) ?? null,
    variationLabel: (r.variation_label as string | null) ?? null,
    productName: String(r.product_name ?? ""),
    vexoQuantity: Number(r.vexo_quantity),
    channelQuantity: r.channel_quantity === null || r.channel_quantity === undefined ? null : Number(r.channel_quantity),
    channelReadAt: (r.channel_read_at as string | null) ?? null,
    publishStatus: (r.publish_status as string | null) ?? null,
    confirmedQuantity: r.confirmed_quantity === null || r.confirmed_quantity === undefined ? null : Number(r.confirmed_quantity),
    confirmedAt: (r.confirmed_at as string | null) ?? null,
    lastErrorCode: (r.last_error_code as string | null) ?? null,
  }));
}

/** Anúncios vinculados cujo número no canal difere do saldo VEXO, ou com envio falho/bloqueado. */
export async function listStockDivergences(tenantId: string, connectionId: string): Promise<StockDivergenceView[]> {
  return (await fetchStockDivergences(tenantId, connectionId)) ?? [];
}
