import "server-only";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import type { CallbackStore } from "./callback";
import { createSimulatedProvider } from "./simulated";
import type { ErpProvider, ErpStore } from "./types";

/**
 * Acesso de servidor (service_role) ao conector de ERP. Só o worker, o cron
 * e o callback usam; o painel lê pelas políticas de RLS.
 */
async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await createSupabaseServiceRoleClient().rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

export const erpStore: ErpStore & CallbackStore = {
  claim: (connectionId, limit) => rpc("erp_claim_records", { p_connection_id: connectionId, p_limit: limit }),
  finish: (recordId, attempt, outcome, externalId, errorCode, errorMessage, result) =>
    rpc("erp_finish_record", {
      p_record_id: recordId,
      p_attempt: attempt,
      p_outcome: outcome,
      p_external_id: externalId,
      p_error_code: errorCode,
      p_error_message: errorMessage,
      p_result: result,
    }),
  applyCatalogItem: (recordId, attempt) => rpc("erp_apply_catalog_item", { p_record_id: recordId, p_attempt: attempt }),
  enqueueCatalog: (connectionId, items) => rpc("erp_enqueue_catalog", { p_connection_id: connectionId, p_items: items }),
  confirmBalance: (connectionId, b) =>
    rpc("erp_confirm_balance", { p_connection_id: connectionId, p_external_id: b.external_id, p_balance: b.balance, p_version: b.version, p_absorbed: b.absorbed }),
  linkedStockUnits: (connectionId) => rpc("erp_linked_stock_units", { p_connection_id: connectionId }),
  markSynced: async (connectionId) => {
    await rpc("erp_mark_synced", { p_connection_id: connectionId });
  },
  context: (connectionId) => rpc("erp_callback_context", { p_connection_id: connectionId }),
  recordEvent: (connectionId, eventId, kind) => rpc("erp_record_callback", { p_connection_id: connectionId, p_event_id: eventId, p_kind: kind }),
  finishEvent: async (connectionId, eventId, outcome) => {
    await rpc("erp_finish_callback", { p_connection_id: connectionId, p_event_id: eventId, p_outcome: outcome });
  },
  saleAccepted: (connectionId, key, externalId) => rpc("erp_sale_accepted", { p_connection_id: connectionId, p_key: key, p_external_id: externalId }),
};

/** Provedor da conexão. Hoje só o simulado; um ERP real entra aqui com o adaptador validado em conta de teste. */
export function providerFor(connection: { id: string; provider: string }): ErpProvider {
  if (connection.provider !== "simulated") throw new Error("erp provider not available");
  return createSimulatedProvider((op, payload) => rpc("erp_simulator", { p_connection_id: connection.id, p_op: op, p_payload: payload }));
}

export async function listActiveErpConnections(limit: number): Promise<Array<{ id: string; tenant_id: string; provider: string }>> {
  return rpc("erp_active_connections", { p_limit: limit });
}

export async function getErpConnectionForTenant(tenantId: string): Promise<{ id: string; provider: string; status: string } | null> {
  const { data } = await createSupabaseServiceRoleClient().from("erp_connections").select("id, provider, status").eq("tenant_id", tenantId).maybeSingle();
  return (data as { id: string; provider: string; status: string } | null) ?? null;
}
