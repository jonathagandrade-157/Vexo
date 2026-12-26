import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { CouponKind } from "./coupon-view";

export interface PanelCoupon {
  id: string;
  code: string;
  kind: CouponKind;
  percentOff: number | null;
  amountOff: number | null;
  minSubtotal: number;
  startsAt: string | null;
  endsAt: string | null;
  usageLimit: number | null;
  perCustomerLimit: number | null;
  status: "active" | "paused";
  usesCount: number;
  paidOrders: number;
  paidTotal: number;
  paidDiscount: number;
  awaitingOrders: number;
  awaitingTotal: number;
}

interface CouponRow {
  id: string;
  code: string;
  kind: CouponKind;
  percent_off: string | number | null;
  amount_off: string | number | null;
  min_subtotal: string | number;
  starts_at: string | null;
  ends_at: string | null;
  usage_limit: number | null;
  per_customer_limit: number | null;
  status: "active" | "paused";
  uses_count: number;
}

interface ReportRow {
  coupon_id: string;
  paid_orders: number;
  paid_total: string | number;
  paid_discount: string | number;
  awaiting_orders: number;
  awaiting_total: string | number;
}

const num = (value: string | number | null) => (value === null ? null : Number(value));

/** Cupons da loja (RLS: coupons.view) com vendas pagas e aguardando pagamento de cada um. */
export async function listCoupons(supabase: SupabaseClient, tenantId: string): Promise<PanelCoupon[]> {
  const [{ data: coupons, error }, { data: reportData, error: reportError }] = await Promise.all([
    supabase
      .from("coupons")
      .select("id, code, kind, percent_off, amount_off, min_subtotal, starts_at, ends_at, usage_limit, per_customer_limit, status, uses_count")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .returns<CouponRow[]>(),
    supabase.rpc("coupon_report", { p_tenant_id: tenantId }),
  ]);
  if (error || reportError) throw new Error("Falha ao carregar os cupons.");

  const report = (reportData ?? []) as ReportRow[];
  const byCoupon = new Map(report.map((row) => [row.coupon_id, row]));
  return (coupons ?? []).map((c) => {
    const r = byCoupon.get(c.id);
    return {
      id: c.id,
      code: c.code,
      kind: c.kind,
      percentOff: num(c.percent_off),
      amountOff: num(c.amount_off),
      minSubtotal: Number(c.min_subtotal),
      startsAt: c.starts_at,
      endsAt: c.ends_at,
      usageLimit: c.usage_limit,
      perCustomerLimit: c.per_customer_limit,
      status: c.status,
      usesCount: c.uses_count,
      paidOrders: r?.paid_orders ?? 0,
      paidTotal: Number(r?.paid_total ?? 0),
      paidDiscount: Number(r?.paid_discount ?? 0),
      awaitingOrders: r?.awaiting_orders ?? 0,
      awaitingTotal: Number(r?.awaiting_total ?? 0),
    };
  });
}
