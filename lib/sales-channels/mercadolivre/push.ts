import "server-only";

import { getMercadoLivreEnv } from "@/lib/env";
import { checkRateLimit } from "@/lib/security/rate-limit";
import { createSyncStore, findActiveConnectionByAccount, finishChannelPush, listConnectionsToSync, recordChannelPush } from "../repository";
import { createMercadoLivreAdapter } from "./adapter";
import { getMercadoLivreMissedFeeds } from "./api";
import { MERCADO_LIVRE_ORDER_TOPIC, parseMercadoLivreNotification, type MercadoLivreNotification } from "./notifications";
import { mercadoLivreAccessTokenProvider } from "./service";

/**
 * Notificações do Mercado Livre (orders_v2). A notificação não é assinada,
 * então nada nela é aceito como verdade: o `application_id` precisa ser o
 * da VEXO, o `user_id` precisa ser uma conta conectada, e o pedido é relido
 * em GET /orders/{id} com o token dessa conta antes de qualquer gravação.
 * Uma notificação forjada, no máximo, faz a VEXO reler um pedido real.
 * O upsert recusa estado mais antigo que o já gravado.
 */
export type MercadoLivrePushOutcome = "processed" | "duplicate" | "ignored" | "no_connection" | "invalid" | "rate_limited" | "failed";

/** Notificações processadas por conta do vendedor, por minuto. */
const PER_ACCOUNT_PER_MINUTE = 300;

/** Confere o aplicativo; o resto da validação depende de banco e API. */
export function isOwnMercadoLivreNotification(notification: MercadoLivreNotification): boolean {
  return notification.applicationId === getMercadoLivreEnv().MERCADO_LIVRE_CLIENT_ID;
}

export async function handleMercadoLivreNotification(notification: MercadoLivreNotification): Promise<MercadoLivrePushOutcome> {
  if (!isOwnMercadoLivreNotification(notification)) return "invalid";
  if (notification.topic !== MERCADO_LIVRE_ORDER_TOPIC || !notification.orderId) return "ignored";

  const limit = await checkRateLimit(`ml-push:${notification.userId}`, 60, PER_ACCOUNT_PER_MINUTE);
  if (limit && !limit.allowed) return "rate_limited";

  const connection = await findActiveConnectionByAccount("mercadolivre", notification.userId);
  if (!connection) return "no_connection";

  const pushId = await recordChannelPush({
    channel: "mercadolivre",
    dedupeKey: notification.dedupeKey,
    pushCode: 1,
    externalAccountId: notification.userId,
    externalOrderId: notification.orderId,
  });
  if (pushId === null) return "duplicate";

  try {
    const adapter = createMercadoLivreAdapter({ sellerId: connection.external_account_id, getAccessToken: mercadoLivreAccessTokenProvider(connection) });
    const order = await adapter.fetchOrder(notification.orderId);
    if (order) await createSyncStore(connection).upsertOrder(connection.id, order);
    const outcome: MercadoLivrePushOutcome = order ? "processed" : "ignored";
    await finishChannelPush(pushId, outcome);
    return outcome;
  } catch {
    // Registro fica aberto: o reenvio do Mercado Livre, as notificações
    // perdidas e a sincronização agendada cobrem a falha.
    return "failed";
  }
}

/**
 * Recupera notificações de pedidos que não receberam 200 (GET
 * /missed_feeds, até 2 dias). Usa o token de uma conta conectada; a
 * deduplicação evita reprocessar o que já foi concluído.
 */
export async function recoverMercadoLivreMissedFeeds(deadline: number): Promise<number> {
  const [connection] = await listConnectionsToSync("mercadolivre", 1);
  if (!connection) return 0;
  const messages = await getMercadoLivreMissedFeeds(await mercadoLivreAccessTokenProvider(connection)(), getMercadoLivreEnv().MERCADO_LIVRE_CLIENT_ID);
  let processed = 0;
  for (const message of messages) {
    if (Date.now() >= deadline) break;
    const notification = parseMercadoLivreNotification(message);
    if (!notification || notification.topic !== MERCADO_LIVRE_ORDER_TOPIC) continue;
    try {
      if ((await handleMercadoLivreNotification(notification)) === "processed") processed++;
    } catch {
      // Segue para a próxima; a sincronização agendada cobre o resto.
    }
  }
  return processed;
}
