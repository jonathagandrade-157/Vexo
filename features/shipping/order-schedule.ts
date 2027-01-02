import type { SupabaseClient } from "@supabase/supabase-js";

import type { RecordedDeliverySchedule } from "@/lib/orders/recorded-shipping";

/**
 * F-1b — dia e faixa gravados no pedido (`orders.delivery_date`, `delivery_slot_start`, `delivery_slot_end`, do rascunho SQL).
 * Leitura separada e tolerante, como a da zona: sem as colunas (rascunho ainda não aplicado) ou sem agendamento, devolve null.
 */
export async function readOrderSchedule(supabase: SupabaseClient, tenantId: string, orderId: string): Promise<RecordedDeliverySchedule | null> {
  const { data, error } = await supabase
    .from("orders")
    .select("delivery_date, delivery_slot_start, delivery_slot_end")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error || !data) return null;
  const row = data as { delivery_date?: string | null; delivery_slot_start?: string | null; delivery_slot_end?: string | null };
  if (!row.delivery_date || !row.delivery_slot_start || !row.delivery_slot_end) return null;
  return { date: row.delivery_date, start: row.delivery_slot_start, end: row.delivery_slot_end };
}
