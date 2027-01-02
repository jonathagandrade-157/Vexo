import { after, NextResponse, type NextRequest } from "next/server";

import { getPublicEnv, getSalesChannelConfiguration, getShopeeEnv } from "@/lib/env";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { parseShopeePush } from "@/lib/sales-channels/shopee/mapper";
import { processShopeePush, recordShopeePush } from "@/lib/sales-channels/shopee/push";
import { SHOPEE_WEBHOOK_PATH, verifyShopeePushSignature } from "@/lib/sales-channels/shopee/sign";

export const maxDuration = 30;

const MAX_BODY_BYTES = 64 * 1024;
const RATE_WINDOW_SECONDS = 60;
const RATE_MAX_REQUESTS = 600;

const empty = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Push Mechanism da Shopee. A Shopee espera 2xx com corpo vazio em até 3 s
 * e reenvia em 5 min, 30 min e 3 h. Ordem:
 * 1. limite por IP e tamanho do corpo;
 * 2. assinatura HMAC-SHA256 de `URL de callback|corpo cru` com a
 *    partner_key, no cabeçalho `Authorization` (antes de qualquer leitura
 *    do conteúdo);
 * 3. registro para deduplicação e resposta imediata;
 * 4. reconciliação depois da resposta (`after`): o pedido é relido na API.
 * Nunca registra em log o corpo, a assinatura ou dados do pedido.
 */
export async function POST(request: NextRequest) {
  if (!getSalesChannelConfiguration().shopee) return empty(404);

  const ip = getClientIp(request.headers) ?? "unknown";
  const limit = await checkRateLimit(`shopee-push:${ip}`, RATE_WINDOW_SECONDS, RATE_MAX_REQUESTS);
  if (limit && !limit.allowed) return empty(429);

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return empty(413);
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) return empty(413);

  const env = getShopeeEnv();
  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const valid = verifyShopeePushSignature({
    url: `${NEXT_PUBLIC_SITE_URL}${SHOPEE_WEBHOOK_PATH}`,
    rawBody,
    partnerKey: env.SHOPEE_PARTNER_KEY,
    authorization: request.headers.get("authorization"),
  });
  if (!valid) {
    console.error("[webhooks] shopee invalid signature", { ip, bodyLength: rawBody.length });
    return empty(401);
  }

  const push = parseShopeePush(rawBody);
  // Formato desconhecido mas autenticado: confirma para não gerar reenvio.
  if (!push) return empty(200);

  let pushId: number | null;
  try {
    pushId = await recordShopeePush(push);
  } catch {
    // Sem registro não há deduplicação: pede reenvio.
    return empty(503);
  }
  if (pushId !== null) {
    const id = pushId;
    after(async () => {
      try {
        await processShopeePush(id, push);
      } catch {
        // Fica sem conclusão; reenvio da Shopee, notificações perdidas e a
        // sincronização por update_time cobrem a falha.
      }
    });
  }
  return empty(200);
}
