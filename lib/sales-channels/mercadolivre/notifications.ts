/**
 * Formato das notificações do Mercado Livre (sem dependência de servidor,
 * para ser testado isoladamente).
 *
 * Fonte: https://developers.mercadolivre.com.br/pt_br/produto-receba-notificacoes
 * (atualizada em 03/11/2026):
 * - POST com { _id?, resource, user_id, topic, application_id, attempts,
 *   sent, received }; em orders_v2, resource = "/orders/{id}";
 * - o aplicativo responde HTTP 200 em até 500 ms; senão há novas tentativas
 *   por 1 hora, e o tópico pode ser desativado;
 * - a notificação não traz assinatura: o recurso é relido com GET.
 */
export const MERCADO_LIVRE_ORDER_TOPIC = "orders_v2";

export type MercadoLivreNotification = {
  dedupeKey: string;
  topic: string;
  userId: string;
  applicationId: string;
  /** Só para orders_v2. */
  orderId: string | null;
};

const ORDER_RESOURCE = /^\/orders\/(\d{1,20})$/;
const NUMERIC_ID = /^\d{1,20}$/;

function idText(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && NUMERIC_ID.test(value)) return value;
  return null;
}

function shortText(value: unknown, max = 120): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

/** Objeto (ou JSON cru) → notificação; null quando o formato não é o documentado. */
export function parseMercadoLivreNotification(input: unknown): MercadoLivreNotification | null {
  let value = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;

  const topic = shortText(raw.topic, 64);
  const resource = shortText(raw.resource, 200);
  const userId = idText(raw.user_id);
  const applicationId = idText(raw.application_id);
  if (!topic || !resource || !userId || !applicationId) return null;

  let orderId: string | null = null;
  if (topic === MERCADO_LIVRE_ORDER_TOPIC) {
    const match = ORDER_RESOURCE.exec(resource);
    if (!match) return null;
    orderId = match[1]!;
  }

  // _id quando vier; senão o recurso com o instante de envio (o reenvio da
  // mesma notificação repete os dois; uma mudança nova no pedido, não).
  const id = shortText(raw._id, 100);
  const sent = shortText(raw.sent, 40) ?? shortText(raw.received, 40) ?? "";
  const dedupeKey = id ? `id:${id}` : `${resource}|${sent}`;
  return { dedupeKey: dedupeKey.slice(0, 200), topic, userId, applicationId, orderId };
}
