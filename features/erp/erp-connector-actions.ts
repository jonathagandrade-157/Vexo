"use server";

import { randomBytes } from "node:crypto";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { erpStore, getErpConnectionForTenant, providerFor } from "@/lib/erp/repository";
import { importErpCatalog, readErpBalances, syncErpConnection } from "@/lib/erp/worker";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { describeConnectorError, summarizeSync } from "./erp-connector-schema";

/**
 * Conector de ERP no painel. Configuração e reprocessamento usam o cliente de
 * SESSÃO (o banco confere `erp.manage`); a sincronização sob demanda roda o
 * mesmo worker do cron, só para a conexão desta loja, depois de conferir a
 * permissão.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;
type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH = "/painel/configuracoes/erp/conector";

async function context(): Promise<{ supabase: Supabase; tenantId: string } | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "erp.manage" });
  if (!allowed) return { error: "Você não tem permissão para esta ação." };
  const billing = await checkBillingWriteAccess(supabase, membership.tenant.id);
  if (!billing.allowed) return { error: billing.message! };
  return { supabase, tenantId: membership.tenant.id };
}

const newSecret = () => randomBytes(32).toString("base64url");

/** Conecta o ERP simulado. O segredo do callback aparece uma única vez. */
export async function connectErpAction(candidate: string, credentialRef: string): Promise<Result<{ connectionId: string; secret: string }>> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (candidate.length > 60 || credentialRef.length > 120) return { ok: false, error: "Dados inválidos." };
  if (credentialRef.trim() && !/^[a-z0-9][a-z0-9:/_.-]{2,119}$/.test(credentialRef.trim())) {
    return { ok: false, error: "Informe só a referência do cofre (ex.: vault:erp/loja), nunca a credencial." };
  }
  const secret = newSecret();
  const { data, error } = await ctx.supabase.rpc("erp_connect", { p_tenant_id: ctx.tenantId, p_provider_candidate: candidate, p_credential_ref: credentialRef, p_secret: secret });
  if (error) return { ok: false, error: describeConnectorError(error.message) };
  // Sem revalidatePath: a página recarregada trocaria o formulário pela
  // conexão e o segredo (exibido uma única vez) sumiria antes de ser copiado.
  return { ok: true, data: { connectionId: String(data), secret } };
}

export async function rotateErpSecretAction(): Promise<Result<{ secret: string }>> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const secret = newSecret();
  const { error } = await ctx.supabase.rpc("erp_rotate_secret", { p_tenant_id: ctx.tenantId, p_secret: secret });
  if (error) return { ok: false, error: describeConnectorError(error.message) };
  return { ok: true, data: { secret } };
}

export async function updateErpConnectionAction(input: { status: string; simulateUnavailable: boolean; simulateLostResponse: boolean; candidate: string; credentialRef: string }): Promise<Result> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (input.credentialRef.trim() && !/^[a-z0-9][a-z0-9:/_.-]{2,119}$/.test(input.credentialRef.trim())) {
    return { ok: false, error: "Informe só a referência do cofre (ex.: vault:erp/loja), nunca a credencial." };
  }
  const { error } = await ctx.supabase.rpc("erp_update_connection", {
    p_tenant_id: ctx.tenantId,
    p_status: input.status === "paused" ? "paused" : "active",
    p_simulate_unavailable: Boolean(input.simulateUnavailable),
    p_simulate_lost_response: Boolean(input.simulateLostResponse),
    p_provider_candidate: input.candidate.slice(0, 60),
    p_credential_ref: input.credentialRef,
  });
  if (error) return { ok: false, error: describeConnectorError(error.message) };
  revalidatePath(PATH);
  return { ok: true, data: undefined };
}

async function withConnection<T>(fn: (connection: { id: string; provider: string }) => Promise<T>): Promise<Result<T>> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const connection = await getErpConnectionForTenant(ctx.tenantId);
  if (!connection) return { ok: false, error: "Conecte um ERP primeiro." };
  if (connection.status !== "active") return { ok: false, error: "A conexão está pausada." };
  try {
    const data = await fn(connection);
    revalidatePath(PATH);
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: describeConnectorError(error instanceof Error ? error.message : undefined) };
  }
}

export async function syncErpNowAction(): Promise<Result<string>> {
  return withConnection(async (c) => summarizeSync(await syncErpConnection(c.id, erpStore, providerFor(c), Date.now() + 20_000)));
}

export async function importErpCatalogAction(): Promise<Result<string>> {
  return withConnection(async (c) => {
    const queued = await importErpCatalog(c.id, erpStore, providerFor(c));
    const s = await syncErpConnection(c.id, erpStore, providerFor(c), Date.now() + 20_000);
    return `${queued.queued} item(ns) novo(s) ou alterado(s), ${queued.unchanged} sem mudança. ${summarizeSync(s)}`;
  });
}

export async function readErpBalancesAction(): Promise<Result<string>> {
  return withConnection(async (c) => {
    const counts = await readErpBalances(c.id, erpStore, providerFor(c));
    const applied = counts.applied ?? 0;
    const same = counts.stale ?? 0;
    return counts.not_authority ? "O estoque é controlado pela Only Seller: o saldo do ERP não é aplicado." : `${applied} saldo(s) atualizado(s), ${same} já em dia.`;
  });
}

export async function reprocessErpRecordAction(recordId: string): Promise<Result<string>> {
  const ctx = await context();
  if ("error" in ctx) return { ok: false, error: ctx.error };
  if (!UUID.test(recordId)) return { ok: false, error: "Registro inválido." };
  const { error } = await ctx.supabase.rpc("erp_reprocess_record", { p_tenant_id: ctx.tenantId, p_record_id: recordId });
  if (error) return { ok: false, error: describeConnectorError(error.message) };
  return syncErpNowAction();
}
