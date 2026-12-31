import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { PurchaseStatus } from "./purchase-schema";

export interface SupplierView {
  id: string;
  name: string;
  document: string | null;
  email: string | null;
  phone: string | null;
  isActive: boolean;
}

export interface PurchaseOrderSummary {
  id: string;
  number: number;
  supplierName: string;
  status: PurchaseStatus;
  expectedAt: string | null;
  createdAt: string;
  totalCents: number;
  ordered: number;
  pending: number;
}

export interface PurchaseOrderItemView {
  id: string;
  /** JON-266 F — para ligar o item às telas do produto e do estoque. */
  productId: string;
  variantId: string | null;
  label: string;
  sku: string | null;
  quantityOrdered: number;
  quantityReceived: number;
  quantityRejected: number;
  quantityReturned: number;
  unitCostCents: number;
  freightShareCents: number;
}

export interface PurchaseReceiptView {
  id: string;
  kind: "receipt" | "return";
  location: string;
  totalCents: number;
  createdAt: string;
  createdByName: string | null;
  lines: Array<{ label: string; received: number; rejected: number; returned: number; reason: string | null }>;
}

export interface PurchaseOrderDetail extends PurchaseOrderSummary {
  freightCents: number;
  paymentTermsDays: number[];
  notes: string | null;
  items: PurchaseOrderItemView[];
  receipts: PurchaseReceiptView[];
  payables: Array<{ installment: number; installments: number; dueDate: string; amountCents: number; sourceType: string }>;
}

export async function listSuppliers(tenantId: string): Promise<SupplierView[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("suppliers").select("id, name, document, email, phone, is_active").eq("tenant_id", tenantId).order("name");
  return (data ?? []).map((s) => ({
    id: s.id as string,
    name: s.name as string,
    document: (s.document as string | null) ?? null,
    email: (s.email as string | null) ?? null,
    phone: (s.phone as string | null) ?? null,
    isActive: Boolean(s.is_active),
  }));
}

type ItemRow = { quantity_ordered: number; quantity_received: number; unit_cost_cents: number | string; freight_share_cents: number | string };

function totals(items: ItemRow[], freight: number) {
  return {
    totalCents: items.reduce((s, i) => s + i.quantity_ordered * Number(i.unit_cost_cents), 0) + freight,
    ordered: items.reduce((s, i) => s + i.quantity_ordered, 0),
    pending: items.reduce((s, i) => s + (i.quantity_ordered - i.quantity_received), 0),
  };
}

export async function listPurchaseOrders(tenantId: string): Promise<PurchaseOrderSummary[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("purchase_orders")
    .select("id, number, status, expected_at, created_at, freight_cents, suppliers(name), purchase_order_items(quantity_ordered, quantity_received, unit_cost_cents, freight_share_cents)")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(100);
  return (data ?? []).map((o) => {
    const supplier = o.suppliers as unknown as { name: string } | null;
    return {
      id: o.id as string,
      number: o.number as number,
      supplierName: supplier?.name ?? "—",
      status: o.status as PurchaseStatus,
      expectedAt: (o.expected_at as string | null) ?? null,
      createdAt: o.created_at as string,
      ...totals((o.purchase_order_items ?? []) as ItemRow[], Number(o.freight_cents)),
    };
  });
}

export async function getPurchaseOrder(tenantId: string, orderId: string): Promise<PurchaseOrderDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data: o } = await supabase
    .from("purchase_orders")
    .select("id, number, status, expected_at, created_at, freight_cents, payment_terms_days, notes, suppliers(name)")
    .eq("tenant_id", tenantId)
    .eq("id", orderId)
    .maybeSingle();
  if (!o) return null;

  const [{ data: items }, { data: receipts }, { data: payables }, { data: catalog }] = await Promise.all([
    supabase
      .from("purchase_order_items")
      .select("id, product_id, variant_id, position, quantity_ordered, quantity_received, quantity_rejected, quantity_returned, unit_cost_cents, freight_share_cents")
      .eq("purchase_order_id", orderId)
      .order("position"),
    supabase
      .from("purchase_receipts")
      .select("id, kind, location_label, total_cents, created_at, created_by_name, purchase_receipt_items(purchase_order_item_id, quantity_received, quantity_rejected, quantity_returned, reason)")
      .eq("purchase_order_id", orderId)
      .order("created_at"),
    supabase.from("accounts_payable_events").select("installment, installments, due_date, amount_cents, source_type").eq("purchase_order_id", orderId).order("due_date"),
    supabase.rpc("purchase_catalog", { p_tenant_id: tenantId, p_query: "" }),
  ]);

  type CatalogRow = { product_id: string; variant_id: string | null; product_name: string; variant_label: string | null; sku: string | null };
  const labels = new Map<string, { label: string; sku: string | null }>();
  for (const c of (catalog ?? []) as CatalogRow[]) {
    labels.set(`${c.product_id}:${c.variant_id ?? ""}`, { label: [c.product_name, c.variant_label].filter(Boolean).join(" · "), sku: c.sku });
  }
  // O catálogo da busca tem limite: completa nomes que ficaram de fora.
  const missing = (items ?? []).filter((i) => !labels.has(`${i.product_id}:${i.variant_id ?? ""}`)).map((i) => i.product_id as string);
  if (missing.length) {
    const { data: products } = await supabase.from("products").select("id, name").in("id", missing);
    for (const p of products ?? []) {
      for (const i of (items ?? []).filter((x) => x.product_id === p.id)) labels.set(`${i.product_id}:${i.variant_id ?? ""}`, { label: p.name as string, sku: null });
    }
  }

  const itemViews: PurchaseOrderItemView[] = (items ?? []).map((i) => {
    const l = labels.get(`${i.product_id}:${i.variant_id ?? ""}`);
    return {
      id: i.id as string,
      productId: i.product_id as string,
      variantId: (i.variant_id as string | null) ?? null,
      label: l?.label ?? "Produto",
      sku: l?.sku ?? null,
      quantityOrdered: i.quantity_ordered as number,
      quantityReceived: i.quantity_received as number,
      quantityRejected: i.quantity_rejected as number,
      quantityReturned: i.quantity_returned as number,
      unitCostCents: Number(i.unit_cost_cents),
      freightShareCents: Number(i.freight_share_cents),
    };
  });
  const byId = new Map(itemViews.map((i) => [i.id, i.label]));
  const supplier = o.suppliers as unknown as { name: string } | null;

  return {
    id: o.id as string,
    number: o.number as number,
    supplierName: supplier?.name ?? "—",
    status: o.status as PurchaseStatus,
    expectedAt: (o.expected_at as string | null) ?? null,
    createdAt: o.created_at as string,
    freightCents: Number(o.freight_cents),
    paymentTermsDays: (o.payment_terms_days as number[]) ?? [0],
    notes: (o.notes as string | null) ?? null,
    ...totals((items ?? []) as ItemRow[], Number(o.freight_cents)),
    items: itemViews,
    receipts: (receipts ?? []).map((r) => ({
      id: r.id as string,
      kind: r.kind as "receipt" | "return",
      location: r.location_label as string,
      totalCents: Number(r.total_cents),
      createdAt: r.created_at as string,
      createdByName: (r.created_by_name as string | null) ?? null,
      lines: ((r.purchase_receipt_items ?? []) as Array<{ purchase_order_item_id: string; quantity_received: number; quantity_rejected: number; quantity_returned: number; reason: string | null }>).map(
        (l) => ({
          label: byId.get(l.purchase_order_item_id) ?? "Produto",
          received: l.quantity_received,
          rejected: l.quantity_rejected,
          returned: l.quantity_returned,
          reason: l.reason,
        }),
      ),
    })),
    payables: (payables ?? []).map((p) => ({
      installment: p.installment as number,
      installments: p.installments as number,
      dueDate: p.due_date as string,
      amountCents: Number(p.amount_cents),
      sourceType: p.source_type as string,
    })),
  };
}
