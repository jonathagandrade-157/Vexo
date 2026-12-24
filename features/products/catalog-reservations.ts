/**
 * JON-222 — reservas ativas por linha de estoque para os cards do catálogo.
 *
 * Antes, um único `.in("inventory_id", [...todos])`: num catálogo grande a
 * URL passava do limite e a resposta vinha com no máximo `max_rows` (1000)
 * linhas, e o reservado virava "—" ou ficava menor, sem aviso. Agora os ids
 * vão em lotes e cada lote é paginado até a última página.
 */
export const RESERVATION_ID_BATCH = 100;
export const RESERVATION_PAGE_SIZE = 1000;

type Page = { data: Array<{ inventory_id: string; quantity: number }> | null; error: unknown };

/** Só o pedaço do cliente Supabase que a consulta usa (facilita o teste). */
export interface ReservationsClient {
  from(table: "stock_reservations"): {
    select(columns: string): {
      eq(column: string, value: string): {
        eq(column: string, value: string): {
          in(column: string, values: string[]): {
            order(column: string): { range(from: number, to: number): PromiseLike<Page> };
          };
        };
      };
    };
  };
}

/** Soma das reservas ativas por inventory_id, ou `null` se alguma leitura falhar (sem acesso ou erro). */
export async function fetchActiveReservations(
  client: ReservationsClient,
  tenantId: string,
  inventoryIds: string[],
  { batch = RESERVATION_ID_BATCH, pageSize = RESERVATION_PAGE_SIZE } = {},
): Promise<Map<string, number> | null> {
  const totals = new Map<string, number>();
  for (let start = 0; start < inventoryIds.length; start += batch) {
    const ids = inventoryIds.slice(start, start + batch);
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await client
        .from("stock_reservations")
        .select("id, inventory_id, quantity")
        .eq("tenant_id", tenantId)
        .eq("status", "active")
        .in("inventory_id", ids)
        .order("id")
        .range(from, from + pageSize - 1);
      if (error) return null;
      const rows = data ?? [];
      for (const r of rows) totals.set(r.inventory_id, (totals.get(r.inventory_id) ?? 0) + r.quantity);
      if (rows.length < pageSize) break;
    }
  }
  return totals;
}
