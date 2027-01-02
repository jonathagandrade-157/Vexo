/**
 * Orquestração fiscal (JON-190), independente de emissor.
 *
 * Regra central: depois de um envio sem resposta, NUNCA reenviar direto.
 * Primeiro reconsulta pela chave de acesso; só se o emissor disser que não
 * recebeu, o documento volta a rascunho e reenvia com o MESMO número. Assim
 * uma resposta perdida não vira duas notas.
 */

export type ProviderOutcome =
  | { status: "authorized"; protocol: string; duplicate?: boolean; code?: string }
  | { status: "rejected"; code: string; message: string };

export type QueryOutcome = { status: "authorized"; protocol: string } | { status: "not_found" };

export interface FiscalProviderDocument {
  accessKey: string;
  model: "55" | "65";
  recipientDocument: string | null;
  totalCents: number;
}

/** Contrato que cada emissor (simulado hoje; real depois da decisão fiscal) implementa. */
export interface FiscalProvider {
  readonly id: string;
  /** Lança FiscalTransportError quando o envio pode ter chegado e a resposta não voltou. */
  submit(doc: FiscalProviderDocument): Promise<ProviderOutcome>;
  query(accessKey: string): Promise<QueryOutcome>;
  cancel(accessKey: string, reason: string): Promise<{ status: "cancelled"; protocol: string } | { status: "rejected"; code: string; message: string }>;
}

export class FiscalTransportError extends Error {
  constructor(message = "Sem resposta do emissor") {
    super(message);
    this.name = "FiscalTransportError";
  }
}

export interface StoredDocument extends FiscalProviderDocument {
  id: string;
  status: "draft" | "sending" | "authorized" | "rejected" | "cancelled";
  attempts: number;
}

/** Persistência (RPCs no banco). */
export interface FiscalStore {
  beginAttempt(documentId: string): Promise<{ duplicate: true; document: StoredDocument } | { duplicate: false; attempt: number; document: StoredDocument }>;
  recordOutcome(
    documentId: string,
    attempt: number,
    via: "send" | "query",
    outcome: ProviderOutcome | QueryOutcome | { status: "no_response"; message: string },
  ): Promise<StoredDocument>;
  recordCancel(documentId: string, reason: string, protocol: string): Promise<StoredDocument>;
}

export type FlowResult =
  | { kind: "authorized"; document: StoredDocument; duplicate: boolean }
  | { kind: "rejected"; document: StoredDocument; code: string; message: string }
  | { kind: "no_response"; document: StoredDocument }
  | { kind: "released"; document: StoredDocument }
  | { kind: "already"; document: StoredDocument };

export async function sendDocument(store: FiscalStore, provider: FiscalProvider, documentId: string): Promise<FlowResult> {
  const begun = await store.beginAttempt(documentId);
  if (begun.duplicate) return { kind: "already", document: begun.document };
  const { attempt, document } = begun;
  let outcome: ProviderOutcome;
  try {
    outcome = await provider.submit(document);
  } catch (error) {
    if (!(error instanceof FiscalTransportError)) throw error;
    const stored = await store.recordOutcome(documentId, attempt, "send", { status: "no_response", message: error.message });
    return { kind: "no_response", document: stored };
  }
  const stored = await store.recordOutcome(documentId, attempt, "send", outcome);
  return outcome.status === "authorized"
    ? { kind: "authorized", document: stored, duplicate: Boolean(outcome.duplicate) }
    : { kind: "rejected", document: stored, code: outcome.code, message: outcome.message };
}

/** Reconsulta um documento "enviando" (sem resposta). */
export async function queryDocument(store: FiscalStore, provider: FiscalProvider, document: StoredDocument): Promise<FlowResult> {
  if (document.status !== "sending") return { kind: "already", document };
  const answer = await provider.query(document.accessKey);
  const stored = await store.recordOutcome(document.id, document.attempts, "query", answer);
  return answer.status === "authorized" ? { kind: "authorized", document: stored, duplicate: false } : { kind: "released", document: stored };
}

export async function cancelDocument(
  store: FiscalStore,
  provider: FiscalProvider,
  document: StoredDocument,
  reason: string,
): Promise<{ ok: true; document: StoredDocument } | { ok: false; code: string; message: string }> {
  const trimmed = reason.trim();
  if (trimmed.length < 15 || trimmed.length > 255) return { ok: false, code: "local", message: "A justificativa precisa ter de 15 a 255 caracteres." };
  if (document.status === "cancelled") return { ok: true, document };
  if (document.status !== "authorized") return { ok: false, code: "local", message: "Só documentos autorizados podem ser cancelados." };
  const answer = await provider.cancel(document.accessKey, trimmed);
  if (answer.status !== "cancelled") return { ok: false, code: answer.code, message: answer.message };
  return { ok: true, document: await store.recordCancel(document.id, trimmed, answer.protocol) };
}
