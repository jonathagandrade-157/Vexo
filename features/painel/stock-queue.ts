import "server-only";

import { listSalesChannelConnections } from "@/features/sales-channels/data";
import { fetchStockDivergences } from "@/features/sales-channels/stock-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { sortStockQueue, type StockQueue, type StockQueueLine } from "./stock-queue-logic";

/**
 * Fila única de divergências de saldo de todos os canais ligados da loja
 * (JON-247). Mesma leitura da conferência de cada canal (JON-179), pelo
 * cliente de SESSÃO: a RLS e a própria função do banco limitam tudo à loja de
 * quem está logado e exigem `sales_channels.view`.
 * - sem `sales_channels.view`: o bloco não existe (`hidden`);
 * - qualquer canal que não leu: `error`, nunca "nenhuma divergência".
 */
export async function loadStockQueue(tenantId: string): Promise<StockQueue> {
  const supabase = await createSupabaseServerClient();
  const can = (key: string) => supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: key }).then(({ data, error }) => (error ? null : Boolean(data)));
  const [canView, canManage] = await Promise.all([can("sales_channels.view"), can("sales_channels.manage")]);
  if (canView === false) return { status: "hidden" };
  if (canView === null) return { status: "error" };

  let connections;
  try {
    connections = (await listSalesChannelConnections(tenantId)).filter((c) => c.status !== "disconnected");
  } catch {
    return { status: "error" };
  }
  if (connections.length === 0) return { status: "hidden" };

  const perConnection = await Promise.all(connections.map(async (c) => ({ c, items: await fetchStockDivergences(tenantId, c.id) })));
  if (perConnection.some((r) => r.items === null)) return { status: "error" };
  const lines: StockQueueLine[] = perConnection.flatMap(({ c, items }) =>
    (items ?? []).map((item) => ({ key: `${c.id}|${item.externalItemId}#${item.externalVariationId}`, channel: c.channel, connectionId: c.id, item })),
  );
  return { status: "ok", canManage: canManage === true, lines: sortStockQueue(lines) };
}
