import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface FiscalSettings {
  environment: string;
  provider: string;
  uf: string | null;
  operation: string | null;
  providerCandidate: string | null;
  credentialRef: string | null;
  decisionStatus: "pending" | "confirmed";
  decisionNote: string | null;
  simulateLostResponse: boolean;
}

export interface FiscalDocumentRow {
  id: string;
  kind: string;
  model: string;
  environment: string;
  status: string;
  series: number;
  number: number;
  accessKey: string;
  sourceType: string;
  sourceRef: string;
  recipientDocument: string | null;
  totalCents: number;
  issuedOn: string;
  attempts: number;
  protocol: string | null;
  rejectionCode: string | null;
  rejectionMessage: string | null;
}

export interface FiscalDocumentDetail extends FiscalDocumentRow {
  recipientName: string | null;
  items: Array<{ description: string; quantity: number; unit_cents: number }>;
  related: { id: string; accessKey: string; number: number } | null;
  cancelReason: string | null;
  events: Array<{ kind: string; attempt: number | null; code: string | null; message: string | null; createdAt: string }>;
}

const DEFAULT_SETTINGS: FiscalSettings = {
  environment: "simulated",
  provider: "simulated",
  uf: null,
  operation: null,
  providerCandidate: null,
  credentialRef: null,
  decisionStatus: "pending",
  decisionNote: null,
  simulateLostResponse: false,
};

export async function getFiscalSettings(tenantId: string): Promise<FiscalSettings> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("fiscal_settings").select("*").eq("tenant_id", tenantId).maybeSingle();
  if (!data) return DEFAULT_SETTINGS;
  const s = data as Record<string, unknown>;
  return {
    environment: String(s.environment),
    provider: String(s.provider),
    uf: (s.uf as string) ?? null,
    operation: (s.operation as string) ?? null,
    providerCandidate: (s.provider_candidate as string) ?? null,
    credentialRef: (s.credential_ref as string) ?? null,
    decisionStatus: s.decision_status as "pending" | "confirmed",
    decisionNote: (s.decision_note as string) ?? null,
    simulateLostResponse: Boolean(s.simulate_lost_response),
  };
}

const DOC_COLUMNS =
  "id, kind, model, environment, status, series, number, access_key, source_type, source_ref, recipient_document, total_cents, issued_on, attempts, protocol, rejection_code, rejection_message";

type RawDoc = {
  id: string;
  kind: string;
  model: string;
  environment: string;
  status: string;
  series: number;
  number: number;
  access_key: string;
  source_type: string;
  source_ref: string;
  recipient_document: string | null;
  total_cents: number | string;
  issued_on: string;
  attempts: number;
  protocol: string | null;
  rejection_code: string | null;
  rejection_message: string | null;
};

function mapDoc(d: RawDoc): FiscalDocumentRow {
  return {
    id: d.id,
    kind: d.kind,
    model: d.model,
    environment: d.environment,
    status: d.status,
    series: d.series,
    number: d.number,
    accessKey: d.access_key,
    sourceType: d.source_type,
    sourceRef: d.source_ref,
    recipientDocument: d.recipient_document,
    totalCents: Number(d.total_cents),
    issuedOn: d.issued_on,
    attempts: d.attempts,
    protocol: d.protocol,
    rejectionCode: d.rejection_code,
    rejectionMessage: d.rejection_message,
  };
}

export async function listFiscalDocuments(tenantId: string): Promise<FiscalDocumentRow[]> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("fiscal_documents").select(DOC_COLUMNS).eq("tenant_id", tenantId).order("created_at", { ascending: false }).limit(100);
  return ((data ?? []) as RawDoc[]).map(mapDoc);
}

export async function getFiscalDocument(tenantId: string, id: string): Promise<FiscalDocumentDetail | null> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("fiscal_documents")
    .select(`${DOC_COLUMNS}, recipient_name, items, cancel_reason, related_document_id, fiscal_document_events(kind, attempt, code, message, created_at)`)
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  if (!data) return null;
  const raw = data as unknown as RawDoc & {
    recipient_name: string | null;
    items: FiscalDocumentDetail["items"];
    cancel_reason: string | null;
    related_document_id: string | null;
    fiscal_document_events: Array<{ kind: string; attempt: number | null; code: string | null; message: string | null; created_at: string }>;
  };
  let related: FiscalDocumentDetail["related"] = null;
  if (raw.related_document_id) {
    const { data: r } = await supabase.from("fiscal_documents").select("id, access_key, number").eq("id", raw.related_document_id).maybeSingle();
    if (r) related = { id: r.id as string, accessKey: r.access_key as string, number: r.number as number };
  }
  return {
    ...mapDoc(raw),
    recipientName: raw.recipient_name,
    items: raw.items,
    related,
    cancelReason: raw.cancel_reason,
    events: [...raw.fiscal_document_events]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((e) => ({ kind: e.kind, attempt: e.attempt, code: e.code, message: e.message, createdAt: e.created_at })),
  };
}

export async function listAccountantGrants(tenantId: string) {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("fiscal_accountant_grants")
    .select("id, email, expires_at, revoked_at")
    .eq("tenant_id", tenantId)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  return (data ?? []) as Array<{ id: string; email: string; expires_at: string }>;
}
