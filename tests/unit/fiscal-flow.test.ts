import { describe, expect, it } from "vitest";

import { cancelDocument, FiscalTransportError, queryDocument, sendDocument, type FiscalProvider, type FiscalStore, type StoredDocument } from "@/features/fiscal/fiscal-flow";
import { exportCsv, isValidTaxDocument, maskTaxDocument, parseCompetence } from "@/features/fiscal/fiscal-schema";

/** Loja e emissor em memória que imitam as RPCs e um emissor que "recebe" de verdade. */
function harness(opts: { loseNextResponse?: boolean } = {}) {
  const doc: StoredDocument = { id: "d1", status: "draft", attempts: 0, accessKey: "3".repeat(44), model: "65", recipientDocument: null, totalCents: 5000 };
  const received = new Map<string, string>();
  let lose = Boolean(opts.loseNextResponse);
  let submits = 0;
  const store: FiscalStore = {
    async beginAttempt() {
      if (doc.status === "authorized" || doc.status === "cancelled") return { duplicate: true, document: { ...doc } };
      if (doc.status === "sending") throw new Error("previous attempt has no answer: query the provider first");
      doc.status = "sending";
      doc.attempts += 1;
      return { duplicate: false, attempt: doc.attempts, document: { ...doc } };
    },
    async recordOutcome(_id, attempt, _via, outcome) {
      if (doc.status !== "sending" || attempt !== doc.attempts) return { ...doc };
      if (outcome.status === "authorized") doc.status = "authorized";
      else if (outcome.status === "rejected") doc.status = "rejected";
      else if (outcome.status === "not_found") doc.status = "draft";
      return { ...doc };
    },
    async recordCancel() {
      doc.status = "cancelled";
      return { ...doc };
    },
  };
  const provider: FiscalProvider = {
    id: "fake",
    async submit(d) {
      submits += 1;
      const existing = received.get(d.accessKey);
      if (existing) return { status: "authorized", protocol: existing, duplicate: true };
      received.set(d.accessKey, `P${received.size + 1}`);
      if (lose) {
        lose = false;
        throw new FiscalTransportError();
      }
      return { status: "authorized", protocol: received.get(d.accessKey)! };
    },
    async query(key) {
      const p = received.get(key);
      return p ? { status: "authorized", protocol: p } : { status: "not_found" };
    },
    async cancel() {
      return { status: "cancelled", protocol: "C1" };
    },
  };
  return { doc, store, provider, received, submits: () => submits };
}

describe("fluxo fiscal", () => {
  it("resposta perdida: não reenvia; reconsulta encontra a autorização e não há segunda emissão", async () => {
    const h = harness({ loseNextResponse: true });
    const first = await sendDocument(h.store, h.provider, "d1");
    expect(first.kind).toBe("no_response");
    await expect(sendDocument(h.store, h.provider, "d1")).rejects.toThrow("query the provider first");
    const q = await queryDocument(h.store, h.provider, { ...h.doc });
    expect(q.kind).toBe("authorized");
    expect(h.received.size).toBe(1);
    expect(h.submits()).toBe(1);
    expect((await sendDocument(h.store, h.provider, "d1")).kind).toBe("already");
  });

  it("não recebido na reconsulta: libera reenvio com o mesmo documento", async () => {
    const h = harness();
    h.doc.status = "sending";
    h.doc.attempts = 1;
    expect((await queryDocument(h.store, h.provider, { ...h.doc })).kind).toBe("released");
    expect((await sendDocument(h.store, h.provider, "d1")).kind).toBe("authorized");
    expect(h.doc.attempts).toBe(2);
  });

  it("cancelamento exige justificativa e documento autorizado", async () => {
    const h = harness();
    expect(await cancelDocument(h.store, h.provider, { ...h.doc }, "curta")).toMatchObject({ ok: false });
    expect(await cancelDocument(h.store, h.provider, { ...h.doc }, "Cliente desistiu da compra")).toMatchObject({ ok: false, code: "local" });
    await sendDocument(h.store, h.provider, "d1");
    expect(await cancelDocument(h.store, h.provider, { ...h.doc }, "Cliente desistiu da compra")).toMatchObject({ ok: true });
  });

  it("CPF/CNPJ, máscara, competência e CSV seguro", () => {
    expect(isValidTaxDocument("529.982.247-25")).toBe(true);
    expect(isValidTaxDocument("529.982.247-24")).toBe(false);
    expect(isValidTaxDocument("11.222.333/0001-81")).toBe(true);
    expect(isValidTaxDocument("11111111111")).toBe(false);
    expect(maskTaxDocument("52998224725")).toBe("*******4725");
    expect(maskTaxDocument(null)).toBe("Consumidor não identificado");
    expect(parseCompetence("2026-12")).toBe("2026-12-01");
    expect(parseCompetence("2026-13")).toBeNull();
    const csv = exportCsv([
      {
        issued_on: "2026-12-22",
        kind: "nfce",
        model: "65",
        series: 1,
        number: 7,
        access_key: "3".repeat(44),
        status: "authorized",
        environment: "simulated",
        protocol: "SIM1",
        recipient_document: null,
        total_cents: "5000",
        source_ref: "=HYPERLINK(1)",
        related_access_key: null,
        cancelled_at: null,
      },
    ]);
    expect(csv.split("\n")[1]).toBe(`2026-12-22;nfce;65;1;7;${"3".repeat(44)};authorized;simulated;SIM1;;50,00;'=HYPERLINK(1);;`);
  });
});
