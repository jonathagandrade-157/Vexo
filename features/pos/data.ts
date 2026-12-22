import "server-only";

import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { mapSessionSummary, toCents, type PosPaymentMethod, type PosSessionSummary } from "./schema";

type SupabaseServerClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

/**
 * Leituras do PDV pelo cliente da sessão do usuário: a RLS de pos_* (só
 * quem tem pos.operate na loja) e as funções security definer são a
 * autoridade. Nunca usa service role.
 */

export async function getOpenCashSession(supabase: SupabaseServerClient, tenantId: string): Promise<PosSessionSummary | null> {
  const { data } = await supabase
    .from("pos_cash_sessions")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("status", "open")
    .maybeSingle();
  if (!data) return null;
  return getCashSessionSummary(supabase, tenantId, data.id as string);
}

export async function getCashSessionSummary(
  supabase: SupabaseServerClient,
  tenantId: string,
  sessionId: string,
): Promise<PosSessionSummary | null> {
  const { data, error } = await supabase.rpc("pos_cash_session_summary", { p_tenant_id: tenantId, p_cash_session_id: sessionId });
  if (error || !data) return null;
  return mapSessionSummary(data as Parameters<typeof mapSessionSummary>[0]);
}

export interface PosSaleListItem {
  id: string;
  saleNumber: string;
  createdAt: string;
  operatorName: string | null;
  itemCount: number;
  totalCents: number;
  paymentMethod: PosPaymentMethod | null;
  confirmation: string | null;
  cashSessionId: string;
}

interface RawSaleRow {
  id: string;
  sale_number: string;
  created_at: string;
  operator_name: string | null;
  item_count: number;
  total: number | string;
  cash_session_id: string;
  pos_sale_payments: Array<{ method: PosPaymentMethod; confirmation: string | null }> | { method: PosPaymentMethod; confirmation: string | null } | null;
}

function firstPayment(value: RawSaleRow["pos_sale_payments"]) {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export async function listPosSales(
  supabase: SupabaseServerClient,
  tenantId: string,
  options: { cashSessionId?: string; limit?: number; offset?: number } = {},
): Promise<{ sales: PosSaleListItem[]; total: number }> {
  const limit = options.limit ?? 20;
  const offset = options.offset ?? 0;
  let query = supabase
    .from("pos_sales")
    .select("id, sale_number, created_at, operator_name, item_count, total, cash_session_id, pos_sale_payments(method, confirmation)", { count: "exact" })
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);
  if (options.cashSessionId) query = query.eq("cash_session_id", options.cashSessionId);

  const { data, count } = await query;
  const rows = (data ?? []) as RawSaleRow[];
  return {
    total: count ?? rows.length,
    sales: rows.map((row) => {
      const payment = firstPayment(row.pos_sale_payments);
      return {
        id: row.id,
        saleNumber: row.sale_number,
        createdAt: row.created_at,
        operatorName: row.operator_name,
        itemCount: row.item_count,
        totalCents: toCents(row.total),
        paymentMethod: payment?.method ?? null,
        confirmation: payment?.confirmation ?? null,
        cashSessionId: row.cash_session_id,
      };
    }),
  };
}

export interface PosSaleDetail {
  id: string;
  saleNumber: string;
  createdAt: string;
  operatorName: string | null;
  cashSessionId: string;
  totalCents: number;
  items: Array<{
    position: number;
    productName: string;
    variantLabel: string | null;
    sku: string | null;
    quantity: number;
    unitPriceCents: number;
    subtotalCents: number;
  }>;
  payment: {
    method: PosPaymentMethod;
    amountCents: number;
    receivedCents: number;
    changeCents: number;
    confirmation: string | null;
  } | null;
}

export async function getPosSale(supabase: SupabaseServerClient, tenantId: string, saleId: string): Promise<PosSaleDetail | null> {
  const { data } = await supabase
    .from("pos_sales")
    .select(
      "id, sale_number, created_at, operator_name, cash_session_id, total, pos_sale_items(position, product_name, variant_label, sku, quantity, unit_price, subtotal), pos_sale_payments(method, amount, received_amount, change_amount, confirmation)",
    )
    .eq("tenant_id", tenantId)
    .eq("id", saleId)
    .maybeSingle();
  if (!data) return null;

  const items = ((data.pos_sale_items ?? []) as Array<Record<string, unknown>>)
    .map((item) => ({
      position: Number(item.position),
      productName: String(item.product_name),
      variantLabel: (item.variant_label as string | null) ?? null,
      sku: (item.sku as string | null) ?? null,
      quantity: Number(item.quantity),
      unitPriceCents: toCents(item.unit_price as string),
      subtotalCents: toCents(item.subtotal as string),
    }))
    .sort((a, b) => a.position - b.position);
  const rawPayment = data.pos_sale_payments as unknown;
  const payment = (Array.isArray(rawPayment) ? rawPayment[0] : rawPayment) as Record<string, unknown> | undefined | null;

  return {
    id: data.id as string,
    saleNumber: data.sale_number as string,
    createdAt: data.created_at as string,
    operatorName: (data.operator_name as string | null) ?? null,
    cashSessionId: data.cash_session_id as string,
    totalCents: toCents(data.total as string),
    items,
    payment: payment
      ? {
          method: payment.method as PosPaymentMethod,
          amountCents: toCents(payment.amount as string),
          receivedCents: toCents(payment.received_amount as string),
          changeCents: toCents(payment.change_amount as string),
          confirmation: (payment.confirmation as string | null) ?? null,
        }
      : null,
  };
}

export interface PosCashSessionListItem {
  id: string;
  status: "open" | "closed";
  openedAt: string;
  openedByName: string | null;
  closedAt: string | null;
  expectedCashCents: number | null;
  countedCashCents: number | null;
  differenceCents: number | null;
  saleCount: number | null;
}

export async function listCashSessions(supabase: SupabaseServerClient, tenantId: string, limit = 20): Promise<PosCashSessionListItem[]> {
  const { data } = await supabase
    .from("pos_cash_sessions")
    .select("id, status, opened_at, opened_by_name, closed_at, expected_cash, counted_cash, cash_difference, sale_count")
    .eq("tenant_id", tenantId)
    .order("opened_at", { ascending: false })
    .limit(limit);
  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    id: row.id as string,
    status: row.status as "open" | "closed",
    openedAt: row.opened_at as string,
    openedByName: (row.opened_by_name as string | null) ?? null,
    closedAt: (row.closed_at as string | null) ?? null,
    expectedCashCents: row.expected_cash === null ? null : toCents(row.expected_cash as string),
    countedCashCents: row.counted_cash === null ? null : toCents(row.counted_cash as string),
    differenceCents: row.cash_difference === null ? null : toCents(row.cash_difference as string),
    saleCount: (row.sale_count as number | null) ?? null,
  }));
}
