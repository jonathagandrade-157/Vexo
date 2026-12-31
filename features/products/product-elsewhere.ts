import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * JON-266 F — "Este produto em outros lugares": só CONTA e aponta; os dados
 * continuam morando nas telas de origem (estoque, anúncios, margem, pedidos).
 * Tudo escopado ao tenant da sessão e lido com a sessão da pessoa (RLS).
 * Cada leitura só roda se a pessoa tem a permissão da tela de destino.
 */
export interface ProductElsewhere {
  listings: { channel: string; count: number }[] | null;
  orders: { count: number; recent: { id: string; number: string; at: string }[] } | null;
}

export async function getProductElsewhere(
  tenantId: string,
  productId: string,
  can: { channels: boolean; orders: boolean },
): Promise<ProductElsewhere> {
  const supabase = await createSupabaseServerClient();

  const [links, items] = await Promise.all([
    can.channels ? supabase.from("sales_channel_listing_links").select("channel").eq("tenant_id", tenantId).eq("product_id", productId) : null,
    can.orders
      ? supabase
          .from("order_items")
          .select("order_id, orders(id, order_number, created_at)")
          .eq("tenant_id", tenantId)
          .eq("product_id", productId)
          .order("created_at", { ascending: false })
          .limit(50)
      : null,
  ]);

  let listings: ProductElsewhere["listings"] = null;
  if (links && !links.error) {
    const byChannel = new Map<string, number>();
    for (const row of (links.data ?? []) as { channel: string }[]) byChannel.set(row.channel, (byChannel.get(row.channel) ?? 0) + 1);
    listings = [...byChannel.entries()].map(([channel, count]) => ({ channel, count }));
  }

  let orders: ProductElsewhere["orders"] = null;
  if (items && !items.error) {
    type Row = { order_id: string; orders: { id: string; order_number: string; created_at: string } | { id: string; order_number: string; created_at: string }[] | null };
    const seen = new Set<string>();
    const recent: { id: string; number: string; at: string }[] = [];
    for (const row of (items.data ?? []) as Row[]) {
      const order = Array.isArray(row.orders) ? row.orders[0] : row.orders;
      if (!order || seen.has(order.id)) continue;
      seen.add(order.id);
      recent.push({ id: order.id, number: order.order_number, at: order.created_at });
    }
    recent.sort((a, b) => (a.at < b.at ? 1 : -1));
    orders = { count: recent.length, recent: recent.slice(0, 3) };
  }

  return { listings, orders };
}
