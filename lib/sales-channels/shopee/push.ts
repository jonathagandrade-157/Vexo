import "server-only";

import {
  createSyncStore,
  disconnectSalesChannel,
  findActiveConnectionByAccount,
  finishChannelPush,
  recordChannelPush,
} from "../repository";
import { createShopeeAdapter } from "./adapter";
import { confirmShopeeLostPushMessages, getShopeeLostPushMessages } from "./api";
import { parseShopeePush, type ShopeePush } from "./mapper";
import { shopeeAppConfig, shopeeAuthProvider } from "./service";

/**
 * Notificações da Shopee (Push Mechanism). A notificação só avisa que algo
 * mudou: o pedido é sempre relido em get_order_detail antes da gravação,
 * então um push atrasado, repetido ou fora de ordem nunca grava um estado
 * mais antigo (o upsert recusa `update_time` anterior ao já gravado).
 */
export type ShopeePushOutcome = "processed" | "duplicate" | "ignored" | "no_connection" | "invalid" | "failed";

/** Registra a notificação para deduplicação; devolve o id a processar ou null se já foi concluída. */
export async function recordShopeePush(push: ShopeePush): Promise<number | null> {
  return recordChannelPush({
    channel: "shopee",
    dedupeKey: push.dedupeKey,
    pushCode: push.kind === "order_status" ? 3 : push.kind === "authorization_cancelled" ? 2 : push.code,
    externalAccountId: push.kind === "order_status" ? push.shopId : push.kind === "authorization_cancelled" ? (push.shopIds[0] ?? null) : null,
    externalOrderId: push.kind === "order_status" ? push.orderSn : null,
  });
}

/** Processa uma notificação já autenticada e registrada. Erros de rede deixam o registro aberto para nova tentativa. */
export async function processShopeePush(pushId: number, push: ShopeePush): Promise<ShopeePushOutcome> {
  let outcome: ShopeePushOutcome;
  if (push.kind === "order_status") {
    const connection = await findActiveConnectionByAccount("shopee", push.shopId);
    if (!connection) {
      outcome = "no_connection";
    } else {
      try {
        const adapter = createShopeeAdapter({ getAuth: shopeeAuthProvider(connection) });
        const order = await adapter.fetchOrder(push.orderSn);
        if (order) await createSyncStore(connection).upsertOrder(connection.id, order);
        outcome = order ? "processed" : "ignored";
      } catch {
        // Sem conclusão: a Shopee reenvia, as notificações perdidas são
        // recuperadas pelo cron e a sincronização por update_time cobre o
        // resto. Autorização revogada é tratada na renovação do token.
        return "failed";
      }
    }
  } else if (push.kind === "authorization_cancelled") {
    let changed = 0;
    for (const shopId of push.shopIds) {
      const connection = await findActiveConnectionByAccount("shopee", shopId);
      if (!connection) continue;
      await disconnectSalesChannel({
        connectionId: connection.id,
        tenantId: connection.tenant_id,
        status: "needs_reconnection",
        errorCode: "authorization_cancelled",
      });
      changed++;
    }
    outcome = changed > 0 ? "processed" : "no_connection";
  } else {
    outcome = "ignored";
  }
  await finishChannelPush(pushId, outcome);
  return outcome;
}

/** Corpo cru autenticado → deduplicação → processamento. */
export async function handleShopeePushBody(rawBody: string): Promise<ShopeePushOutcome> {
  const push = parseShopeePush(rawBody);
  if (!push) return "invalid";
  const id = await recordShopeePush(push);
  if (id === null) return "duplicate";
  return processShopeePush(id, push);
}

const LOST_PUSH_MAX_PAGES = 5;

/**
 * Recupera notificações que a Shopee não conseguiu entregar (últimos 3
 * dias, até 100 por página) e confirma o consumo depois de processar cada
 * página. Devolve quantas foram processadas agora.
 */
export async function recoverShopeeLostPushes(deadline: number): Promise<number> {
  const config = shopeeAppConfig();
  let processed = 0;
  for (let page = 0; page < LOST_PUSH_MAX_PAGES && Date.now() < deadline; page++) {
    const batch = await getShopeeLostPushMessages(config);
    for (const message of batch.messages) {
      if (Date.now() >= deadline) return processed;
      const outcome = await handleShopeePushBody(message.data);
      if (outcome === "processed") processed++;
    }
    if (batch.lastMessageId === null) break;
    await confirmShopeeLostPushMessages(config, batch.lastMessageId);
    if (!batch.hasNextPage) break;
  }
  return processed;
}
