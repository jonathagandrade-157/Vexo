import { createHmac, timingSafeEqual } from "node:crypto";

import type { ErpCatalogItem, ErpStore } from "./types";

/**
 * Callback do ERP (JON-192): `POST /api/webhooks/erp/{conexão}` com
 *   x-vexo-erp-timestamp: segundos Unix
 *   x-vexo-erp-event-id:  id único do evento no ERP
 *   x-vexo-erp-signature: hex(HMAC-SHA256(segredo, `${timestamp}.${corpo cru}`))
 * Janela de 5 minutos; evento repetido devolve 'duplicate' sem efeito.
 */
export const CALLBACK_WINDOW_SECONDS = 300;

export function signCallback(secret: string, timestamp: string, rawBody: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
}

export function verifyCallbackSignature(secret: string, timestamp: string | null, rawBody: string, signature: string | null, nowSeconds: number): boolean {
  if (!timestamp || !signature || !/^\d{9,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(nowSeconds - Number(timestamp)) > CALLBACK_WINDOW_SECONDS) return false;
  const expected = Buffer.from(signCallback(secret, timestamp, rawBody), "hex");
  return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

export type CallbackBody =
  | { type: "stock.changed"; external_id: string; balance: number; version: number; absorbed_event_ids?: string[] }
  | { type: "catalog.changed"; item: ErpCatalogItem }
  | { type: "sale.accepted"; key: string; external_id: string };

export function parseCallbackBody(raw: string): CallbackBody | null {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const str = (v: unknown, max = 120) => typeof v === "string" && v.length > 0 && v.length <= max;
  if (b.type === "stock.changed") {
    if (!str(b.external_id) || !Number.isInteger(b.balance) || (b.balance as number) < 0 || !Number.isInteger(b.version) || (b.version as number) < 1) return null;
    const absorbed = Array.isArray(b.absorbed_event_ids) ? b.absorbed_event_ids : [];
    if (!absorbed.every((id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id))) return null;
    return { type: "stock.changed", external_id: b.external_id as string, balance: b.balance as number, version: b.version as number, absorbed_event_ids: absorbed as string[] };
  }
  if (b.type === "catalog.changed") {
    const item = b.item as Record<string, unknown> | undefined;
    if (!item || !str(item.external_id) || !str(item.name, 200)) return null;
    return { type: "catalog.changed", item: item as unknown as ErpCatalogItem };
  }
  if (b.type === "sale.accepted") {
    if (!str(b.key, 200) || !str(b.external_id)) return null;
    return { type: "sale.accepted", key: b.key as string, external_id: b.external_id as string };
  }
  return null;
}

export interface CallbackStore extends Pick<ErpStore, "confirmBalance" | "enqueueCatalog"> {
  context(connectionId: string): Promise<{ status: string; secret: string } | null>;
  recordEvent(connectionId: string, eventId: string, kind: string): Promise<"new" | "duplicate">;
  finishEvent(connectionId: string, eventId: string, outcome: string): Promise<void>;
  saleAccepted(connectionId: string, key: string, externalId: string): Promise<string>;
}

export type CallbackResult = { status: 401 | 400 | 409 | 200; body: { status: string } };

export async function handleErpCallback(
  input: { connectionId: string; timestamp: string | null; signature: string | null; eventId: string | null; rawBody: string; nowSeconds: number },
  store: CallbackStore,
): Promise<CallbackResult> {
  const ctx = await store.context(input.connectionId);
  // Conexão inexistente e assinatura errada dão a mesma resposta.
  if (!ctx || !verifyCallbackSignature(ctx.secret, input.timestamp, input.rawBody, input.signature, input.nowSeconds)) {
    return { status: 401, body: { status: "unauthorized" } };
  }
  if (ctx.status !== "active") return { status: 409, body: { status: "paused" } };
  const body = parseCallbackBody(input.rawBody);
  if (!body || !input.eventId || input.eventId.length > 120) return { status: 400, body: { status: "invalid" } };
  if ((await store.recordEvent(input.connectionId, input.eventId, body.type)) === "duplicate") {
    return { status: 200, body: { status: "duplicate" } };
  }
  let outcome: string;
  if (body.type === "stock.changed") {
    outcome = (
      await store.confirmBalance(input.connectionId, { external_id: body.external_id, balance: body.balance, version: body.version, absorbed: body.absorbed_event_ids ?? [] })
    ).status;
  } else if (body.type === "catalog.changed") {
    const r = await store.enqueueCatalog(input.connectionId, [body.item]);
    outcome = r.queued > 0 ? "queued" : "unchanged";
  } else {
    outcome = await store.saleAccepted(input.connectionId, body.key, body.external_id);
  }
  await store.finishEvent(input.connectionId, input.eventId, outcome);
  return { status: 200, body: { status: outcome } };
}
