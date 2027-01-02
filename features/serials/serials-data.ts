import "server-only";

import type { createSupabaseServerClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export interface SerialUnit {
  id: string;
  serial: string;
  status: string;
  label: string;
  receivedRef: string | null;
  sourceType: string | null;
  sourceId: string | null;
  sourceRef: string | null;
  customerName: string | null;
  soldAt: string | null;
  warrantyUntil: string | null;
  inWarranty: boolean;
  replaces: string | null;
  replacedBy: string | null;
  events: Array<{ kind: string; reference: string | null; note: string | null; actor: string | null; at: string }>;
  claims: Array<{ id: string; code: string; status: string; resolution: string | null; withinWarranty: boolean; createdAt: string }>;
}

export interface WarrantyClaim {
  id: string;
  code: string;
  status: string;
  resolution: string | null;
  complaint: string;
  diagnosis: string | null;
  withinWarranty: boolean;
  serial: string;
  label: string;
  customerName: string | null;
  createdAt: string;
}

export interface SerialProduct {
  productId: string;
  name: string;
  trackSerial: boolean;
  warrantyMonths: number;
  variants: Array<{ id: string | null; label: string; inStock: number; physical: number }>;
}

export interface PendingSerialLine {
  sourceType: "pos_sale" | "site_order";
  sourceId: string;
  reference: string;
  itemId: string;
  label: string;
  quantity: number;
  assigned: number;
  soldAt: string;
}

export async function lookupSerial(supabase: Supabase, tenantId: string, serial: string): Promise<SerialUnit[]> {
  if (serial.trim().length < 3) return [];
  const { data, error } = await supabase.rpc("serial_lookup", { p_tenant_id: tenantId, p_serial: serial });
  if (error) throw new Error("Falha ao consultar o número de série.");
  return ((data ?? []) as Array<Record<string, unknown>>).map((u) => ({
    id: u.id as string,
    serial: u.serial as string,
    status: u.status as string,
    label: u.label as string,
    receivedRef: (u.received_ref as string | null) ?? null,
    sourceType: (u.source_type as string | null) ?? null,
    sourceId: (u.source_id as string | null) ?? null,
    sourceRef: (u.source_ref as string | null) ?? null,
    customerName: (u.customer_name as string | null) ?? null,
    soldAt: (u.sold_at as string | null) ?? null,
    warrantyUntil: (u.warranty_until as string | null) ?? null,
    inWarranty: u.in_warranty === true,
    replaces: (u.replaces as string | null) ?? null,
    replacedBy: (u.replaced_by as string | null) ?? null,
    events: ((u.events ?? []) as Array<Record<string, unknown>>).map((e) => ({
      kind: e.kind as string,
      reference: (e.reference as string | null) ?? null,
      note: (e.note as string | null) ?? null,
      actor: (e.actor as string | null) ?? null,
      at: e.at as string,
    })),
    claims: ((u.claims ?? []) as Array<Record<string, unknown>>).map((c) => ({
      id: c.id as string,
      code: c.code as string,
      status: c.status as string,
      resolution: (c.resolution as string | null) ?? null,
      withinWarranty: c.within_warranty === true,
      createdAt: c.created_at as string,
    })),
  }));
}

/** Atendimentos em aberto (ou os últimos resolvidos, se pedido). */
export async function listWarrantyClaims(supabase: Supabase, tenantId: string, openOnly: boolean): Promise<WarrantyClaim[]> {
  let query = supabase
    .from("warranty_claims")
    .select("id, code, status, resolution, complaint, diagnosis, within_warranty, created_at, product_serials!warranty_claims_serial_id_fkey(serial, customer_name, products(name))")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (openOnly) query = query.neq("status", "resolved");
  const { data, error } = await query;
  if (error) throw new Error("Falha ao carregar os atendimentos de garantia.");
  return ((data ?? []) as Array<Record<string, unknown>>).map((c) => {
    const unit = (Array.isArray(c.product_serials) ? c.product_serials[0] : c.product_serials) as { serial: string; customer_name: string | null; products: { name: string } | { name: string }[] | null } | null;
    const product = unit?.products ? (Array.isArray(unit.products) ? unit.products[0] : unit.products) : null;
    return {
      id: c.id as string,
      code: c.code as string,
      status: c.status as string,
      resolution: (c.resolution as string | null) ?? null,
      complaint: c.complaint as string,
      diagnosis: (c.diagnosis as string | null) ?? null,
      withinWarranty: c.within_warranty === true,
      serial: unit?.serial ?? "",
      label: product?.name ?? "",
      customerName: unit?.customer_name ?? null,
      createdAt: c.created_at as string,
    };
  });
}

export async function listPendingSerials(supabase: Supabase, tenantId: string): Promise<PendingSerialLine[]> {
  const { data, error } = await supabase.rpc("serial_pending_sales", { p_tenant_id: tenantId });
  if (error) throw new Error("Falha ao carregar as vendas sem número de série.");
  return ((data ?? []) as Array<Record<string, unknown>>).map((p) => ({
    sourceType: p.source_type as "pos_sale" | "site_order",
    sourceId: p.source_id as string,
    reference: p.reference as string,
    itemId: p.item_id as string,
    label: p.label as string,
    quantity: Number(p.quantity),
    assigned: Number(p.assigned),
    soldAt: p.sold_at as string,
  }));
}

/** Produtos para configurar (busca por nome) com séries em estoque × unidades físicas. */
export async function listSerialProducts(supabase: Supabase, tenantId: string, search: string): Promise<SerialProduct[]> {
  const term = search.replace(/[%,()]/g, " ").trim();
  let query = supabase
    .from("products")
    .select("id, name, product_variants(id, sku, is_active), product_serial_settings(track_serial, warranty_months)")
    .eq("tenant_id", tenantId)
    .order("name")
    .limit(30);
  if (term) query = query.ilike("name", `%${term}%`);
  const { data, error } = await query;
  if (error) throw new Error("Falha ao carregar os produtos.");
  const products = (data ?? []) as Array<{
    id: string;
    name: string;
    product_variants: Array<{ id: string; sku: string | null; is_active: boolean }> | null;
    product_serial_settings: { track_serial: boolean; warranty_months: number } | Array<{ track_serial: boolean; warranty_months: number }> | null;
  }>;
  const ids = products.map((p) => p.id);
  const [serials, inventory, labels] = ids.length
    ? await Promise.all([
        supabase.from("product_serials").select("product_id, variant_id").eq("tenant_id", tenantId).eq("status", "in_stock").in("product_id", ids),
        supabase.from("product_inventory").select("product_id, variant_id, stock_location_balances(quantity)").eq("tenant_id", tenantId).in("product_id", ids),
        supabase.from("product_variant_options").select("variant_id, product_option_values(value)").in("variant_id", products.flatMap((p) => (p.product_variants ?? []).map((v) => v.id))),
      ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const count = new Map<string, number>();
  for (const s of (serials.data ?? []) as Array<{ product_id: string; variant_id: string | null }>) {
    const k = `${s.product_id}:${s.variant_id ?? ""}`;
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const physical = new Map<string, number>();
  for (const i of (inventory.data ?? []) as Array<{ product_id: string; variant_id: string | null; stock_location_balances: Array<{ quantity: number }> | null }>) {
    physical.set(`${i.product_id}:${i.variant_id ?? ""}`, (i.stock_location_balances ?? []).reduce((sum, b) => sum + b.quantity, 0));
  }
  const variantLabel = new Map<string, string[]>();
  for (const o of (labels.data ?? []) as Array<{ variant_id: string; product_option_values: { value: string } | Array<{ value: string }> | null }>) {
    const v = Array.isArray(o.product_option_values) ? o.product_option_values[0] : o.product_option_values;
    if (v) variantLabel.set(o.variant_id, [...(variantLabel.get(o.variant_id) ?? []), v.value]);
  }
  return products.map((p) => {
    const settings = Array.isArray(p.product_serial_settings) ? p.product_serial_settings[0] : p.product_serial_settings;
    const variants = (p.product_variants ?? []).filter((v) => v.is_active);
    const rows = variants.length
      ? variants.map((v) => ({ id: v.id as string | null, label: (variantLabel.get(v.id) ?? []).join(" / ") || v.sku || "Variação" }))
      : [{ id: null, label: "Produto" }];
    return {
      productId: p.id,
      name: p.name,
      trackSerial: settings?.track_serial === true,
      warrantyMonths: settings?.warranty_months ?? 0,
      variants: rows.map((r) => ({ ...r, inStock: count.get(`${p.id}:${r.id ?? ""}`) ?? 0, physical: physical.get(`${p.id}:${r.id ?? ""}`) ?? 0 })),
    };
  });
}
