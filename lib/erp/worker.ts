import { ErpRejectedError, ErpTransportError, type ClaimedRecord, type ErpProvider, type ErpSaleDocument, type ErpStockEvent, type ErpStore } from "./types";

export interface ErpSyncSummary {
  processed: number;
  succeeded: number;
  retry: number;
  review: number;
  stopped: "done" | "deadline" | "unavailable";
  /** Saldos oficiais lidos depois de aplicar catálogo (itens novos ou vinculados). */
  balances?: Record<string, number>;
}

const BATCH = 20;

function describe(error: unknown): { code: string; message: string } {
  if (error instanceof ErpTransportError) {
    return {
      code: error.code,
      message: error.code === "lost_response" ? "O ERP não respondeu. A próxima tentativa reenvia com a mesma chave e não duplica." : "ERP indisponível. Nova tentativa agendada.",
    };
  }
  return { code: "unexpected", message: "Falha inesperada ao falar com o ERP. Nova tentativa agendada." };
}

async function processRecord(connectionId: string, record: ClaimedRecord, store: ErpStore, provider: ErpProvider): Promise<"succeeded" | "retry" | "review"> {
  if (record.kind === "catalog_item") {
    const r = await store.applyCatalogItem(record.id, record.attempt);
    return r.status === "succeeded" ? "succeeded" : "review";
  }
  try {
    if (record.kind === "sale") {
      const sent = await provider.postSale(record.document as ErpSaleDocument);
      await store.finish(record.id, record.attempt, "succeeded", sent.externalId, null, null, { duplicate: sent.duplicate });
      return "succeeded";
    }
    const balance = await provider.pushStockEvent(record.document as ErpStockEvent);
    const applied = await store.confirmBalance(connectionId, balance);
    await store.finish(record.id, record.attempt, "succeeded", null, null, null, { balance: balance.balance, version: balance.version, confirm: applied.status });
    return "succeeded";
  } catch (error) {
    if (error instanceof ErpRejectedError) {
      await store.finish(record.id, record.attempt, "review", null, error.code, error.detail, null);
      return "review";
    }
    const d = describe(error);
    await store.finish(record.id, record.attempt, "retry", null, d.code, d.message, null);
    return "retry";
  }
}

/**
 * Processa a fila de uma conexão até esvaziar ou até o prazo. Indisponibilidade
 * do ERP interrompe a rodada (os demais registros ficam para a próxima, sem
 * gastar tentativas). Cada registro termina como sucesso, nova tentativa
 * agendada ou revisão — nunca some.
 */
export async function syncErpConnection(connectionId: string, store: ErpStore, provider: ErpProvider, deadline: number, now: () => number = Date.now): Promise<ErpSyncSummary> {
  const summary: ErpSyncSummary = { processed: 0, succeeded: 0, retry: 0, review: 0, stopped: "done" };
  let catalogApplied = false;
  while (now() < deadline) {
    const batch = await store.claim(connectionId, BATCH);
    if (batch.length === 0) break;
    for (const [index, record] of batch.entries()) {
      const outcome = await processRecord(connectionId, record, store, provider);
      if (record.kind === "catalog_item" && outcome === "succeeded") catalogApplied = true;
      summary.processed += 1;
      summary[outcome] += 1;
      if (outcome === "retry") {
        // Devolve os demais pegos nesta rodada sem contar tentativa.
        for (const rest of batch.slice(index + 1)) {
          await store.finish(rest.id, rest.attempt, "release", null, null, null, null);
        }
        summary.stopped = "unavailable";
        await store.markSynced(connectionId);
        return summary;
      }
      if (now() >= deadline) {
        summary.stopped = "deadline";
        break;
      }
    }
    if (batch.length < BATCH) break;
  }
  if (catalogApplied) {
    // Item recém-vinculado ou criado passa a seguir o saldo oficial do ERP.
    try {
      summary.balances = await readErpBalances(connectionId, store, provider);
    } catch (error) {
      if (!(error instanceof ErpTransportError)) throw error;
    }
  }
  await store.markSynced(connectionId);
  return summary;
}

/** Lê o catálogo do ERP e enfileira um registro por item (mesma versão não repete). */
export async function importErpCatalog(connectionId: string, store: ErpStore, provider: ErpProvider) {
  const items = await provider.listCatalog();
  return store.enqueueCatalog(connectionId, items);
}

/** Lê o saldo oficial dos itens vinculados e aplica (versão velha ou repetida é ignorada). */
export async function readErpBalances(connectionId: string, store: ErpStore, provider: ErpProvider) {
  const ids = await store.linkedStockUnits(connectionId);
  const counts: Record<string, number> = {};
  for (let i = 0; i < ids.length; i += 100) {
    for (const balance of await provider.getBalances(ids.slice(i, i + 100))) {
      const r = await store.confirmBalance(connectionId, balance);
      counts[r.status] = (counts[r.status] ?? 0) + 1;
    }
  }
  return counts;
}
