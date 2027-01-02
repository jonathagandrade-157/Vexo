import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { buildSaleProfit, type MarginOrderPayload, type SaleProfit } from "./sale-profit-logic";

export type SaleProfitSource = { type: "site_order" | "pos_sale" | "channel_order"; id: string };

/**
 * - `ready`: a conta da venda.
 * - `pending`: a venda ainda não tem margem. No site ela é calculada quando o pagamento é aprovado; no marketplace, quando o canal confirma o pedido como pago.
 * - `error`: a leitura falhou ou os números não fecham; a tela diz isso, nunca mostra zero no lugar.
 */
export type SaleProfitView = { kind: "ready"; profit: SaleProfit } | { kind: "pending" } | { kind: "error" };

/**
 * Lucro de uma venda (JON-259) sem função nova no banco: lê `sale_margins` e chama
 * `margin_order`, as mesmas peças do relatório de margem, com a sessão da pessoa
 * (RLS e `margin.view`). Sem a permissão, a leitura volta vazia e a chamada é
 * recusada com 42501; a página nem chega aqui sem checar a permissão antes.
 */
export async function getSaleProfit(tenantId: string, source: SaleProfitSource): Promise<SaleProfitView> {
  const supabase = await createSupabaseServerClient();
  const found = await supabase
    .from("sale_margins")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("source_type", source.type)
    .eq("source_id", source.id)
    .maybeSingle();
  if (found.error) return { kind: "error" };
  if (!found.data) return { kind: "pending" };

  const detail = await supabase.rpc("margin_order", { p_tenant_id: tenantId, p_margin_id: found.data.id });
  if (detail.error || !detail.data) return { kind: "error" };

  const profit = buildSaleProfit(detail.data as unknown as MarginOrderPayload);
  return profit.state === "ok" ? { kind: "ready", profit } : { kind: "error" };
}
