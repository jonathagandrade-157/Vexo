import "server-only";

import type { createSupabaseServerClient } from "@/lib/supabase/server";
import { FiscalTransportError, type FiscalProvider, type FiscalStore, type StoredDocument } from "./fiscal-flow";

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

type RawDoc = { id: string; status: StoredDocument["status"]; attempts: number; access_key: string; model: "55" | "65"; recipient_document: string | null; total_cents: number | string };

function toStored(d: RawDoc): StoredDocument {
  return { id: d.id, status: d.status, attempts: d.attempts, accessKey: d.access_key, model: d.model, recipientDocument: d.recipient_document, totalCents: Number(d.total_cents) };
}

export class FiscalRpcError extends Error {}

/** Persistência pelas RPCs (sessão do usuário; o banco confere permissão e loja). */
export function rpcStore(supabase: Supabase, tenantId: string): FiscalStore {
  return {
    async beginAttempt(documentId) {
      const { data, error } = await supabase.rpc("fiscal_begin_attempt", { p_tenant_id: tenantId, p_document_id: documentId });
      if (error) throw new FiscalRpcError(error.message);
      const r = data as { status: string; attempt?: number; document: RawDoc };
      return r.status === "duplicate" ? { duplicate: true, document: toStored(r.document) } : { duplicate: false, attempt: r.attempt!, document: toStored(r.document) };
    },
    async recordOutcome(documentId, attempt, via, outcome) {
      const { data, error } = await supabase.rpc("fiscal_record_outcome", { p_tenant_id: tenantId, p_document_id: documentId, p_attempt: attempt, p_via: via, p_outcome: outcome });
      if (error) throw new FiscalRpcError(error.message);
      return toStored((data as { document: RawDoc }).document);
    },
    async recordCancel(documentId, reason, protocol) {
      const { data, error } = await supabase.rpc("fiscal_record_cancel", { p_tenant_id: tenantId, p_document_id: documentId, p_reason: reason, p_protocol: protocol });
      if (error) throw new FiscalRpcError(error.message);
      return toStored((data as { document: RawDoc }).document);
    },
  };
}

/**
 * Emissor SIMULADO: fala com o simulador no próprio banco
 * (`fiscal_simulator`). Não contata SEFAZ nem emissor; sem valor fiscal.
 * A "perda de resposta" vira FiscalTransportError, como um timeout real.
 */
export function simulatedProvider(supabase: Supabase, tenantId: string): FiscalProvider {
  const call = async (op: string, accessKey: string) => {
    const { data, error } = await supabase.rpc("fiscal_simulator", { p_tenant_id: tenantId, p_op: op, p_access_key: accessKey, p_payload: {} });
    if (error) throw new FiscalRpcError(error.message);
    return data as Record<string, string | boolean>;
  };
  return {
    id: "simulated",
    async submit(doc) {
      const r = await call("submit", doc.accessKey);
      if (r.status === "lost") throw new FiscalTransportError("O emissor simulado não respondeu (perda de resposta simulada)");
      if (r.status === "authorized") return { status: "authorized", protocol: String(r.protocol), duplicate: Boolean(r.duplicate), code: r.code ? String(r.code) : undefined };
      return { status: "rejected", code: String(r.code), message: String(r.message) };
    },
    async query(accessKey) {
      const r = await call("query", accessKey);
      return r.status === "authorized" ? { status: "authorized", protocol: String(r.protocol) } : { status: "not_found" };
    },
    async cancel(accessKey) {
      const r = await call("cancel", accessKey);
      return r.status === "cancelled" ? { status: "cancelled", protocol: String(r.protocol) } : { status: "rejected", code: String(r.code), message: String(r.message) };
    },
  };
}

/** Só existe o simulado. Um emissor real entra aqui depois da decisão fiscal. */
export function providerFor(provider: string, supabase: Supabase, tenantId: string): FiscalProvider {
  if (provider === "simulated") return simulatedProvider(supabase, tenantId);
  throw new FiscalRpcError(`emitter ${provider} not available`);
}

export function rawToStored(d: RawDoc): StoredDocument {
  return toStored(d);
}
