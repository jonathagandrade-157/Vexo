import { ErpRejectedError, ErpTransportError, type ErpBalance, type ErpCatalogItem, type ErpProvider } from "./types";

/** Chamada à função `erp_simulator` (service_role). Lança o erro do banco como `Error(message)`. */
export type SimulatorCall = (op: string, payload: Record<string, unknown>) => Promise<unknown>;

type SimResult = Record<string, unknown> & { lost?: boolean; rejected?: boolean; code?: string; message?: string };

/**
 * ERP simulado: guarda catálogo, saldo versionado e vendas no próprio banco
 * (tabelas erp_simulator_*). Reproduz indisponibilidade (o ERP não recebe
 * nada) e resposta perdida (o ERP recebeu, mas a resposta não voltou).
 */
export function createSimulatedProvider(call: SimulatorCall): ErpProvider {
  const run = async (op: string, payload: Record<string, unknown>): Promise<SimResult> => {
    let result: SimResult;
    try {
      result = (await call(op, payload)) as SimResult;
    } catch (error) {
      if (error instanceof Error && error.message.includes("erp_simulator_unavailable")) throw new ErpTransportError("unavailable");
      throw error;
    }
    if (result && !Array.isArray(result) && result.rejected) throw new ErpRejectedError(String(result.code), String(result.message));
    if (result && !Array.isArray(result) && result.lost) throw new ErpTransportError("lost_response");
    return result;
  };
  const toBalance = (r: Record<string, unknown>): ErpBalance => ({
    external_id: String(r.external_id),
    balance: Number(r.balance),
    version: Number(r.version),
    absorbed: (r.absorbed as string[]) ?? [],
  });
  return {
    async listCatalog() {
      return (await run("list_catalog", {})) as unknown as ErpCatalogItem[];
    },
    async postSale(document) {
      const r = await run("post_sale", document as unknown as Record<string, unknown>);
      return { externalId: String(r.external_id), duplicate: Boolean(r.duplicate) };
    },
    async pushStockEvent(event) {
      return toBalance(await run("push_stock_event", event as unknown as Record<string, unknown>));
    },
    async getBalances(externalIds) {
      if (externalIds.length === 0) return [];
      return ((await run("get_balances", { external_ids: externalIds })) as unknown as Array<Record<string, unknown>>).map(toBalance);
    },
  };
}
