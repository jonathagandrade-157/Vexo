import { describe, expect, it } from "vitest";

import { runChannelSync, type ChannelSyncAdapter, type StartSyncResult, type SyncCheckpoint, type SyncStore, type SyncWindow } from "@/lib/sales-channels/sync";
import { ChannelApiError, type NormalizedChannelOrder } from "@/lib/sales-channels/types";

/**
 * Motor de sincronização com loja e marketplace falsos. O FakeStore imita
 * as garantias do banco (chave única por pedido, uma execução em
 * andamento, retomada da última execução não concluída, cursor só avança
 * em `succeeded`, guarda contra versão mais antiga) para que os cenários
 * de falha e concorrência sejam exercitados sem Postgres. As mesmas
 * garantias são verificadas no Postgres real em
 * tests/integration/sales-channels.test.ts.
 */

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-22T12:00:00.000Z");

function order(id: string, status: string, updatedAt: number, extra: Partial<NormalizedChannelOrder> = {}): NormalizedChannelOrder {
  return {
    externalOrderId: id,
    externalPackId: null,
    externalStatus: status,
    externalStatusDetail: null,
    vexoStatus: status === "cancelled" ? "CANCELLED" : status === "paid" ? "PAID" : "PENDING",
    currency: "BRL",
    totalAmount: 100,
    paidAmount: 100,
    orderedAt: new Date(updatedAt - DAY).toISOString(),
    externalUpdatedAt: new Date(updatedAt).toISOString(),
    items: [{ externalItemId: "MLB1", externalVariationId: null, sellerSku: "CAM-PRETA-M", title: "Camiseta", variationLabel: "Cor: Preta · Tamanho: M", quantity: 1, unitPrice: 100, currency: "BRL" }],
    ...extra,
  };
}

interface Run {
  id: string;
  status: "running" | "succeeded" | "failed" | "interrupted";
  window: SyncWindow;
  checkpoint: SyncCheckpoint;
  errorCode: string | null;
}

class FakeStore implements SyncStore {
  orders = new Map<string, { order: NormalizedChannelOrder; lastSyncedAt: number }>();
  runs: Run[] = [];
  cursor: Date | null = null;
  lastSuccessAt: number | null = null;
  upsertCalls = 0;
  clock: () => number;
  constructor(clock: () => number = () => NOW) {
    this.clock = clock;
  }

  async startSync(params: Parameters<SyncStore["startSync"]>[0]): Promise<StartSyncResult> {
    if (this.runs.some((r) => r.status === "running")) return { outcome: "already_running", runId: null, window: null, checkpoint: {} };
    const lastOk = [...this.runs].reverse().find((r) => r.status === "succeeded");
    const lastOkIndex = lastOk ? this.runs.indexOf(lastOk) : -1;
    const resumable = [...this.runs].reverse().find((r, i) => (r.status === "failed" || r.status === "interrupted") && this.runs.length - 1 - i > lastOkIndex);
    if (resumable) {
      resumable.status = "running";
      return { outcome: "resumed", runId: resumable.id, window: resumable.window, checkpoint: structuredClone(resumable.checkpoint) };
    }
    const from = this.cursor ? new Date(this.cursor.getTime() - params.overlapSeconds * 1000) : params.initialFrom;
    const run: Run = { id: `run-${this.runs.length + 1}`, status: "running", window: { from, to: params.windowTo }, checkpoint: {}, errorCode: null };
    this.runs.push(run);
    return { outcome: "started", runId: run.id, window: run.window, checkpoint: {} };
  }
  async checkpoint(runId: string, checkpoint: SyncCheckpoint) {
    const run = this.runs.find((r) => r.id === runId && r.status === "running");
    if (!run) return false;
    run.checkpoint = structuredClone(checkpoint);
    return true;
  }
  async finish(runId: string, status: "succeeded" | "failed" | "interrupted", errorCode: string | null) {
    const run = this.runs.find((r) => r.id === runId && r.status === "running");
    if (!run) return false;
    run.status = status;
    run.errorCode = errorCode;
    if (status === "succeeded") {
      this.cursor = run.window.to;
      this.lastSuccessAt = this.clock();
    }
    return true;
  }
  async upsertOrder(_connectionId: string, incoming: NormalizedChannelOrder) {
    this.upsertCalls++;
    const existing = this.orders.get(incoming.externalOrderId);
    if (existing && existing.order.externalUpdatedAt && incoming.externalUpdatedAt && incoming.externalUpdatedAt < existing.order.externalUpdatedAt) {
      existing.lastSyncedAt = this.clock();
      return "stale" as const;
    }
    this.orders.set(incoming.externalOrderId, { order: incoming, lastSyncedAt: this.clock() });
    return existing ? ("updated" as const) : ("inserted" as const);
  }
  async listOrdersToRefresh(_c: string, params: { since: Date; orderedAfter: Date; finalStatuses: readonly string[]; limit: number }) {
    return [...this.orders.values()]
      .filter((o) => !params.finalStatuses.includes(o.order.externalStatus) && o.lastSyncedAt < params.since.getTime() && Date.parse(o.order.orderedAt) >= params.orderedAfter.getTime())
      .sort((a, b) => a.lastSyncedAt - b.lastSyncedAt)
      .slice(0, params.limit)
      .map((o) => o.order.externalOrderId);
  }
  async touchOrder(_c: string, id: string) {
    const o = this.orders.get(id);
    if (o) o.lastSyncedAt = this.clock();
  }
}

/** Marketplace falso: lista "atualizados na janela" paginada (offset, 2 por página) e GET por id. */
class FakeMarketplace {
  remote = new Map<string, NormalizedChannelOrder>();
  failOnCall: number | null = null;
  failWith: Error = new ChannelApiError({ channel: "mercadolivre", status: 500, code: "SERVER_ERROR", message: "mercadolivre: search orders failed (500)" });
  /** Como a busca do vendedor no Mercado Livre: cancelados não aparecem. */
  hideCancelledFromSearch = true;
  calls = 0;
  pageSize = 2;
  onCall: (() => void) | null = null;

  adapter(): ChannelSyncAdapter {
    return {
      maxSliceMs: 7 * DAY,
      finalStatuses: ["cancelled", "invalid"],
      fetchUpdatedPage: async (window, page) => {
        this.calls++;
        this.onCall?.();
        if (this.failOnCall !== null && this.calls === this.failOnCall) throw this.failWith;
        const inWindow = [...this.remote.values()]
          .filter((o) => !(this.hideCancelledFromSearch && o.externalStatus === "cancelled"))
          .filter((o) => {
            const t = Date.parse(o.externalUpdatedAt!);
            return t >= window.from.getTime() && t <= window.to.getTime();
          })
          .sort((a, b) => Date.parse(a.externalUpdatedAt!) - Date.parse(b.externalUpdatedAt!));
        const offset = page ? Number(page) : 0;
        const slice = inWindow.slice(offset, offset + this.pageSize);
        const next = offset + this.pageSize < inWindow.length ? String(offset + this.pageSize) : null;
        return { orders: slice, nextPage: next };
      },
      fetchOrder: async (id) => this.remote.get(id) ?? null,
    };
  }
}

function run(store: FakeStore, market: FakeMarketplace, opts: { deadline?: number; now?: () => number } = {}) {
  return runChannelSync({ connectionId: "conn-1", trigger: "manual", store, adapter: market.adapter(), deadline: opts.deadline ?? Number.POSITIVE_INFINITY, now: opts.now ?? (() => NOW) });
}

describe("runChannelSync", () => {
  it("importa todas as páginas e só registra sucesso no fim", async () => {
    const store = new FakeStore();
    const market = new FakeMarketplace();
    for (let i = 1; i <= 5; i++) market.remote.set(`O${i}`, order(`O${i}`, "paid", NOW - i * 3_600_000));

    const outcome = await run(store, market);

    expect(outcome.status).toBe("succeeded");
    expect(outcome.counters.inserted).toBe(5);
    expect(store.orders.size).toBe(5);
    expect(store.runs[0]!.status).toBe("succeeded");
    expect(store.cursor?.toISOString()).toBe(new Date(NOW - 2 * 60_000).toISOString());
  });

  it("reimportar o mesmo pedido não duplica e atualiza o status", async () => {
    const store = new FakeStore();
    const market = new FakeMarketplace();
    market.remote.set("O1", order("O1", "payment_required", NOW - 3 * 3_600_000));
    await run(store, market);
    expect(store.orders.get("O1")!.order.vexoStatus).toBe("PENDING");

    market.remote.set("O1", order("O1", "paid", NOW - 30 * 60_000));
    const later = NOW + 3_600_000;
    const second = await run(store, market, { now: () => later });

    expect(second.status).toBe("succeeded");
    expect(store.orders.size).toBe(1);
    expect(store.orders.get("O1")!.order.externalStatus).toBe("paid");
    expect(store.orders.get("O1")!.order.vexoStatus).toBe("PAID");
  });

  it("detecta cancelamento que a busca do vendedor esconde, pela reconsulta de pedidos em aberto", async () => {
    const store = new FakeStore();
    const market = new FakeMarketplace();
    market.remote.set("O1", order("O1", "paid", NOW - 3 * 3_600_000));
    await run(store, market);

    market.remote.set("O1", order("O1", "cancelled", NOW + 30 * 60_000));
    const later = NOW + 2 * 3_600_000;
    store.clock = () => later;
    const outcome = await run(store, market, { now: () => later });

    expect(outcome.status).toBe("succeeded");
    expect(store.orders.get("O1")!.order.externalStatus).toBe("cancelled");
    expect(store.orders.get("O1")!.order.vexoStatus).toBe("CANCELLED");
    expect(store.orders.size).toBe(1);
  });

  it("falha no meio: não registra sucesso, guarda o checkpoint e a próxima execução retoma sem perder pedidos", async () => {
    const store = new FakeStore();
    const market = new FakeMarketplace();
    for (let i = 1; i <= 6; i++) market.remote.set(`O${i}`, order(`O${i}`, "paid", NOW - i * 3_600_000));
    // Janela inicial de 30 dias em fatias de 7: as chamadas 1–4 são fatias
    // vazias; a 5ª traz a 1ª página (2 pedidos) e a 6ª (2ª página) falha.
    market.failOnCall = 6;

    const first = await run(store, market);
    expect(first.status).toBe("failed");
    expect(first.errorCode).toBe("server_error");
    expect(store.cursor).toBeNull();
    expect(store.lastSuccessAt).toBeNull();
    expect(store.orders.size).toBe(2);
    expect(store.runs[0]!.checkpoint.page).toBe("2");

    market.failOnCall = null;
    const second = await run(store, market);
    expect(second.status).toBe("succeeded");
    expect(second.resumed).toBe(true);
    expect(store.runs).toHaveLength(1);
    expect(store.orders.size).toBe(6);
    expect(store.cursor).not.toBeNull();
  });

  it("estouro de tempo: termina como interrupted com checkpoint e a próxima execução continua", async () => {
    const store = new FakeStore();
    const market = new FakeMarketplace();
    for (let i = 1; i <= 6; i++) market.remote.set(`O${i}`, order(`O${i}`, "paid", NOW - i * 3_600_000));
    let tick = NOW;
    market.onCall = () => {
      tick += 10_000;
    };

    const first = await run(store, market, { deadline: NOW + 15_000, now: () => tick });
    expect(first.status).toBe("interrupted");
    expect(store.cursor).toBeNull();
    expect(store.runs[0]!.status).toBe("interrupted");

    const second = await run(store, market, { now: () => tick });
    expect(second.status).toBe("succeeded");
    expect(store.orders.size).toBe(6);
  });

  it("não inicia uma segunda execução simultânea para a mesma conexão", async () => {
    const store = new FakeStore();
    const market = new FakeMarketplace();
    market.remote.set("O1", order("O1", "paid", NOW - 3_600_000));
    let second: Awaited<ReturnType<typeof run>> | null = null;
    market.onCall = () => {
      market.onCall = null;
      void run(store, market).then((r) => {
        second = r;
      });
    };
    const first = await run(store, market);
    await Promise.resolve();
    expect(first.status).toBe("succeeded");
    expect(second!.status).toBe("already_running");
    expect(store.orders.size).toBe(1);
  });

  it("versão mais antiga de um pedido não regride o status gravado", async () => {
    const store = new FakeStore();
    await store.upsertOrder("conn-1", order("O1", "cancelled", NOW));
    const result = await store.upsertOrder("conn-1", order("O1", "paid", NOW - 3_600_000));
    expect(result).toBe("stale");
    expect(store.orders.get("O1")!.order.externalStatus).toBe("cancelled");
  });

  it("autorização revogada durante a sincronização: falha marcada como reconexão necessária", async () => {
    const store = new FakeStore();
    const market = new FakeMarketplace();
    market.remote.set("O1", order("O1", "paid", NOW - 3_600_000));
    market.failOnCall = 1;
    market.failWith = new ChannelApiError({ channel: "mercadolivre", status: 400, code: "INVALID_GRANT", message: "mercadolivre: token refresh failed (400)" });

    const outcome = await run(store, market);
    expect(outcome.status).toBe("failed");
    expect(outcome.needsReconnection).toBe(true);
    expect(store.cursor).toBeNull();
  });
});
