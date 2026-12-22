import { after, NextResponse, type NextRequest } from "next/server";

import { getSalesChannelConfiguration } from "@/lib/env";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { MERCADO_LIVRE_ORDER_TOPIC, parseMercadoLivreNotification } from "@/lib/sales-channels/mercadolivre/notifications";
import { handleMercadoLivreNotification, isOwnMercadoLivreNotification } from "@/lib/sales-channels/mercadolivre/push";

export const maxDuration = 30;

const MAX_BODY_BYTES = 16 * 1024;
const PER_IP_PER_MINUTE = 600;

const empty = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Notificações do Mercado Livre (callback URL do aplicativo, tópico
 * orders_v2). O Mercado Livre exige HTTP 200 em até 500 ms; sem isso ele
 * reenvia por 1 hora e pode desativar o tópico. Por isso a resposta sai
 * antes de qualquer acesso a banco ou API:
 * 1. tamanho e formato do corpo;
 * 2. application_id igual ao da VEXO (comparação local);
 * 3. 200 imediato; depois da resposta (`after`): limite por IP e por conta,
 *    conta conectada, deduplicação e releitura do pedido na API.
 * A notificação não é assinada; a releitura com o token da conta é a
 * validação. Nunca registra em log o corpo ou dados do pedido.
 */
export async function POST(request: NextRequest) {
  if (!getSalesChannelConfiguration().mercadolivre) return empty(404);

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return empty(413);
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) return empty(413);

  const notification = parseMercadoLivreNotification(rawBody);
  if (!notification) return empty(400);
  if (!isOwnMercadoLivreNotification(notification)) return empty(403);
  // Outros tópicos assinados por engano: confirma para não gerar reenvio.
  if (notification.topic !== MERCADO_LIVRE_ORDER_TOPIC) return empty(200);

  const ip = getClientIp(request.headers) ?? "unknown";
  after(async () => {
    try {
      const limit = await checkRateLimit(`ml-push-ip:${ip}`, 60, PER_IP_PER_MINUTE);
      if (limit && !limit.allowed) return;
      await handleMercadoLivreNotification(notification);
    } catch {
      // Notificações perdidas (cron) e a sincronização agendada cobrem a falha.
    }
  });
  return empty(200);
}
