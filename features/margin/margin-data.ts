import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { MarginChannel } from "./margin-schema";

export interface MarginOrderRow {
  margin_id: string;
  source_type: string;
  channel: MarginChannel;
  reference: string;
  sold_at: string;
  status: string;
  captured_late: boolean;
  has_rule: boolean;
  withheld: boolean;
  gross_cents: number;
  discount_cents: number;
  shipping_charged_cents: number;
  returned_cents: number;
  net_revenue_cents: number;
  cost_cents: number;
  missing_cost_lines: number;
  commission_cents: number;
  fixed_fee_cents: number;
  shipping_cost_cents: number;
  contribution_cents: number;
  store_credit_cents: number;
  expected_payout_cents: number;
  received_cents: number | null;
  open_cents: number;
}

export interface MarginReport {
  summary: {
    orders: number;
    net_revenue: number;
    cost: number;
    fees: number;
    shipping: number;
    returned: number;
    contribution: number;
    expected: number;
    received: number;
    expected_with_receipt: number;
    open: number;
    incomplete: number;
    without_rule: number;
    late: number;
  };
  by_channel: Array<{ channel: MarginChannel; orders: number; net_revenue: number; cost: number; fees: number; shipping: number; contribution: number; expected: number; received: number | null; incomplete: number }>;
  by_product: Array<{ product_id: string | null; variant_id: string | null; label: string; sku: string | null; quantity: number; revenue: number; cost: number; fees_and_discounts: number; contribution: number; missing: number }>;
  orders: MarginOrderRow[];
  missing_costs: Array<{ line_id: string; reference: string; channel: MarginChannel; sold_at: string; label: string; sku: string | null; quantity: number }>;
}

export async function getMarginReport(tenantId: string, from: string, to: string, channel: MarginChannel | null): Promise<MarginReport | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("margin_report", { p_tenant_id: tenantId, p_from: from, p_to: to, p_channel: channel });
  if (error || !data) return null;
  return data as MarginReport;
}

export interface FeeRuleView {
  id: string;
  channel: MarginChannel;
  commissionBps: number;
  fixedFeeCents: number;
  shippingCostCents: number;
  withheld: boolean;
  refundOnReturn: boolean;
  validFrom: string;
  createdByName: string | null;
}

/** Regra vigente por canal e o histórico (mais recente primeiro). */
export async function listFeeRules(tenantId: string): Promise<{ current: Partial<Record<MarginChannel, FeeRuleView>>; history: FeeRuleView[] }> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("margin_fee_rules")
    .select("id, channel, commission_bps, fixed_fee_cents, shipping_cost_cents, withheld_in_payout, commission_refunded_on_return, valid_from, created_by_name")
    .eq("tenant_id", tenantId)
    .order("valid_from", { ascending: false })
    .limit(100);
  const history: FeeRuleView[] = (data ?? []).map((r) => ({
    id: r.id,
    channel: r.channel,
    commissionBps: r.commission_bps,
    fixedFeeCents: Number(r.fixed_fee_cents),
    shippingCostCents: Number(r.shipping_cost_cents),
    withheld: r.withheld_in_payout,
    refundOnReturn: r.commission_refunded_on_return,
    validFrom: r.valid_from,
    createdByName: r.created_by_name,
  }));
  const current: Partial<Record<MarginChannel, FeeRuleView>> = {};
  const now = Date.now();
  for (const rule of history) if (!current[rule.channel] && Date.parse(rule.validFrom) <= now) current[rule.channel] = rule;
  return { current, history };
}
