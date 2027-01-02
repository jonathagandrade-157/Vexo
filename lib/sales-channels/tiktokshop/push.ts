import "server-only";

import { createSyncStore, disconnectSalesChannel, findActiveConnectionByAccount, finishChannelPush, recordChannelPush } from "../repository";
import { createTikTokShopAdapter } from "./adapter";
import type { TikTokShopPush } from "./mapper";
import { tiktokShopAuthProvider } from "./service";

/**
 * Notificações do TikTok Shop. A notificação só avisa que algo mudou: o
 * pedido é sempre relido (Get Order Detail) antes da gravação, então uma
 * notificação atrasada, repetida ou fora de ordem nunca grava estado mais
 * antigo (o upsert recusa `update_time` anterior ao já gravado).
 */
export type TikTokShopPushOutcome = "processed" | "duplicate" | "ignored" | "no_connection" | "failed";

export async function recordTikTokShopPush(push: TikTokShopPush): Promise<number | null> {
  return recordChannelPush({
    channel: "tiktokshop",
    dedupeKey: push.dedupeKey,
    pushCode: push.kind === "order" ? push.type : push.kind === "deauthorized" ? 6 : push.type,
    externalAccountId: push.shopId,
    externalOrderId: push.kind === "order" ? push.orderId : null,
  });
}

/** Processa uma notificação já autenticada e registrada. Erros de rede deixam o registro aberto. */
export async function processTikTokShopPush(pushId: number, push: TikTokShopPush): Promise<TikTokShopPushOutcome> {
  let outcome: TikTokShopPushOutcome;
  if (push.kind === "order") {
    const connection = await findActiveConnectionByAccount("tiktokshop", push.shopId);
    if (!connection) {
      outcome = "no_connection";
    } else {
      try {
        const adapter = createTikTokShopAdapter({ getAuth: tiktokShopAuthProvider(connection) });
        const order = await adapter.fetchOrder(push.orderId);
        if (order) await createSyncStore(connection).upsertOrder(connection.id, order);
        outcome = order ? "processed" : "ignored";
      } catch {
        // Sem conclusão: reenvio do TikTok e a sincronização agendada cobrem.
        return "failed";
      }
    }
  } else if (push.kind === "deauthorized") {
    const connection = await findActiveConnectionByAccount("tiktokshop", push.shopId);
    if (connection) {
      await disconnectSalesChannel({
        connectionId: connection.id,
        tenantId: connection.tenant_id,
        status: "needs_reconnection",
        errorCode: "authorization_cancelled",
      });
      outcome = "processed";
    } else {
      outcome = "no_connection";
    }
  } else {
    outcome = "ignored";
  }
  await finishChannelPush(pushId, outcome);
  return outcome;
}
