import { describe, expect, it } from "vitest";

import { parseCallbackBody, signCallback, verifyCallbackSignature } from "@/lib/erp/callback";
import { createSimulatedProvider } from "@/lib/erp/simulated";
import { ErpRejectedError, ErpTransportError, type ClaimedRecord, type ErpProvider, type ErpStore } from "@/lib/erp/types";
import { syncErpConnection } from "@/lib/erp/worker";
import { describeConnectorError, summarizeSync } from "@/features/erp/erp-connector-schema";

function fakeStore(batches: ClaimedRecord[][]) {
  const finished: Array<[string, string, string | null]> = [];
  const store: ErpStore = {
    claim: async () => batches.shift() ?? [],
    finish: async (id, _attempt, outcome, ext) => {
      finished.push([id, outcome, ext]);
      return "recorded";
    },
    applyCatalogItem: async (id) => ({ status: id.startsWith("ok") ? "succeeded" : "review" }),
    enqueueCatalog: async () => ({ queued: 0, unchanged: 0 }),
    confirmBalance: async () => ({ status: "applied" }),
    linkedStockUnits: async () => ["E1"],
    markSynced: async () => undefined,
  };
  return { store, finished };
}

const sale = (id: string): ClaimedRecord => ({ id, kind: "sale", key: id, attempt: 1, document: { key: id } });

describe("worker do conector de ERP", () => {
  it("ERP indisponível: o registro vira nova tentativa e os demais da rodada voltam sem gastar tentativa", async () => {
    const { store, finished } = fakeStore([[sale("a"), sale("b"), sale("c")]]);
    const provider = { postSale: async () => { throw new ErpTransportError("unavailable"); } } as unknown as ErpProvider;
    const s = await syncErpConnection("conn", store, provider, Date.now() + 1000);
    expect(s).toMatchObject({ processed: 1, retry: 1, stopped: "unavailable" });
    expect(finished).toEqual([["a", "retry", null], ["b", "release", null], ["c", "release", null]]);
  });

  it("recusa do ERP vai para revisão e a rodada continua; venda aceita guarda o id externo", async () => {
    const { store, finished } = fakeStore([[sale("x"), sale("y")]]);
    const provider = {
      postSale: async (doc: { key: string }) => {
        if (doc.key === "x") throw new ErpRejectedError("SIM-422", "Venda sem itens.");
        return { externalId: "PV-1", duplicate: false };
      },
    } as unknown as ErpProvider;
    const s = await syncErpConnection("conn", store, provider, Date.now() + 1000);
    expect(s).toMatchObject({ processed: 2, succeeded: 1, review: 1, stopped: "done" });
    expect(finished).toEqual([["x", "review", null], ["y", "succeeded", "PV-1"]]);
  });

  it("catálogo aplicado lê o saldo oficial dos itens vinculados ao fim da rodada", async () => {
    const { store } = fakeStore([[{ id: "ok-1", kind: "catalog_item", key: "k", attempt: 1, document: {} }]]);
    const provider = { getBalances: async () => [{ external_id: "E1", balance: 4, version: 2, absorbed: [] }] } as unknown as ErpProvider;
    const s = await syncErpConnection("conn", store, provider, Date.now() + 1000);
    expect(s).toMatchObject({ succeeded: 1, balances: { applied: 1 } });
  });
});

describe("ERP simulado", () => {
  it("indisponível e resposta perdida viram falha de transporte; recusa vira ErpRejectedError", async () => {
    const down = createSimulatedProvider(async () => {
      throw new Error("erp_simulator_unavailable");
    });
    await expect(down.postSale({ key: "k" } as never)).rejects.toMatchObject({ code: "unavailable" });
    const lost = createSimulatedProvider(async () => ({ external_id: "PV-1", duplicate: false, lost: true }));
    await expect(lost.postSale({ key: "k" } as never)).rejects.toMatchObject({ code: "lost_response" });
    const rejected = createSimulatedProvider(async () => ({ rejected: true, code: "SIM-404", message: "Item desconhecido no ERP." }));
    await expect(rejected.pushStockEvent({ event_id: "e", external_id: "x", delta: -1 })).rejects.toBeInstanceOf(ErpRejectedError);
  });
});

describe("callback do ERP", () => {
  const secret = "s".repeat(40);
  const now = 1_800_000_000;
  const body = JSON.stringify({ type: "stock.changed", external_id: "E1", balance: 3, version: 9 });

  it("assinatura HMAC do timestamp + corpo, com janela de 5 minutos", () => {
    const sig = signCallback(secret, String(now), body);
    expect(verifyCallbackSignature(secret, String(now), body, sig, now)).toBe(true);
    expect(verifyCallbackSignature(secret, String(now), body + " ", sig, now)).toBe(false);
    expect(verifyCallbackSignature("t".repeat(40), String(now), body, sig, now)).toBe(false);
    expect(verifyCallbackSignature(secret, String(now), body, sig, now + 301)).toBe(false);
    expect(verifyCallbackSignature(secret, null, body, sig, now)).toBe(false);
    expect(verifyCallbackSignature(secret, String(now), body, "zz", now)).toBe(false);
  });

  it("corpo validado por tipo; desconhecido ou incompleto é recusado", () => {
    expect(parseCallbackBody(body)).toMatchObject({ type: "stock.changed", balance: 3, absorbed_event_ids: [] });
    expect(parseCallbackBody(JSON.stringify({ type: "stock.changed", external_id: "E1", balance: -1, version: 1 }))).toBeNull();
    expect(parseCallbackBody(JSON.stringify({ type: "sale.accepted", key: "pos_sale:1", external_id: "PV-9" }))).toMatchObject({ type: "sale.accepted" });
    expect(parseCallbackBody(JSON.stringify({ type: "order.deleted" }))).toBeNull();
    expect(parseCallbackBody("not json")).toBeNull();
  });
});

describe("mensagens do conector", () => {
  it("resumo e erros em português, sem texto técnico", () => {
    expect(summarizeSync({ processed: 0, succeeded: 0, retry: 0, review: 0, stopped: "done" })).toBe("Nada pendente para enviar ou aplicar.");
    expect(summarizeSync({ processed: 3, succeeded: 1, retry: 1, review: 1, stopped: "unavailable" })).toContain("o restante segue na fila");
    expect(describeConnectorError("erp transport: unavailable")).toContain("ERP indisponível");
    expect(describeConnectorError("syntax error at or near")).toBe("Não foi possível concluir. Tente de novo.");
  });
});
