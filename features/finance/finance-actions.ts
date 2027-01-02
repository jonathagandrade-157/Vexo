"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { describeFinanceError, parseAmountToCents, parseBankStatement, parseDate, parsePayoutReport, type FinanceResult } from "./finance-schema";

/**
 * Financeiro (JON-189). Cliente de SESSÃO: o banco confere
 * `finance.manage` e a loja; liquidações, estornos e importações são
 * idempotentes (chave por operação, hash do arquivo).
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const METHODS = ["cash", "pix", "card", "bank_transfer", "boleto", "marketplace_payout", "other"];
const MAX_FILE_CHARS = 2_000_000;

async function context(): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "finance.manage" });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId: membership.tenant.id };
}

function validKey(key: unknown): key is string {
  return typeof key === "string" && key.length >= 8 && key.length <= 120;
}

function done() {
  revalidatePath("/painel/financeiro", "layout");
}

export async function createTitleAction(
  key: string,
  input: { direction: string; counterparty: string; description: string; firstDue: string; amount: string; installments: string },
): Promise<FinanceResult<{ duplicate: boolean }>> {
  const amount = parseAmountToCents(input.amount);
  const due = parseDate(input.firstDue);
  const installments = Number(input.installments);
  if (!validKey(key) || !["payable", "receivable"].includes(input.direction)) return { ok: false, error: "Envio inválido." };
  if (!input.description.trim() || input.description.length > 300) return { ok: false, error: "Descreva o lançamento." };
  if (amount === null || amount <= 0) return { ok: false, error: "Valor inválido." };
  if (!due) return { ok: false, error: "Vencimento inválido." };
  if (!Number.isInteger(installments) || installments < 1 || installments > 48) return { ok: false, error: "Use de 1 a 48 parcelas." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("finance_create_title", {
    p_tenant_id: ctx.tenantId,
    p_key: key,
    p_direction: input.direction,
    p_counterparty: input.counterparty.trim().slice(0, 200),
    p_description: input.description.trim(),
    p_first_due: due,
    p_amount_cents: amount,
    p_installments: installments,
  });
  if (error) return { ok: false, error: describeFinanceError(error.message) };
  done();
  return { ok: true, data: { duplicate: (data as { status: string }).status === "duplicate" } };
}

export async function settleTitleAction(key: string, titleId: string, input: { amount: string; settledOn: string; method: string; note: string }): Promise<FinanceResult> {
  const amount = parseAmountToCents(input.amount);
  const on = parseDate(input.settledOn);
  if (!validKey(key) || !UUID.test(titleId) || !METHODS.includes(input.method)) return { ok: false, error: "Envio inválido." };
  if (amount === null || amount <= 0) return { ok: false, error: "Valor inválido." };
  if (!on) return { ok: false, error: "Data inválida." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("finance_settle", {
    p_tenant_id: ctx.tenantId,
    p_key: key,
    p_title_id: titleId,
    p_amount_cents: amount,
    p_settled_on: on,
    p_method: input.method,
    p_note: input.note.slice(0, 500),
  });
  if (error) return { ok: false, error: describeFinanceError(error.message) };
  done();
  return { ok: true, data: undefined };
}

export async function reverseSettlementAction(settlementId: string, reason: string): Promise<FinanceResult> {
  if (!UUID.test(settlementId)) return { ok: false, error: "Envio inválido." };
  if (!reason.trim() || reason.length > 500) return { ok: false, error: "Informe o motivo do estorno." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("finance_reverse_settlement", { p_tenant_id: ctx.tenantId, p_settlement_id: settlementId, p_reason: reason.trim() });
  if (error) return { ok: false, error: describeFinanceError(error.message) };
  done();
  return { ok: true, data: undefined };
}

export async function importStatementAction(kind: "bank" | "payout", fileName: string, content: string): Promise<FinanceResult<{ duplicate: boolean; result: Record<string, number> }>> {
  if (!["bank", "payout"].includes(kind) || !fileName.trim()) return { ok: false, error: "Envio inválido." };
  if (content.length === 0 || content.length > MAX_FILE_CHARS) return { ok: false, error: "Arquivo vazio ou grande demais (até 2 MB)." };
  const parsed = kind === "bank" ? parseBankStatement(content) : parsePayoutReport(content);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  // O hash identifica o arquivo: o mesmo conteúdo importado de novo não duplica.
  const hash = createHash("sha256").update(content.replace(/\r\n/g, "\n").trim()).digest("hex");
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("finance_import_statement", {
    p_tenant_id: ctx.tenantId,
    p_kind: kind,
    p_file_name: fileName.slice(0, 200),
    p_file_hash: hash,
    p_lines: parsed.lines,
  });
  if (error) return { ok: false, error: describeFinanceError(error.message) };
  done();
  const r = data as { status: string; result?: Record<string, number> };
  return { ok: true, data: { duplicate: r.status === "duplicate", result: r.result ?? {} } };
}

export async function reprocessImportAction(importId: string): Promise<FinanceResult<{ result: Record<string, number> }>> {
  if (!UUID.test(importId)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("finance_reprocess_import", { p_tenant_id: ctx.tenantId, p_import_id: importId });
  if (error) return { ok: false, error: describeFinanceError(error.message) };
  done();
  return { ok: true, data: { result: (data as { result: Record<string, number> }).result } };
}

export async function resolveDifferenceAction(lineId: string, resolution: string, note: string): Promise<FinanceResult> {
  if (!UUID.test(lineId) || !["fee", "shipping", "adjustment", "reopened"].includes(resolution)) return { ok: false, error: "Envio inválido." };
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("finance_resolve_difference", { p_tenant_id: ctx.tenantId, p_line_id: lineId, p_resolution: resolution, p_note: note.slice(0, 500) });
  if (error) return { ok: false, error: describeFinanceError(error.message) };
  done();
  return { ok: true, data: undefined };
}
