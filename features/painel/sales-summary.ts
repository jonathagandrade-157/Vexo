import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

import { SALES_PERIODS, type SalesChannelKey, type SalesPeriod, type SalesSummary } from "./sales-summary-logic";

export { SALES_PERIODS };

interface SummaryRow {
  channel: string;
  sold_amount: string | number;
  sold_count: string | number;
  review_amount: string | number;
  review_count: string | number;
  other_currency_count: string | number;
  last_sale_at: string | null;
}

const CHANNEL_KEYS: SalesChannelKey[] = ["online", "pdv", "mercadolivre", "shopee", "tiktokshop"];

/**
 * Lê o resumo de vendas por canal (public.sales_summary). Retorna null
 * quando o usuário não tem reports.view: o card simplesmente não aparece.
 */
export async function getSalesSummary(tenantId: string, period: SalesPeriod): Promise<SalesSummary | null> {
  const supabase = await createSupabaseServerClient();
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: "reports.view" });
  if (!allowed) return null;

  const { data, error } = await supabase.rpc("sales_summary", { p_tenant_id: tenantId, p_period: period });
  if (error || !Array.isArray(data)) {
    return { period, totalCents: 0, totalCount: 0, reviewCents: 0, reviewCount: 0, otherCurrencyCount: 0, lastSaleAt: null, channels: [], failed: true };
  }

  const rows = (data as SummaryRow[]).filter((row): row is SummaryRow & { channel: SalesChannelKey } =>
    (CHANNEL_KEYS as string[]).includes(row.channel),
  );
  const channels = rows.map((row) => ({
    channel: row.channel,
    soldCents: toCents(row.sold_amount),
    soldCount: Number(row.sold_count) || 0,
    reviewCents: toCents(row.review_amount),
    reviewCount: Number(row.review_count) || 0,
    otherCurrencyCount: Number(row.other_currency_count) || 0,
    lastSaleAt: row.last_sale_at,
  }));
  const lastSaleAt = channels.reduce<string | null>((latest, c) => (c.lastSaleAt && (!latest || c.lastSaleAt > latest) ? c.lastSaleAt : latest), null);

  return {
    period,
    totalCents: channels.reduce((sum, c) => sum + c.soldCents, 0),
    totalCount: channels.reduce((sum, c) => sum + c.soldCount, 0),
    reviewCents: channels.reduce((sum, c) => sum + c.reviewCents, 0),
    reviewCount: channels.reduce((sum, c) => sum + c.reviewCount, 0),
    otherCurrencyCount: channels.reduce((sum, c) => sum + c.otherCurrencyCount, 0),
    lastSaleAt,
    channels,
    failed: false,
  };
}

/** Somar em centavos evita erro de ponto flutuante (0,1 + 0,2). */
function toCents(value: string | number): number {
  const n = typeof value === "number" ? value : Number.parseFloat(value);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}
