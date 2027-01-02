import { NextResponse, type NextRequest } from "next/server";

import { handleErpCallback } from "@/lib/erp/callback";
import { erpStore } from "@/lib/erp/repository";
import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";

export const maxDuration = 30;

const MAX_BODY_BYTES = 256 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (status: number, body: object) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Callback do ERP conectado (JON-192). Ordem: limite por IP e tamanho,
 * assinatura HMAC por conexão (antes de interpretar o corpo), deduplicação
 * pelo id do evento, aplicação. Conexão inexistente e assinatura errada dão
 * a mesma resposta (401). Nunca registra corpo, assinatura ou segredo.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ connectionId: string }> }) {
  const ip = getClientIp(request.headers) ?? "unknown";
  const limit = await checkRateLimit(`erp-callback:${ip}`, 60, 600);
  if (limit && !limit.allowed) return json(429, { status: "rate_limited" });

  const { connectionId } = await params;
  if (!UUID.test(connectionId)) return json(401, { status: "unauthorized" });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return json(413, { status: "too_large" });
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) return json(413, { status: "too_large" });

  try {
    const result = await handleErpCallback(
      {
        connectionId,
        timestamp: request.headers.get("x-vexo-erp-timestamp"),
        signature: request.headers.get("x-vexo-erp-signature"),
        eventId: request.headers.get("x-vexo-erp-event-id"),
        rawBody,
        nowSeconds: Math.floor(Date.now() / 1000),
      },
      erpStore,
    );
    return json(result.status, result.body);
  } catch {
    // Falha nossa: o ERP reenvia; o id do evento garante que não aplica duas vezes.
    return json(503, { status: "retry" });
  }
}
