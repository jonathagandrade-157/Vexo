import { after, NextResponse, type NextRequest } from "next/server";

import { getSalesChannelConfiguration, getTikTokShopEnv } from "@/lib/env";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { parseTikTokShopPush } from "@/lib/sales-channels/tiktokshop/mapper";
import { processTikTokShopPush, recordTikTokShopPush } from "@/lib/sales-channels/tiktokshop/push";
import { verifyTikTokShopWebhookSignature } from "@/lib/sales-channels/tiktokshop/sign";

export const maxDuration = 30;

const MAX_BODY_BYTES = 64 * 1024;
const RATE_WINDOW_SECONDS = 60;
const RATE_MAX_REQUESTS = 600;

const empty = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Webhooks do TikTok Shop (tipos 1, 6, 7, 11 e 12). Ordem:
 * 1. limite por IP e tamanho do corpo;
 * 2. assinatura `Authorization` = HMAC-SHA256(app_key + corpo cru,
 *    app_secret), antes de qualquer leitura do conteúdo;
 * 3. registro para deduplicação (`tts_notification_id`) e resposta rápida;
 * 4. depois da resposta (`after`): o pedido é relido na API.
 * Nunca registra em log o corpo, a assinatura ou dados do pedido.
 */
export async function POST(request: NextRequest) {
  if (!getSalesChannelConfiguration().tiktokshop) return empty(404);

  const ip = getClientIp(request.headers) ?? "unknown";
  const limit = await checkRateLimit(`tiktokshop-push:${ip}`, RATE_WINDOW_SECONDS, RATE_MAX_REQUESTS);
  if (limit && !limit.allowed) return empty(429);

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return empty(413);
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) return empty(413);

  const env = getTikTokShopEnv();
  const valid = verifyTikTokShopWebhookSignature({
    appKey: env.TIKTOK_SHOP_APP_KEY,
    appSecret: env.TIKTOK_SHOP_APP_SECRET,
    rawBody,
    authorization: request.headers.get("authorization"),
  });
  if (!valid) {
    console.error("[webhooks] tiktokshop invalid signature", { ip, bodyLength: rawBody.length });
    return empty(401);
  }

  const push = parseTikTokShopPush(rawBody);
  // Formato desconhecido mas autenticado: confirma para não gerar reenvio.
  if (!push) return empty(200);

  let pushId: number | null;
  try {
    pushId = await recordTikTokShopPush(push);
  } catch {
    // Sem registro não há deduplicação: pede reenvio.
    return empty(503);
  }
  if (pushId !== null) {
    const id = pushId;
    after(async () => {
      try {
        await processTikTokShopPush(id, push);
      } catch {
        // Fica sem conclusão; o reenvio e a sincronização agendada cobrem a falha.
      }
    });
  }
  return empty(200);
}
