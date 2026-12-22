import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toCents } from "@/features/pos/schema";

export interface SaleForAfterSales {
  saleId: string;
  saleNumber: string;
  createdAt: string;
  totalCents: number;
  operatorName: string | null;
  paymentMethod: string | null;
  items: Array<{ saleItemId: string; productId: string | null; variantId: string | null; label: string; sku: string | null; quantity: number; unitPriceCents: number; returnable: number }>;
  cases: Array<{ caseId: string; protocol: string; status: string }>;
}

export interface AfterSalesCaseSummary {
  id: string;
  protocol: string;
  kind: "exchange" | "return";
  status: string;
  settlementStatus: string;
  differenceCents: number;
  customerName: string | null;
  saleNumber: string;
  createdAt: string;
  openedByName: string | null;
}

export interface AfterSalesCaseDetail extends AfterSalesCaseSummary {
  reason: string;
  saleId: string;
  returnedCents: number;
  newItemsCents: number;
  items: Array<{ id: string; label: string; quantity: number; unitPriceCents: number; received: number; apt: number; damaged: number; note: string | null; location: string | null }>;
  newItems: Array<{ label: string; quantity: number; unitPriceCents: number }>;
  settlement: { kind: string; method: string; amountCents: number; byName: string | null; storeCreditCode: string | null } | null;
  events: Array<{ kind: string; actorName: string | null; createdAt: string; detail: Record<string, unknown> }>;
}

export async function findSaleForAfterSales(tenantId: string, query: string): Promise<SaleForAfterSales | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("after_sales_find_sale", { p_tenant_id: tenantId, p_query: query.slice(0, 60) });
  if (error || !data) return null;
  type Raw = {
    sale_id: string;
    sale_number: string;
    created_at: string;
    total: number | string;
    operator_name: string | null;
    payment_method: string | null;
    items: Array<{ sale_item_id: string; product_id: string | null; variant_id: string | null; label: string; sku: string | null; quantity: number; unit_price: number | string; returnable: number }>;
    cases: Array<{ case_id: string; protocol: string; status: string }>;
  };
  const r = data as Raw;
  return {
    saleId: r.sale_id,
    saleNumber: r.sale_number,
    createdAt: r.created_at,
    totalCents: toCents(r.total),
    operatorName: r.operator_name,
    paymentMethod: r.payment_method,
    items: r.items.map((i) => ({
      saleItemId: i.sale_item_id,
      productId: i.product_id,
      variantId: i.variant_id,
      label: i.label,
      sku: i.sku,
      quantity: i.quantity,
      unitPriceCents: toCents(i.unit_price),
      returnable: i.returnable,
    })),
    cases: r.cases.map((c) => ({ caseId: c.case_id, protocol: c.protocol, status: c.status })),
  };
}

type RawCase = {
  id: string;
  protocol: string;
  kind: "exchange" | "return";
  status: string;
  settlement_status: string;
  difference: number | string;
  customer_name: string | null;
  created_at: string;
  opened_by_name: string | null;
  pos_sales: { sale_number: string } | null;
};

function mapSummary(c: RawCase): AfterSalesCaseSummary {
  return {
    id: c.id,
    protocol: c.protocol,
    kind: c.kind,
    status: c.status,
    settlementStatus: c.settlement_status,
    differenceCents: toCents(c.difference),
    customerName: c.customer_name,
    saleNumber: c.pos_sales?.sale_number ?? "",
    createdAt: c.created_at,
    openedByName: c.opened_by_name,
  };
}

const SUMMARY_COLUMNS = "id, protocol, kind, status, settlement_status, difference, customer_name, created_at, opened_by_name, pos_sales(sale_number)";

export async function listAfterSalesCases(tenantId: string, saleId?: string): Promise<AfterSalesCaseSummary[]> {
  const supabase = await createSupabaseServerClient();
  let q = supabase.from("after_sales_cases").select(SUMMARY_COLUMNS).eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(30);
  if (saleId) q = q.eq("pos_sale_id", saleId);
  const { data } = await q;
  return ((data ?? []) as unknown as RawCase[]).map(mapSummary);
}

export async function getAfterSalesCase(tenantId: string, caseId: string): Promise<AfterSalesCaseDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("after_sales_cases")
    .select(
      `${SUMMARY_COLUMNS}, reason, pos_sale_id, returned_total, new_items_total,
       after_sales_case_items(id, label, quantity, unit_price, received_quantity, apt_quantity, damaged_quantity, inspection_note, stock_locations(name)),
       after_sales_exchange_items(label, quantity, unit_price),
       after_sales_settlements(kind, method, amount, created_by_name, store_credits(code)),
       after_sales_events(kind, actor_name, created_at, detail)`,
    )
    .eq("tenant_id", tenantId)
    .eq("id", caseId)
    .maybeSingle();
  if (!data) return null;
  const c = data as unknown as RawCase & {
    reason: string;
    pos_sale_id: string;
    returned_total: number | string;
    new_items_total: number | string;
    after_sales_case_items: Array<{
      id: string;
      label: string;
      quantity: number;
      unit_price: number | string;
      received_quantity: number;
      apt_quantity: number;
      damaged_quantity: number;
      inspection_note: string | null;
      stock_locations: { name: string } | null;
    }>;
    after_sales_exchange_items: Array<{ label: string; quantity: number; unit_price: number | string }>;
    after_sales_settlements: { kind: string; method: string; amount: number | string; created_by_name: string | null; store_credits: { code: string } | null } | null;
    after_sales_events: Array<{ kind: string; actor_name: string | null; created_at: string; detail: Record<string, unknown> }>;
  };
  const s = c.after_sales_settlements;
  return {
    ...mapSummary(c),
    reason: c.reason,
    saleId: c.pos_sale_id,
    returnedCents: toCents(c.returned_total),
    newItemsCents: toCents(c.new_items_total),
    items: c.after_sales_case_items
      .map((i) => ({
        id: i.id,
        label: i.label,
        quantity: i.quantity,
        unitPriceCents: toCents(i.unit_price),
        received: i.received_quantity,
        apt: i.apt_quantity,
        damaged: i.damaged_quantity,
        note: i.inspection_note,
        location: i.stock_locations?.name ?? null,
      }))
      .sort((a, b) => a.label.localeCompare(b.label)),
    newItems: c.after_sales_exchange_items.map((i) => ({ label: i.label, quantity: i.quantity, unitPriceCents: toCents(i.unit_price) })),
    settlement: s ? { kind: s.kind, method: s.method, amountCents: toCents(s.amount), byName: s.created_by_name, storeCreditCode: s.store_credits?.code ?? null } : null,
    events: [...c.after_sales_events]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((e) => ({ kind: e.kind, actorName: e.actor_name, createdAt: e.created_at, detail: e.detail })),
  };
}
