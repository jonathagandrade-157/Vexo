import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface InventoryOverviewRow {
  productId: string;
  variantId: string | null;
  label: string;
  sku: string | null;
  physical: number;
  reserved: number;
  available: number;
}

export interface StockLocationView {
  id: string;
  name: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface StockCountSummary {
  id: string;
  locationName: string;
  status: string;
  createdAt: string;
  createdByName: string | null;
  lines: number;
}

export interface InventoryItemState {
  physical: number;
  reserved: number;
  available: number;
  locations: Array<{ location_id: string; name: string; quantity: number; is_default: boolean }>;
  reservations: Array<{ id: string; quantity: number; reason: string; reference: string | null; created_at: string }>;
  movements: Array<{ created_at: string; reason: string; delta: number; available_delta: number; balance_after: number; location: string | null; note: string | null; document?: string | null }>;
}

export interface StockCountDetail {
  id: string;
  status: string;
  locationId: string;
  locationName: string;
  note: string | null;
  createdByName: string | null;
  reviewedByName: string | null;
  lines: Array<{ id: string; label: string; counted: number; systemAtCount: number; appliedDelta: number | null }>;
}

export async function listInventoryOverview(tenantId: string, query: string): Promise<InventoryOverviewRow[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("inventory_overview", { p_tenant_id: tenantId, p_query: query.slice(0, 80) });
  type Row = { product_id: string; variant_id: string | null; label: string; sku: string | null; physical: number; reserved: number; available: number };
  return ((data ?? []) as Row[]).map((r) => ({
    productId: r.product_id,
    variantId: r.variant_id,
    label: r.label,
    sku: r.sku,
    physical: r.physical,
    reserved: r.reserved,
    available: r.available,
  }));
}

export async function listStockLocations(tenantId: string): Promise<StockLocationView[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("stock_locations").select("id, name, is_default, is_active").eq("tenant_id", tenantId).order("is_default", { ascending: false }).order("name");
  return (data ?? []).map((l) => ({ id: l.id, name: l.name, isDefault: l.is_default, isActive: l.is_active }));
}

export async function listStockCounts(tenantId: string): Promise<StockCountSummary[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("stock_counts")
    .select("id, status, created_at, created_by_name, stock_locations(name), stock_count_lines(count)")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(20);
  type Row = { id: string; status: string; created_at: string; created_by_name: string | null; stock_locations: { name: string } | null; stock_count_lines: Array<{ count: number }> };
  return ((data ?? []) as unknown as Row[]).map((c) => ({
    id: c.id,
    status: c.status,
    createdAt: c.created_at,
    createdByName: c.created_by_name,
    locationName: c.stock_locations?.name ?? "",
    lines: c.stock_count_lines?.[0]?.count ?? 0,
  }));
}

export async function getInventoryItem(tenantId: string, productId: string, variantId: string | null): Promise<{ label: string; state: InventoryItemState } | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("inventory_item_state", { p_tenant_id: tenantId, p_product_id: productId, p_variant_id: variantId });
  if (error || !data) return null;
  const { data: product } = await supabase.from("products").select("name").eq("tenant_id", tenantId).eq("id", productId).maybeSingle();
  let label = product?.name ?? "Produto";
  if (variantId) {
    const { data: variant } = await supabase.from("product_variants").select("sku").eq("tenant_id", tenantId).eq("id", variantId).maybeSingle();
    const overview = await listInventoryOverview(tenantId, variant?.sku ?? "");
    label = overview.find((r) => r.variantId === variantId)?.label ?? label;
  }
  return { label, state: data as InventoryItemState };
}

export async function getStockCount(tenantId: string, countId: string): Promise<StockCountDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("stock_counts")
    .select("id, status, note, location_id, created_by_name, reviewed_by_name, stock_locations(name), stock_count_lines(id, counted, system_at_count, applied_delta, product_inventory(product_id, variant_id, products(name)))")
    .eq("tenant_id", tenantId)
    .eq("id", countId)
    .maybeSingle();
  if (!data) return null;
  type Line = {
    id: string;
    counted: number;
    system_at_count: number;
    applied_delta: number | null;
    product_inventory: { product_id: string; variant_id: string | null; products: { name: string } | null } | null;
  };
  const row = data as unknown as {
    id: string;
    status: string;
    note: string | null;
    location_id: string;
    created_by_name: string | null;
    reviewed_by_name: string | null;
    stock_locations: { name: string } | null;
    stock_count_lines: Line[];
  };
  const variantIds = row.stock_count_lines.map((l) => l.product_inventory?.variant_id).filter((v): v is string => Boolean(v));
  const labels = new Map<string, string>();
  if (variantIds.length > 0) {
    const overview = await listInventoryOverview(tenantId, "");
    for (const r of overview) if (r.variantId) labels.set(r.variantId, r.label);
  }
  return {
    id: row.id,
    status: row.status,
    note: row.note,
    locationId: row.location_id,
    locationName: row.stock_locations?.name ?? "",
    createdByName: row.created_by_name,
    reviewedByName: row.reviewed_by_name,
    lines: row.stock_count_lines.map((l) => ({
      id: l.id,
      label: (l.product_inventory?.variant_id && labels.get(l.product_inventory.variant_id)) || l.product_inventory?.products?.name || "Item",
      counted: l.counted,
      systemAtCount: l.system_at_count,
      appliedDelta: l.applied_delta,
    })),
  };
}
