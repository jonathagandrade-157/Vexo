"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  describeSalesTeamError,
  isUuid,
  normalizeCustomerPhone,
  normalizeDocument,
  normalizeEmail,
  parseCommissionPercent,
  pickupCodeValid,
} from "./sales-team-schema";

/**
 * JON-194. Cliente de SESSÃO: o banco confere permissão, filial e loja com
 * auth.uid() em cada função; a checagem aqui só dá a mensagem certa cedo.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

async function context(options: { anyOf: string[]; write: boolean }): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const tenantId = membership.tenant.id;
  const checks = await Promise.all(options.anyOf.map((key) => supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: key })));
  if (!checks.some((c) => c.data === true)) return { error: "Você não tem permissão para esta ação." };
  if (options.write) {
    const billing = await checkBillingWriteAccess(supabase, tenantId);
    if (!billing.allowed) return { error: billing.message! };
  }
  return { supabase, tenantId };
}

const fail = (message: string | undefined): { ok: false; error: string } => ({ ok: false, error: describeSalesTeamError(message) });

// ---------------------------------------------------------------------
// Clientes
// ---------------------------------------------------------------------

export async function saveCustomerAction(input: {
  customerId?: string | null;
  name: string;
  email: string;
  phone: string;
  document: string;
  notes?: string;
}): Promise<Result<{ customerId: string }>> {
  const editing = Boolean(input.customerId);
  if (editing && !isUuid(input.customerId)) return { ok: false, error: "Cliente inválido." };
  const name = input.name.trim();
  if (!name || name.length > 200) return { ok: false, error: "Informe o nome do cliente." };
  const email = normalizeEmail(input.email);
  if (email === undefined) return { ok: false, error: "E-mail inválido." };
  const phone = normalizeCustomerPhone(input.phone);
  if (phone === undefined) return { ok: false, error: "Telefone inválido. Use DDD + número, ex.: (11) 98888-7777." };
  const document = normalizeDocument(input.document);
  if (document === undefined) return { ok: false, error: "CPF ou CNPJ inválido." };
  if ((input.notes ?? "").length > 1000) return { ok: false, error: "Observação muito longa (até 1000 caracteres)." };

  const ctx = await context({ anyOf: editing ? ["customers.update"] : ["customers.update", "pos.operate", "quotes.operate"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("customer_save", {
    p_tenant_id: ctx.tenantId,
    p_customer_id: editing ? input.customerId : null,
    p_name: name,
    p_email: email,
    p_phone: phone,
    p_document: document,
    p_notes: input.notes?.trim() || null,
  });
  if (error || typeof data !== "string") return fail(error?.message);
  revalidatePath("/painel/clientes");
  return { ok: true, data: { customerId: data } };
}

/** Busca rápida para o balcão e o orçamento (nome, e-mail, telefone ou documento). */
export async function searchCustomersAction(input: { query: string }): Promise<Result<Array<{ id: string; name: string; detail: string }>>> {
  const term = (input.query ?? "").trim().replace(/[%,()]/g, " ").slice(0, 80);
  if (term.length < 2) return { ok: true, data: [] };
  const ctx = await context({ anyOf: ["customers.view", "pos.operate", "quotes.operate"], write: false });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const digits = term.replace(/\D/g, "");
  const filters = [`name.ilike.%${term}%`, `email.ilike.%${term.toLowerCase()}%`];
  if (digits.length >= 4) filters.push(`phone.ilike.%${digits}%`, `document.ilike.%${digits}%`);
  const { data } = await ctx.supabase.from("customers").select("id, name, email, phone").eq("tenant_id", ctx.tenantId).eq("status", "active").or(filters.join(",")).limit(8);
  return {
    ok: true,
    data: (data ?? []).map((c) => ({ id: c.id as string, name: c.name as string, detail: [c.phone, c.email].filter(Boolean).join(" · ") })),
  };
}

// ---------------------------------------------------------------------
// Orçamentos
// ---------------------------------------------------------------------

type QuoteItemInput = { productId: string; variantId: string | null; quantity: number };

export async function saveQuoteAction(input: {
  key: string;
  branchId: string;
  customerId: string | null;
  salespersonId: string | null;
  items: QuoteItemInput[];
  validDays: number;
  note: string;
}): Promise<Result<{ quoteId: string; code: string }>> {
  if (!isUuid(input.key) || !isUuid(input.branchId)) return { ok: false, error: "Escolha a filial do orçamento." };
  if (input.customerId && !isUuid(input.customerId)) return { ok: false, error: "Cliente inválido." };
  if (input.salespersonId && !isUuid(input.salespersonId)) return { ok: false, error: "Vendedor inválido." };
  if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length > 100) return { ok: false, error: "Adicione ao menos um item." };
  for (const item of input.items) {
    if (!isUuid(item.productId) || (item.variantId !== null && !isUuid(item.variantId)) || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 999) {
      return { ok: false, error: "Revise as quantidades dos itens." };
    }
  }
  if (!Number.isInteger(input.validDays) || input.validDays < 1 || input.validDays > 90) return { ok: false, error: "Validade de 1 a 90 dias." };
  if ((input.note ?? "").length > 500) return { ok: false, error: "Observação muito longa (até 500 caracteres)." };

  const ctx = await context({ anyOf: ["quotes.operate"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("quote_save", {
    p_tenant_id: ctx.tenantId,
    p_key: input.key,
    p_branch_id: input.branchId,
    p_customer_id: input.customerId,
    p_salesperson_id: input.salespersonId,
    p_items: input.items.map((i) => ({ product_id: i.productId, variant_id: i.variantId, quantity: i.quantity })),
    p_valid_days: input.validDays,
    p_note: input.note.trim() || null,
  });
  if (error || !data) return fail(error?.message);
  const raw = data as { quote_id: string; code: string };
  revalidatePath("/painel/pdv/orcamentos");
  return { ok: true, data: { quoteId: raw.quote_id, code: raw.code } };
}

export async function convertQuoteAction(input: {
  quoteId: string;
  cashSessionId: string;
  paymentMethod: "cash" | "pix" | "card";
  receivedCents: number | null;
  pickupBranchId: string | null;
}): Promise<Result<{ saleId: string; saleNumber: string; pickupCode: string | null; duplicate: boolean }>> {
  if (!isUuid(input.quoteId) || !isUuid(input.cashSessionId)) return { ok: false, error: "Escolha um caixa aberto." };
  if (!["cash", "pix", "card"].includes(input.paymentMethod)) return { ok: false, error: "Forma de pagamento inválida." };
  if (input.paymentMethod === "cash" && (input.receivedCents === null || !Number.isInteger(input.receivedCents) || input.receivedCents < 0)) {
    return { ok: false, error: "Informe o valor recebido." };
  }
  if (input.pickupBranchId && !isUuid(input.pickupBranchId)) return { ok: false, error: "Filial de retirada inválida." };

  const ctx = await context({ anyOf: ["quotes.operate"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("quote_convert", {
    p_tenant_id: ctx.tenantId,
    p_quote_id: input.quoteId,
    p_cash_session_id: input.cashSessionId,
    p_payment_method: input.paymentMethod,
    p_received_amount: input.paymentMethod === "cash" ? (input.receivedCents ?? 0) / 100 : null,
    p_pickup_branch_id: input.pickupBranchId,
  });
  if (error || !data) return fail(error?.message);
  const raw = data as { saleId: string; saleNumber: string; pickupCode?: string | null; status?: string };
  revalidatePath("/painel/pdv/orcamentos");
  revalidatePath(`/painel/pdv/orcamentos/${input.quoteId}`);
  revalidatePath("/painel/pdv");
  return { ok: true, data: { saleId: raw.saleId, saleNumber: raw.saleNumber, pickupCode: raw.pickupCode ?? null, duplicate: raw.status === "duplicate" } };
}

export async function cancelQuoteAction(input: { quoteId: string }): Promise<Result> {
  if (!isUuid(input.quoteId)) return { ok: false, error: "Orçamento inválido." };
  const ctx = await context({ anyOf: ["quotes.operate"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("quote_cancel", { p_tenant_id: ctx.tenantId, p_quote_id: input.quoteId });
  if (error) return fail(error.message);
  revalidatePath("/painel/pdv/orcamentos");
  revalidatePath(`/painel/pdv/orcamentos/${input.quoteId}`);
  return { ok: true, data: undefined };
}

// ---------------------------------------------------------------------
// Retirada em outra filial
// ---------------------------------------------------------------------

export async function transferPickupAction(input: { pickupId: string; key: string }): Promise<Result> {
  if (!isUuid(input.pickupId) || !isUuid(input.key)) return { ok: false, error: "Retirada inválida." };
  const ctx = await context({ anyOf: ["pos.operate"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("branch_pickup_transfer", { p_tenant_id: ctx.tenantId, p_pickup_id: input.pickupId, p_key: `pickup-transfer:${input.key}` });
  if (error) return fail(error.message);
  revalidatePath("/painel/pdv/retiradas");
  return { ok: true, data: undefined };
}

export async function confirmPickupAction(input: { pickupId: string; code: string; pickedBy: string }): Promise<Result> {
  if (!isUuid(input.pickupId)) return { ok: false, error: "Retirada inválida." };
  if (!pickupCodeValid(input.code)) return { ok: false, error: "O código de retirada tem 6 dígitos." };
  const pickedBy = input.pickedBy.trim();
  if (!pickedBy || pickedBy.length > 120) return { ok: false, error: "Informe quem retirou." };
  const ctx = await context({ anyOf: ["pos.operate"], write: false });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("branch_pickup_confirm", { p_tenant_id: ctx.tenantId, p_pickup_id: input.pickupId, p_code: input.code.trim(), p_picked_by: pickedBy });
  if (error) return fail(error.message);
  revalidatePath("/painel/pdv/retiradas");
  return { ok: true, data: undefined };
}

// ---------------------------------------------------------------------
// Comissões
// ---------------------------------------------------------------------

export async function saveCommissionRuleAction(input: { userId: string | null; percent: string }): Promise<Result> {
  if (input.userId && !isUuid(input.userId)) return { ok: false, error: "Membro inválido." };
  const bps = parseCommissionPercent(input.percent);
  if (bps === null) return { ok: false, error: "Informe a comissão em % (0 a 50, ex.: 5 ou 7,5)." };
  const ctx = await context({ anyOf: ["commissions.manage"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("commission_save_rule", { p_tenant_id: ctx.tenantId, p_user_id: input.userId, p_rate_bps: bps });
  if (error) return fail(error.message);
  revalidatePath("/painel/pdv/comissoes");
  return { ok: true, data: undefined };
}

// ---------------------------------------------------------------------
// Filiais e caixas
// ---------------------------------------------------------------------

const BRANCHES_PATH = "/painel/configuracoes/filiais";

export async function saveBranchAction(input: { branchId: string | null; name: string; isActive: boolean }): Promise<Result<{ branchId: string }>> {
  if (input.branchId && !isUuid(input.branchId)) return { ok: false, error: "Filial inválida." };
  const name = input.name.trim();
  if (!name || name.length > 80) return { ok: false, error: "Informe o nome da filial (até 80 caracteres)." };
  const ctx = await context({ anyOf: ["branches.manage"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { data, error } = await ctx.supabase.rpc("branch_save", { p_tenant_id: ctx.tenantId, p_branch_id: input.branchId, p_name: name, p_is_active: Boolean(input.isActive) });
  if (error || typeof data !== "string") return fail(error?.message);
  revalidatePath(BRANCHES_PATH);
  return { ok: true, data: { branchId: data } };
}

export async function saveRegisterAction(input: { registerId: string | null; branchId: string; name: string; isActive: boolean }): Promise<Result> {
  if ((input.registerId && !isUuid(input.registerId)) || !isUuid(input.branchId)) return { ok: false, error: "Caixa inválido." };
  const name = input.name.trim();
  if (!name || name.length > 60) return { ok: false, error: "Informe o nome do caixa (até 60 caracteres)." };
  const ctx = await context({ anyOf: ["branches.manage"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("pos_register_save", {
    p_tenant_id: ctx.tenantId,
    p_register_id: input.registerId,
    p_branch_id: input.branchId,
    p_name: name,
    p_is_active: Boolean(input.isActive),
  });
  if (error) return fail(error.message);
  revalidatePath(BRANCHES_PATH);
  revalidatePath("/painel/pdv");
  return { ok: true, data: undefined };
}

export async function setMemberBranchesAction(input: { userId: string; branchIds: string[] }): Promise<Result> {
  if (!isUuid(input.userId) || !Array.isArray(input.branchIds) || !input.branchIds.every(isUuid) || input.branchIds.length > 50) return { ok: false, error: "Seleção inválida." };
  const ctx = await context({ anyOf: ["branches.manage"], write: true });
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("branch_set_member_access", { p_tenant_id: ctx.tenantId, p_user_id: input.userId, p_branch_ids: input.branchIds });
  if (error) return fail(error.message);
  revalidatePath(BRANCHES_PATH);
  return { ok: true, data: undefined };
}
