import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface QueueEntry {
  source_type: "site_order" | "channel_order";
  source_id: string;
  reference: string;
  channel: string;
  customer: string | null;
  ordered_at: string;
  order_status: string;
  items: number;
  fulfillment_id: string | null;
  fulfillment_status: string | null;
}

export interface FulfillmentPackage {
  id: string;
  number: number;
  method: "shipping" | "pickup";
  status: string;
  carrier: string | null;
  trackingCode: string | null;
  pickupCode: string | null;
  pickedUpBy: string | null;
  items: Array<{ lineId: string; label: string; quantity: number }>;
}

export interface FulfillmentDetail {
  id: string;
  status: string;
  sourceType: "site_order" | "channel_order";
  sourceId: string;
  sourceRef: string;
  channel: string;
  customerName: string | null;
  lines: Array<{ id: string; label: string; sku: string | null; barcode: string | null; quantity: number; allocated: number; out: number }>;
  packages: FulfillmentPackage[];
  events: Array<{ kind: string; code: string | null; detail: Record<string, unknown> | null; actorName: string | null; packageNumber: number | null; createdAt: string }>;
}

export async function getFulfillmentQueue(tenantId: string): Promise<QueueEntry[]> {
  const result = await loadFulfillmentQueue(tenantId);
  return result.status === "ok" ? result.entries : [];
}

/**
 * Etapas da fila que o painel conta ("Para fazer agora"): pedido com algum
 * volume conferido esperando o despacho, ou pronto esperando o cliente
 * retirar. O número do painel é o tamanho desta lista filtrada.
 */
export const FULFILLMENT_STAGES = { despachar: "packed", retirada: "ready_for_pickup" } as const;
export type FulfillmentStage = keyof typeof FULFILLMENT_STAGES;

export function parseFulfillmentStage(value: string | undefined): FulfillmentStage | undefined {
  return value && Object.hasOwn(FULFILLMENT_STAGES, value) ? (value as FulfillmentStage) : undefined;
}

export type FulfillmentQueueResult = { status: "ok"; entries: QueueEntry[] } | { status: "error" };

/** A fila (com ou sem etapa). `error` = a leitura falhou: a tela não pode mostrar "nenhum pedido" nem zero. */
export async function loadFulfillmentQueue(tenantId: string, stage?: FulfillmentStage): Promise<FulfillmentQueueResult> {
  const supabase = await createSupabaseServerClient();
  const [queue, packages] = await Promise.all([
    supabase.rpc("fulfillment_queue", { p_tenant_id: tenantId }),
    stage
      ? supabase.from("fulfillment_packages").select("fulfillment_id").eq("tenant_id", tenantId).eq("status", FULFILLMENT_STAGES[stage])
      : Promise.resolve({ data: [] as Array<{ fulfillment_id: string }>, error: null }),
  ]);
  if (queue.error || packages.error) {
    console.error("[loadFulfillmentQueue] failed", { tenantId, code: queue.error?.code ?? packages.error?.code });
    return { status: "error" };
  }
  const entries = (queue.data ?? []) as QueueEntry[];
  if (!stage) return { status: "ok", entries };
  const withStage = new Set(((packages.data ?? []) as Array<{ fulfillment_id: string }>).map((p) => p.fulfillment_id));
  return { status: "ok", entries: entries.filter((entry) => entry.fulfillment_id !== null && withStage.has(entry.fulfillment_id)) };
}

export async function getFulfillment(tenantId: string, id: string): Promise<FulfillmentDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("fulfillments")
    .select(
      "id, status, source_type, source_id, source_ref, channel, customer_name, fulfillment_lines(id, label, sku, barcode, quantity), fulfillment_packages(id, number, method, status, carrier, tracking_code, pickup_code, picked_up_by, fulfillment_package_items(line_id, quantity)), fulfillment_events(kind, code, detail, actor_name, package_id, created_at)",
    )
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  type Raw = {
    id: string;
    status: string;
    source_type: "site_order" | "channel_order";
    source_id: string;
    source_ref: string;
    channel: string;
    customer_name: string | null;
    fulfillment_lines: Array<{ id: string; label: string; sku: string | null; barcode: string | null; quantity: number }>;
    fulfillment_packages: Array<{
      id: string;
      number: number;
      method: "shipping" | "pickup";
      status: string;
      carrier: string | null;
      tracking_code: string | null;
      pickup_code: string | null;
      picked_up_by: string | null;
      fulfillment_package_items: Array<{ line_id: string; quantity: number }>;
    }>;
    fulfillment_events: Array<{ kind: string; code: string | null; detail: Record<string, unknown> | null; actor_name: string | null; package_id: string | null; created_at: string }>;
  };
  const raw = data as unknown as Raw;
  const labelOf = new Map(raw.fulfillment_lines.map((l) => [l.id, l.label]));
  const packages = [...raw.fulfillment_packages].sort((a, b) => a.number - b.number);
  const numberOf = new Map(packages.map((p) => [p.id, p.number]));
  const sumFor = (lineId: string, statuses?: string[]) =>
    packages
      .filter((p) => p.status !== "cancelled" && (!statuses || statuses.includes(p.status)))
      .flatMap((p) => p.fulfillment_package_items)
      .filter((i) => i.line_id === lineId)
      .reduce((s, i) => s + i.quantity, 0);
  return {
    id: raw.id,
    status: raw.status,
    sourceType: raw.source_type,
    sourceId: raw.source_id,
    sourceRef: raw.source_ref,
    channel: raw.channel,
    customerName: raw.customer_name,
    lines: [...raw.fulfillment_lines]
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((l) => ({ ...l, allocated: sumFor(l.id), out: sumFor(l.id, ["shipped", "delivered"]) })),
    packages: packages.map((p) => ({
      id: p.id,
      number: p.number,
      method: p.method,
      status: p.status,
      carrier: p.carrier,
      trackingCode: p.tracking_code,
      pickupCode: p.pickup_code,
      pickedUpBy: p.picked_up_by,
      items: p.fulfillment_package_items.map((i) => ({ lineId: i.line_id, label: labelOf.get(i.line_id) ?? "", quantity: i.quantity })),
    })),
    events: [...raw.fulfillment_events]
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, 40)
      .map((e) => ({ kind: e.kind, code: e.code, detail: e.detail, actorName: e.actor_name, packageNumber: e.package_id ? (numberOf.get(e.package_id) ?? null) : null, createdAt: e.created_at })),
  };
}

/** Volumes do pedido do site, para a tela do pedido. */
export async function getOrderPackages(tenantId: string, orderId: string) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("fulfillments")
    .select("id, status, fulfillment_packages(number, method, status, carrier, tracking_code)")
    .eq("tenant_id", tenantId)
    .eq("source_type", "site_order")
    .eq("source_id", orderId)
    .maybeSingle();
  if (!data) return null;
  const raw = data as unknown as { id: string; status: string; fulfillment_packages: Array<{ number: number; method: string; status: string; carrier: string | null; tracking_code: string | null }> };
  return { id: raw.id, status: raw.status, packages: [...raw.fulfillment_packages].sort((a, b) => a.number - b.number) };
}

/** Dados da etiqueta (volume de envio). */
export async function getPackageLabel(tenantId: string, packageId: string) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("fulfillment_packages")
    .select("id, fulfillment_id, number, method, status, carrier, tracking_code, label_generated_at, fulfillments(source_type, source_id, source_ref, channel, customer_name), fulfillment_package_items(quantity, fulfillment_lines(label, sku))")
    .eq("tenant_id", tenantId)
    .eq("id", packageId)
    .maybeSingle();
  if (!data) return null;
  const raw = data as unknown as {
    id: string;
    fulfillment_id: string;
    number: number;
    method: string;
    status: string;
    carrier: string | null;
    tracking_code: string | null;
    label_generated_at: string | null;
    fulfillments: { source_type: string; source_id: string; source_ref: string; channel: string; customer_name: string | null };
    fulfillment_package_items: Array<{ quantity: number; fulfillment_lines: { label: string; sku: string | null } }>;
  };
  let address: Record<string, string> | null = null;
  if (raw.fulfillments.source_type === "site_order") {
    const { data: order } = await supabase.from("orders").select("shipping_address").eq("tenant_id", tenantId).eq("id", raw.fulfillments.source_id).maybeSingle();
    address = (order?.shipping_address as Record<string, string> | undefined) ?? null;
  }
  const { count } = await supabase
    .from("fulfillment_packages")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .eq("fulfillment_id", raw.fulfillment_id)
    .neq("status", "cancelled");
  return { ...raw, address, totalPackages: count ?? 1 };
}
