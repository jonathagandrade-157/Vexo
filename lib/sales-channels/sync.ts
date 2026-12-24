import { ChannelApiError, errorCodeOf, type NormalizedChannelOrder } from "./types";
import { ConnectionUnavailableError } from "./tokens";

/**
 * Motor de sincronização de pedidos, independente de marketplace.
 *
 * Garantias:
 * - Idempotência: cada pedido passa por `sales_channel_upsert_order`, cuja
 *   chave única é (canal, conta externa, id do pedido). Reimportar o mesmo
 *   pedido atualiza a linha existente; nunca cria outra.
 * - Retomada: o progresso (fatia de datas + offset/cursor da página) é
 *   gravado após cada página. Uma execução que falha ou estoura o tempo
 *   termina como `failed`/`interrupted`, e a próxima retoma do checkpoint.
 * - Sucesso só no fim: o cursor da conexão e `last_successful_sync_at` só
 *   avançam em `sales_channel_finish_sync(..., 'succeeded')`, depois de
 *   todas as páginas e da reconsulta de pedidos em aberto.
 * - Uma execução por conexão: índice único parcial no banco.
 */

export interface SyncWindow {
  from: Date;
  to: Date;
}

export interface SyncCheckpoint {
  phase?: "search" | "refresh";
  /** Início (ISO) da fatia de datas em processamento na fase de busca. */
  sliceFrom?: string;
  /** Posição dentro da fatia: offset (Mercado Livre) ou cursor (Shopee). */
  page?: string | null;
  /** Início (ISO) da fase de reconsulta; pedidos vistos depois disso não são reconsultados. */
  refreshSince?: string;
  refreshed?: number;
}

export interface StartSyncResult {
  outcome: "started" | "resumed" | "already_running" | "not_connected";
  runId: string | null;
  window: SyncWindow | null;
  checkpoint: SyncCheckpoint;
}

export interface SyncStore {
  startSync(params: {
    connectionId: string;
    trigger: "manual" | "scheduled";
    initialFrom: Date;
    windowTo: Date;
    overlapSeconds: number;
    staleSeconds: number;
  }): Promise<StartSyncResult>;
  checkpoint(runId: string, checkpoint: SyncCheckpoint, counters: SyncCounters): Promise<boolean>;
  finish(runId: string, status: "succeeded" | "failed" | "interrupted", errorCode: string | null): Promise<boolean>;
  upsertOrder(connectionId: string, order: NormalizedChannelOrder): Promise<"inserted" | "updated" | "stale">;
  /** Pedidos conhecidos ainda não finais, não sincronizados desde `since`, mais antigos primeiro. */
  listOrdersToRefresh(connectionId: string, params: { since: Date; orderedAfter: Date; finalStatuses: readonly string[]; limit: number }): Promise<string[]>;
  touchOrder(connectionId: string, externalOrderId: string): Promise<void>;
}

export interface ChannelSyncAdapter {
  /** Tamanho máximo de cada fatia de datas da busca. */
  maxSliceMs: number;
  finalStatuses: readonly string[];
  fetchUpdatedPage(window: SyncWindow, page: string | null): Promise<{ orders: NormalizedChannelOrder[]; nextPage: string | null }>;
  fetchOrder(externalOrderId: string): Promise<NormalizedChannelOrder | null>;
}

export interface SyncCounters {
  inserted: number;
  updated: number;
  unchanged: number;
  pages: number;
}

export interface SyncOutcome {
  status: "succeeded" | "failed" | "interrupted" | "already_running" | "not_connected";
  runId: string | null;
  resumed: boolean;
  counters: SyncCounters;
  errorCode: string | null;
  /** O erro exige que o lojista reconecte a conta. */
  needsReconnection: boolean;
}

export const SYNC_DEFAULTS = {
  initialLookbackMs: 30 * 24 * 60 * 60 * 1000,
  overlapSeconds: 60 * 60,
  /** O fim da janela fica um pouco no passado para não perder pedidos ainda sendo indexados. */
  settleMs: 2 * 60 * 1000,
  staleSeconds: 10 * 60,
  refreshLookbackMs: 60 * 24 * 60 * 60 * 1000,
  refreshBatch: 50,
  refreshMaxPerRun: 200,
} as const;

function emptyCounters(): SyncCounters {
  return { inserted: 0, updated: 0, unchanged: 0, pages: 0 };
}

class BudgetExceeded extends Error {
  constructor() {
    super("time_budget_exceeded");
  }
}

export async function runChannelSync(params: {
  connectionId: string;
  trigger: "manual" | "scheduled";
  store: SyncStore;
  adapter: ChannelSyncAdapter;
  /** Epoch ms após o qual nenhuma página nova é iniciada. */
  deadline: number;
  now?: () => number;
}): Promise<SyncOutcome> {
  const { store, adapter, connectionId } = params;
  const now = params.now ?? Date.now;
  const counters = emptyCounters();

  const start = await store.startSync({
    connectionId,
    trigger: params.trigger,
    initialFrom: new Date(now() - SYNC_DEFAULTS.initialLookbackMs),
    windowTo: new Date(now() - SYNC_DEFAULTS.settleMs),
    overlapSeconds: SYNC_DEFAULTS.overlapSeconds,
    staleSeconds: SYNC_DEFAULTS.staleSeconds,
  });

  if (start.outcome === "already_running" || start.outcome === "not_connected" || !start.runId || !start.window) {
    return {
      status: start.outcome === "already_running" ? "already_running" : "not_connected",
      runId: null,
      resumed: false,
      counters,
      errorCode: start.outcome === "already_running" ? "already_running" : "not_connected",
      needsReconnection: false,
    };
  }

  const runId = start.runId;
  const window = start.window;
  let checkpoint: SyncCheckpoint = { ...start.checkpoint };
  let pending = emptyCounters();

  const save = async () => {
    const ok = await store.checkpoint(runId, checkpoint, pending);
    if (!ok) throw new Error("run_lost");
    pending = emptyCounters();
  };

  const apply = async (order: NormalizedChannelOrder) => {
    const result = await store.upsertOrder(connectionId, order);
    if (result === "inserted") {
      counters.inserted++;
      pending.inserted++;
    } else if (result === "updated") {
      counters.updated++;
      pending.updated++;
    } else {
      counters.unchanged++;
      pending.unchanged++;
    }
  };

  const ensureBudget = async () => {
    if (now() >= params.deadline) {
      await save();
      throw new BudgetExceeded();
    }
  };

  try {
    // Fase 1: pedidos alterados na janela, em fatias de datas.
    if (checkpoint.phase !== "refresh") {
      let sliceFrom = checkpoint.sliceFrom ? new Date(checkpoint.sliceFrom) : window.from;
      let page: string | null = checkpoint.page ?? null;
      while (sliceFrom < window.to) {
        const sliceTo = new Date(Math.min(sliceFrom.getTime() + adapter.maxSliceMs, window.to.getTime()));
        for (;;) {
          await ensureBudget();
          const result = await adapter.fetchUpdatedPage({ from: sliceFrom, to: sliceTo }, page);
          for (const order of result.orders) await apply(order);
          counters.pages++;
          pending.pages++;
          page = result.nextPage;
          checkpoint = { phase: "search", sliceFrom: page ? sliceFrom.toISOString() : sliceTo.toISOString(), page };
          await save();
          if (!page) break;
        }
        sliceFrom = sliceTo;
        page = null;
      }
      checkpoint = { phase: "refresh", refreshSince: new Date(now()).toISOString(), refreshed: 0 };
      await save();
    }

    // Fase 2: reconsulta de pedidos ainda em aberto. Necessária porque a
    // busca do vendedor no Mercado Livre não devolve pedidos cancelados;
    // sem ela, um cancelamento nunca chegaria ao painel.
    const refreshSince = checkpoint.refreshSince ? new Date(checkpoint.refreshSince) : new Date(now());
    let refreshed = checkpoint.refreshed ?? 0;
    const seen = new Set<string>();
    while (refreshed < SYNC_DEFAULTS.refreshMaxPerRun) {
      await ensureBudget();
      const ids = (
        await store.listOrdersToRefresh(connectionId, {
          since: refreshSince,
          orderedAfter: new Date(now() - SYNC_DEFAULTS.refreshLookbackMs),
          finalStatuses: adapter.finalStatuses,
          limit: Math.min(SYNC_DEFAULTS.refreshBatch, SYNC_DEFAULTS.refreshMaxPerRun - refreshed),
        })
      ).filter((id) => !seen.has(id));
      if (ids.length === 0) break;
      for (const id of ids) {
        seen.add(id);
        const order = await adapter.fetchOrder(id);
        if (order) await apply(order);
        else await store.touchOrder(connectionId, id);
        refreshed++;
      }
      checkpoint = { ...checkpoint, refreshed };
      await save();
    }

    await store.finish(runId, "succeeded", null);
    return { status: "succeeded", runId, resumed: start.outcome === "resumed", counters, errorCode: null, needsReconnection: false };
  } catch (err) {
    const interrupted = err instanceof BudgetExceeded;
    const needsReconnection =
      (err instanceof ConnectionUnavailableError && err.code === "needs_reconnection") ||
      (err instanceof ChannelApiError && err.code === "INVALID_GRANT");
    const errorCode = interrupted ? "time_budget_exceeded" : err instanceof ConnectionUnavailableError ? err.code : errorCodeOf(err);
    // Grava o que já foi processado na página atual; o checkpoint aponta
    // para a página que falhou, que será refeita (o upsert é idempotente).
    if (!interrupted) {
      try {
        await store.checkpoint(runId, checkpoint, pending);
      } catch {
        // Sem checkpoint, a próxima execução refaz a partir do último salvo.
      }
    }
    await store.finish(runId, interrupted ? "interrupted" : "failed", errorCode);
    return { status: interrupted ? "interrupted" : "failed", runId, resumed: start.outcome === "resumed", counters, errorCode, needsReconnection };
  }
}
