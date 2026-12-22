import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import type { StartSyncResult, SyncCheckpoint, SyncStore } from "./sync";
import type { LeaseResult, StoredCredentials, TokenStore } from "./tokens";
import { toUpsertPayload, type ChannelTokens, type SalesChannel } from "./types";

/**
 * Acesso de servidor (service_role) às tabelas e funções dos canais de
 * venda. Só é chamado depois que a sessão, a loja e a permissão foram
 * checadas (Server Action / callback) ou pelo cron autenticado. Nenhuma
 * função daqui devolve token para fora do servidor, e nenhuma mensagem de
 * erro inclui o conteúdo retornado pelo banco.
 */

function client(): SupabaseClient {
  return createSupabaseServiceRoleClient();
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T) ?? null;
  return (data as T) ?? null;
}

function toDate(value: unknown): Date | null {
  if (typeof value !== "string" || !value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export class SalesChannelDbError extends Error {
  constructor(operation: string, readonly pgCode: string | null, readonly pgMessage: string | null) {
    super(`sales channels: ${operation} failed`);
    this.name = "SalesChannelDbError";
  }
}

export interface ConnectionRow {
  id: string;
  tenant_id: string;
  channel: SalesChannel;
  status: "connected" | "needs_reconnection" | "disconnected";
  external_account_id: string;
}

export async function connectSalesChannelAccount(params: {
  tenantId: string;
  channel: SalesChannel;
  externalAccountId: string;
  externalAccountName: string | null;
  externalSiteId: string | null;
  tokens: ChannelTokens;
}): Promise<{ ok: true; connectionId: string } | { ok: false; reason: "account_in_use" | "db_error" }> {
  const { data, error } = await client().rpc("sales_channel_connect", {
    p_tenant_id: params.tenantId,
    p_channel: params.channel,
    p_external_account_id: params.externalAccountId,
    p_external_account_name: params.externalAccountName,
    p_external_site_id: params.externalSiteId,
    p_access_token: params.tokens.accessToken,
    p_refresh_token: params.tokens.refreshToken,
    p_expires_at: params.tokens.expiresAt?.toISOString() ?? null,
    p_refresh_expires_at: params.tokens.refreshExpiresAt?.toISOString() ?? null,
  });
  if (error) {
    if (error.message?.includes("account_in_use")) return { ok: false, reason: "account_in_use" };
    return { ok: false, reason: "db_error" };
  }
  return { ok: true, connectionId: String(data) };
}

export async function getConnectionForTenant(tenantId: string, channel: SalesChannel): Promise<ConnectionRow | null> {
  const { data, error } = await client()
    .from("sales_channel_connections")
    .select("id, tenant_id, channel, status, external_account_id")
    .eq("tenant_id", tenantId)
    .eq("channel", channel)
    .maybeSingle();
  if (error) throw new SalesChannelDbError("load connection", error.code ?? null, error.message ?? null);
  return (data as ConnectionRow | null) ?? null;
}

export async function listConnectionsToSync(channel: SalesChannel, limit: number): Promise<ConnectionRow[]> {
  const { data, error } = await client()
    .from("sales_channel_connections")
    .select("id, tenant_id, channel, status, external_account_id")
    .eq("channel", channel)
    .eq("status", "connected")
    .order("last_sync_started_at", { ascending: true, nullsFirst: true })
    .limit(limit);
  if (error) throw new SalesChannelDbError("list connections", error.code ?? null, error.message ?? null);
  return (data as ConnectionRow[]) ?? [];
}

export async function disconnectSalesChannel(params: {
  connectionId: string;
  tenantId: string;
  status: "disconnected" | "needs_reconnection";
  errorCode: string | null;
}): Promise<boolean> {
  const { data, error } = await client().rpc("sales_channel_disconnect", {
    p_connection_id: params.connectionId,
    p_tenant_id: params.tenantId,
    p_status: params.status,
    p_error_code: params.errorCode,
  });
  if (error) throw new SalesChannelDbError("disconnect", error.code ?? null, error.message ?? null);
  return data === true;
}

export function createTokenStore(tenantId: string): TokenStore {
  return {
    async getCredentials(connectionId) {
      const { data, error } = await client().rpc("sales_channel_get_credentials", { p_connection_id: connectionId });
      if (error) throw new SalesChannelDbError("read credentials", error.code ?? null, error.message ?? null);
      const row = firstRow<{ access_token: string | null; refresh_token: string | null; expires_at: string | null; refresh_expires_at: string | null }>(data);
      if (!row?.access_token) return null;
      const credentials: StoredCredentials = {
        accessToken: row.access_token,
        refreshToken: row.refresh_token ?? null,
        expiresAt: toDate(row.expires_at),
        refreshExpiresAt: toDate(row.refresh_expires_at),
      };
      return credentials;
    },
    async acquireRefreshLease(connectionId, marginSeconds, leaseSeconds): Promise<LeaseResult> {
      const { data, error } = await client().rpc("sales_channel_acquire_refresh_lease", {
        p_connection_id: connectionId,
        p_margin_seconds: marginSeconds,
        p_lease_seconds: leaseSeconds,
      });
      if (error) throw new SalesChannelDbError("acquire refresh lease", error.code ?? null, error.message ?? null);
      const row = firstRow<{ claimed: boolean; reason: string; refresh_token: string | null }>(data);
      if (row?.claimed) return { claimed: true, refreshToken: row.refresh_token ?? null };
      const reason = row?.reason === "not_needed" || row?.reason === "already_refreshing" ? row.reason : "not_connected";
      return { claimed: false, reason };
    },
    async releaseRefreshLease(connectionId) {
      await client().rpc("sales_channel_release_refresh_lease", { p_connection_id: connectionId });
    },
    async storeRefreshedTokens(connectionId, tokens) {
      const { data, error } = await client().rpc("sales_channel_store_refreshed_tokens", {
        p_connection_id: connectionId,
        p_access_token: tokens.accessToken,
        p_refresh_token: tokens.refreshToken,
        p_expires_at: tokens.expiresAt?.toISOString() ?? null,
        p_refresh_expires_at: tokens.refreshExpiresAt?.toISOString() ?? null,
      });
      if (error) throw new SalesChannelDbError("store refreshed tokens", error.code ?? null, error.message ?? null);
      return data === true;
    },
    async markNeedsReconnection(connectionId, errorCode) {
      await disconnectSalesChannel({ connectionId, tenantId, status: "needs_reconnection", errorCode });
    },
  };
}

/** `connection` fixa a conta externa: pedidos de uma conta anterior da mesma loja nunca são reconsultados com o token da conta atual. */
export function createSyncStore(connection: Pick<ConnectionRow, "external_account_id">): SyncStore {
  return {
    async startSync(params): Promise<StartSyncResult> {
      const { data, error } = await client().rpc("sales_channel_start_sync", {
        p_connection_id: params.connectionId,
        p_trigger: params.trigger,
        p_initial_from: params.initialFrom.toISOString(),
        p_window_to: params.windowTo.toISOString(),
        p_overlap_seconds: params.overlapSeconds,
        p_stale_seconds: params.staleSeconds,
      });
      if (error) throw new SalesChannelDbError("start sync", error.code ?? null, error.message ?? null);
      const row = firstRow<{ outcome: StartSyncResult["outcome"]; run_id: string | null; window_from: string | null; window_to: string | null; checkpoint: SyncCheckpoint | null }>(data);
      if (!row) return { outcome: "not_connected", runId: null, window: null, checkpoint: {} };
      const from = toDate(row.window_from);
      const to = toDate(row.window_to);
      return {
        outcome: row.outcome,
        runId: row.run_id,
        window: from && to ? { from, to } : null,
        checkpoint: row.checkpoint ?? {},
      };
    },
    async checkpoint(runId, checkpoint, counters) {
      const { data, error } = await client().rpc("sales_channel_checkpoint_sync", {
        p_run_id: runId,
        p_checkpoint: checkpoint,
        p_inserted: counters.inserted,
        p_updated: counters.updated,
        p_unchanged: counters.unchanged,
        p_pages: counters.pages,
      });
      if (error) throw new SalesChannelDbError("checkpoint sync", error.code ?? null, error.message ?? null);
      return data === true;
    },
    async finish(runId, status, errorCode) {
      const { data, error } = await client().rpc("sales_channel_finish_sync", { p_run_id: runId, p_status: status, p_error_code: errorCode });
      if (error) throw new SalesChannelDbError("finish sync", error.code ?? null, error.message ?? null);
      return data === true;
    },
    async upsertOrder(connectionId, order) {
      const { data, error } = await client().rpc("sales_channel_upsert_order", { p_connection_id: connectionId, p_order: toUpsertPayload(order) });
      if (error) throw new SalesChannelDbError("upsert order", error.code ?? null, error.message ?? null);
      return data === "inserted" || data === "updated" ? data : "stale";
    },
    async listOrdersToRefresh(connectionId, params) {
      const quoted = params.finalStatuses.map((s) => `"${s.replace(/"/g, "")}"`).join(",");
      const { data, error } = await client()
        .from("sales_channel_orders")
        .select("external_order_id")
        .eq("connection_id", connectionId)
        .eq("external_account_id", connection.external_account_id)
        .not("external_status", "in", `(${quoted})`)
        .lt("last_synced_at", params.since.toISOString())
        .gte("ordered_at", params.orderedAfter.toISOString())
        .order("last_synced_at", { ascending: true })
        .limit(params.limit);
      if (error) throw new SalesChannelDbError("list orders to refresh", error.code ?? null, error.message ?? null);
      return ((data as { external_order_id: string }[]) ?? []).map((r) => r.external_order_id);
    },
    async touchOrder(connectionId, externalOrderId) {
      await client()
        .from("sales_channel_orders")
        .update({ last_synced_at: new Date().toISOString() })
        .eq("connection_id", connectionId)
        .eq("external_order_id", externalOrderId);
    },
  };
}

/** Conexão ativa de uma conta externa (push recebido de uma loja do canal). */
export async function findActiveConnectionByAccount(channel: SalesChannel, externalAccountId: string): Promise<ConnectionRow | null> {
  const { data, error } = await client()
    .from("sales_channel_connections")
    .select("id, tenant_id, channel, status, external_account_id")
    .eq("channel", channel)
    .eq("external_account_id", externalAccountId)
    .eq("status", "connected")
    .maybeSingle();
  if (error) throw new SalesChannelDbError("find connection", error.code ?? null, error.message ?? null);
  return (data as ConnectionRow | null) ?? null;
}

/** Id da notificação a processar, ou null quando ela já foi concluída antes. */
export async function recordChannelPush(params: {
  channel: SalesChannel;
  dedupeKey: string;
  pushCode: number;
  externalAccountId: string | null;
  externalOrderId: string | null;
}): Promise<number | null> {
  const { data, error } = await client().rpc("sales_channel_record_push", {
    p_channel: params.channel,
    p_dedupe_key: params.dedupeKey.slice(0, 200),
    p_push_code: params.pushCode,
    p_external_account_id: params.externalAccountId,
    p_external_order_id: params.externalOrderId,
  });
  if (error) throw new SalesChannelDbError("record push", error.code ?? null, error.message ?? null);
  return data === null || data === undefined ? null : Number(data);
}

export async function finishChannelPush(id: number, outcome: string): Promise<void> {
  const { error } = await client().rpc("sales_channel_finish_push", { p_id: id, p_outcome: outcome });
  if (error) throw new SalesChannelDbError("finish push", error.code ?? null, error.message ?? null);
}

export interface ListingPayload {
  external_item_id: string;
  external_variation_id: string;
  title: string;
  item_sku: string | null;
  variation_sku: string | null;
  variation_label: string | null;
  item_status: string | null;
  variation_status: string | null;
  channel_stock: number | null;
  gtin: string | null;
  external_updated_at: string | null;
}

export async function upsertChannelListings(connectionId: string, listings: ListingPayload[]): Promise<number> {
  if (listings.length === 0) return 0;
  const { data, error } = await client().rpc("sales_channel_upsert_listings", { p_connection_id: connectionId, p_listings: listings });
  if (error) throw new SalesChannelDbError("upsert listings", error.code ?? null, error.message ?? null);
  return Number(data ?? 0);
}

export async function getCatalogOffset(connectionId: string): Promise<number> {
  const { data, error } = await client().from("sales_channel_connections").select("catalog_offset").eq("id", connectionId).maybeSingle();
  if (error) throw new SalesChannelDbError("load catalog state", error.code ?? null, error.message ?? null);
  const offset = (data as { catalog_offset?: number } | null)?.catalog_offset;
  return typeof offset === "number" && offset >= 0 ? offset : 0;
}

export async function setCatalogState(connectionId: string, state: { offset: number; completed: boolean; errorCode: string | null }): Promise<void> {
  const { error } = await client().rpc("sales_channel_set_catalog_state", {
    p_connection_id: connectionId,
    p_offset: state.offset,
    p_completed: state.completed,
    p_error_code: state.errorCode,
  });
  if (error) throw new SalesChannelDbError("set catalog state", error.code ?? null, error.message ?? null);
}

/** TikTok Shop: grava o shop_cipher da loja conectada (identificador, não segredo). */
export async function setShopCipher(connectionId: string, cipher: string): Promise<void> {
  const { error } = await client().rpc("sales_channel_set_shop_cipher", { p_connection_id: connectionId, p_cipher: cipher });
  if (error) throw new SalesChannelDbError("set shop cipher", error.code ?? null, error.message ?? null);
}

export async function getShopCipher(connectionId: string): Promise<string | null> {
  const { data, error } = await client().from("sales_channel_connections").select("shop_cipher").eq("id", connectionId).maybeSingle();
  if (error) throw new SalesChannelDbError("load shop cipher", error.code ?? null, error.message ?? null);
  const cipher = (data as { shop_cipher?: unknown } | null)?.shop_cipher;
  return typeof cipher === "string" && cipher !== "" ? cipher : null;
}

/** Cursor (page_token) da leitura do catálogo em andamento; null = do início. */
export async function getCatalogCursor(connectionId: string): Promise<string | null> {
  const { data, error } = await client().from("sales_channel_connections").select("catalog_cursor").eq("id", connectionId).maybeSingle();
  if (error) throw new SalesChannelDbError("load catalog cursor", error.code ?? null, error.message ?? null);
  const cursor = (data as { catalog_cursor?: unknown } | null)?.catalog_cursor;
  return typeof cursor === "string" && cursor !== "" ? cursor : null;
}

export async function setCatalogCursor(connectionId: string, cursor: string | null): Promise<void> {
  const { error } = await client().rpc("sales_channel_set_catalog_cursor", { p_connection_id: connectionId, p_cursor: cursor });
  if (error) throw new SalesChannelDbError("set catalog cursor", error.code ?? null, error.message ?? null);
}

export async function getConnectionById(connectionId: string): Promise<ConnectionRow | null> {
  const { data, error } = await client()
    .from("sales_channel_connections")
    .select("id, tenant_id, channel, status, external_account_id")
    .eq("id", connectionId)
    .maybeSingle();
  if (error) throw new SalesChannelDbError("load connection", error.code ?? null, error.message ?? null);
  return (data as ConnectionRow | null) ?? null;
}

// ------------------------------------------- distribuição de estoque (fila)

export interface StockPublicationJob {
  id: string;
  claim_token: string;
  connection_id: string;
  channel: SalesChannel;
  external_item_id: string;
  external_variation_id: string;
  desired_quantity: number;
  attempts: number;
}

export type StockPublicationOutcome = "confirmed" | "retry" | "blocked";

export async function claimStockPublications(limit: number): Promise<StockPublicationJob[]> {
  const { data, error } = await client().rpc("sales_channel_claim_stock_publications", { p_limit: limit });
  if (error) throw new SalesChannelDbError("claim stock publications", error.code ?? null, error.message ?? null);
  return (data as StockPublicationJob[] | null) ?? [];
}

export async function finishStockPublication(
  id: string,
  claimToken: string,
  sentQuantity: number,
  outcome: StockPublicationOutcome,
  errorCode: string | null,
): Promise<void> {
  const { error } = await client().rpc("sales_channel_finish_stock_publication", {
    p_id: id,
    p_claim_token: claimToken,
    p_sent_quantity: sentQuantity,
    p_outcome: outcome,
    p_error_code: errorCode,
  });
  if (error) throw new SalesChannelDbError("finish stock publication", error.code ?? null, error.message ?? null);
}
