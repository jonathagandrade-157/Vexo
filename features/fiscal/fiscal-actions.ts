"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { cancelDocument, queryDocument, sendDocument, type FlowResult } from "./fiscal-flow";
import { describeFiscalError, onlyDigits } from "./fiscal-schema";
import { FiscalRpcError, providerFor, rawToStored, rpcStore } from "./fiscal-server";

/**
 * Fiscal (JON-190). Cliente de SESSÃO; o banco confere `fiscal.manage`.
 * Hoje o único emissor é o SIMULADO — sem valor fiscal.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context(): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "fiscal.manage" });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId: membership.tenant.id };
}

function fail(error: unknown): { ok: false; error: string } {
  if (error instanceof FiscalRpcError || error instanceof Error) return { ok: false, error: describeFiscalError(error.message) };
  return { ok: false, error: describeFiscalError(undefined) };
}

function done(id?: string) {
  revalidatePath("/painel/fiscal");
  if (id) revalidatePath(`/painel/fiscal/${id}`);
}

async function loadDoc(supabase: Supabase, tenantId: string, id: string) {
  const { data } = await supabase
    .from("fiscal_documents")
    .select("id, status, attempts, access_key, model, recipient_document, total_cents, provider")
    .eq("tenant_id", tenantId)
    .eq("id", id)
    .maybeSingle();
  return data as { id: string; status: "draft"; attempts: number; access_key: string; model: "65"; recipient_document: string | null; total_cents: number; provider: string } | null;
}

function describeFlow(r: FlowResult): string {
  switch (r.kind) {
    case "authorized":
      return r.duplicate ? "Autorizado (o emissor já tinha este documento; nada foi emitido em dobro)." : "Autorizado.";
    case "rejected":
      return `Rejeitado: ${r.code} — ${r.message}`;
    case "no_response":
      return "Enviado, mas o emissor não respondeu. Reconsulte antes de qualquer reenvio.";
    case "released":
      return "O emissor não recebeu. Pode enviar de novo com o mesmo número.";
    default:
      return "Nada a fazer: o documento já está resolvido.";
  }
}

export async function saveFiscalSettingsAction(input: {
  uf: string;
  operation: string;
  providerCandidate: string;
  credentialRef: string;
  decisionStatus: string;
  decisionNote: string;
  simulateLostResponse: boolean;
}): Promise<Result> {
  if (!["pending", "confirmed"].includes(input.decisionStatus)) return { ok: false, error: "Envio inválido." };
  if (input.uf && !/^[A-Za-z]{2}$/.test(input.uf.trim())) return { ok: false, error: "UF inválida." };
  if (input.credentialRef && !/^[a-z0-9][a-z0-9:/_.-]{2,119}$/.test(input.credentialRef.trim()))
    return { ok: false, error: "Informe só o nome da credencial no cofre (ex.: vault:fiscal/minha-loja/a1), nunca o certificado ou a senha." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("fiscal_save_settings", {
    p_tenant_id: ctx.tenantId,
    p_uf: input.uf.trim().toUpperCase(),
    p_operation: input.operation.slice(0, 120),
    p_provider_candidate: input.providerCandidate.slice(0, 120),
    p_credential_ref: input.credentialRef.trim(),
    p_decision_status: input.decisionStatus,
    p_decision_note: input.decisionNote.slice(0, 1000),
    p_simulate_lost_response: input.simulateLostResponse,
  });
  if (error) return { ok: false, error: describeFiscalError(error.message) };
  done();
  return { ok: true, data: undefined };
}

export async function prepareDocumentAction(input: { sourceType: string; reference: string; recipientDocument: string; recipientName: string }): Promise<Result<{ id: string; duplicate: boolean }>> {
  if (!["pos_sale", "site_order", "after_sales"].includes(input.sourceType) || !input.reference.trim() || input.reference.length > 64) return { ok: false, error: "Informe a venda, o pedido ou o protocolo." };
  const doc = onlyDigits(input.recipientDocument);
  if (doc && doc.length !== 11 && doc.length !== 14) return { ok: false, error: "CPF/CNPJ precisa ter 11 ou 14 dígitos." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("fiscal_prepare_document", {
    p_tenant_id: ctx.tenantId,
    p_source_type: input.sourceType,
    p_reference: input.reference.trim(),
    p_recipient_document: doc || null,
    p_recipient_name: input.recipientName.slice(0, 200),
  });
  if (error) return { ok: false, error: describeFiscalError(error.message) };
  done();
  const r = data as { status: string; document: { id: string } };
  return { ok: true, data: { id: r.document.id, duplicate: r.status === "duplicate" } };
}

export async function sendDocumentAction(documentId: string): Promise<Result<{ message: string }>> {
  if (!UUID.test(documentId)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  try {
    const doc = await loadDoc(ctx.supabase, ctx.tenantId, documentId);
    if (!doc) return { ok: false, error: "Documento não encontrado." };
    const r = await sendDocument(rpcStore(ctx.supabase, ctx.tenantId), providerFor(doc.provider, ctx.supabase, ctx.tenantId), documentId);
    done(documentId);
    return { ok: true, data: { message: describeFlow(r) } };
  } catch (error) {
    done(documentId);
    return fail(error);
  }
}

export async function queryDocumentAction(documentId: string): Promise<Result<{ message: string }>> {
  if (!UUID.test(documentId)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  try {
    const doc = await loadDoc(ctx.supabase, ctx.tenantId, documentId);
    if (!doc) return { ok: false, error: "Documento não encontrado." };
    const r = await queryDocument(rpcStore(ctx.supabase, ctx.tenantId), providerFor(doc.provider, ctx.supabase, ctx.tenantId), rawToStored(doc));
    done(documentId);
    return { ok: true, data: { message: describeFlow(r) } };
  } catch (error) {
    return fail(error);
  }
}

export async function correctDocumentAction(documentId: string, recipientDocument: string, recipientName: string): Promise<Result> {
  if (!UUID.test(documentId)) return { ok: false, error: "Envio inválido." };
  const doc = onlyDigits(recipientDocument);
  if (doc && doc.length !== 11 && doc.length !== 14) return { ok: false, error: "CPF/CNPJ precisa ter 11 ou 14 dígitos." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("fiscal_correct_document", { p_tenant_id: ctx.tenantId, p_document_id: documentId, p_recipient_document: doc || null, p_recipient_name: recipientName.slice(0, 200) });
  if (error) return { ok: false, error: describeFiscalError(error.message) };
  done(documentId);
  return { ok: true, data: undefined };
}

export async function cancelDocumentAction(documentId: string, reason: string): Promise<Result> {
  if (!UUID.test(documentId)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  try {
    const doc = await loadDoc(ctx.supabase, ctx.tenantId, documentId);
    if (!doc) return { ok: false, error: "Documento não encontrado." };
    const r = await cancelDocument(rpcStore(ctx.supabase, ctx.tenantId), providerFor(doc.provider, ctx.supabase, ctx.tenantId), rawToStored(doc), reason);
    if (!r.ok) return { ok: false, error: r.code === "local" ? r.message : `Emissor recusou: ${r.code} — ${r.message}` };
    done(documentId);
    return { ok: true, data: undefined };
  } catch (error) {
    return fail(error);
  }
}

export async function grantAccountantAction(email: string, days: number): Promise<Result> {
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) || !Number.isInteger(days) || days < 1 || days > 366) return { ok: false, error: "Informe um e-mail válido e de 1 a 366 dias." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("fiscal_grant_accountant", { p_tenant_id: ctx.tenantId, p_email: email.trim(), p_days: days });
  if (error) return { ok: false, error: describeFiscalError(error.message) };
  done();
  return { ok: true, data: undefined };
}

export async function revokeAccountantAction(grantId: string): Promise<Result> {
  if (!UUID.test(grantId)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("fiscal_revoke_accountant", { p_tenant_id: ctx.tenantId, p_grant_id: grantId });
  if (error) return { ok: false, error: describeFiscalError(error.message) };
  done();
  return { ok: true, data: undefined };
}
