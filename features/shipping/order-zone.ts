import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * F-1a — zona de entrega gravada no pedido (`orders.shipping_zone_name`, do rascunho SQL). Leitura separada e tolerante: sem a
 * coluna (rascunho ainda não aplicado) ou sem zona, devolve null e nada muda na tela.
 */
export async function readOrderZoneName(supabase: SupabaseClient, tenantId: string, orderId: string): Promise<string | null> {
  const { data, error } = await supabase.from("orders").select("shipping_zone_name").eq("id", orderId).eq("tenant_id", tenantId).maybeSingle();
  if (error || !data) return null;
  const name = (data as { shipping_zone_name?: string | null }).shipping_zone_name;
  return typeof name === "string" && name.trim() !== "" ? name : null;
}
