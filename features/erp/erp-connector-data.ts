import "server-only";

import { displayErpErrorDetail } from "@/features/erp/erp-connector-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface ErpConnectionView {
  id: string;
  provider: string;
  providerCandidate: string | null;
  credentialRef: string | null;
  status: string;
  simulateUnavailable: boolean;
  simulateLostResponse: boolean;
  lastSyncAt: string | null;
  lastCatalogAt: string | null;
  lastBalanceAt: string | null;
}

export interface ErpRecordView {
  id: string;
  kind: string;
  direction: string;
  sourceType: string | null;
  reference: string | null;
  status: string;
  attempts: number;
  nextAttemptAt: string;
  externalId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

export async function getErpConnection(tenantId: string): Promise<ErpConnectionView | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("erp_connections")
    .select("id, provider, provider_candidate, credential_ref, status, simulate_unavailable, simulate_lost_response, last_sync_at, last_catalog_at, last_balance_at")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!data) return null;
  return {
    id: data.id,
    provider: data.provider,
    providerCandidate: data.provider_candidate,
    credentialRef: data.credential_ref,
    status: data.status,
    simulateUnavailable: data.simulate_unavailable,
    simulateLostResponse: data.simulate_lost_response,
    lastSyncAt: data.last_sync_at,
    lastCatalogAt: data.last_catalog_at,
    lastBalanceAt: data.last_balance_at,
  };
}

export async function listErpRecords(tenantId: string, filter: "attention" | "all"): Promise<{ records: ErpRecordView[]; counts: Record<string, number> }> {
  const supabase = await createSupabaseServerClient();
  let query = supabase
    .from("erp_sync_records")
    .select("id, kind, direction, source_type, reference, status, attempts, next_attempt_at, external_id, last_error_code, last_error_message, updated_at")
    .eq("tenant_id", tenantId)
    .order("updated_at", { ascending: false })
    .limit(100);
  if (filter === "attention") query = query.in("status", ["failed", "review", "dead"]);
  const [{ data }, { data: all }] = await Promise.all([query, supabase.from("erp_sync_records").select("status").eq("tenant_id", tenantId).limit(5000)]);
  const counts: Record<string, number> = {};
  for (const r of all ?? []) counts[r.status as string] = (counts[r.status as string] ?? 0) + 1;
  return {
    counts,
    records: (data ?? []).map((r) => ({
      id: r.id,
      kind: r.kind,
      direction: r.direction,
      sourceType: r.source_type,
      reference: r.reference,
      status: r.status,
      attempts: r.attempts,
      nextAttemptAt: r.next_attempt_at,
      externalId: r.external_id,
      errorCode: r.last_error_code,
      errorMessage: displayErpErrorDetail(r.last_error_code, r.last_error_message),
      updatedAt: r.updated_at,
    })),
  };
}

export async function getErpReconciliation(tenantId: string) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.rpc("erp_stock_reconciliation", { p_tenant_id: tenantId });
  return (data ?? []) as Array<{ external_id: string; label: string; local: number; erp_balance: number | null; erp_version: number | null; pending: number; difference: number | null }>;
}
