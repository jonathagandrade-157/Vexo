import { createHash, timingSafeEqual } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { getCronEnv } from "@/lib/env";
import { erpStore, listActiveErpConnections, providerFor } from "@/lib/erp/repository";
import { syncErpConnection } from "@/lib/erp/worker";

export const maxDuration = 60;

const RUN_BUDGET_MS = 45_000;
const PER_CONNECTION_BUDGET_MS = 15_000;

function authorized(header: string | null, secret: string): boolean {
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  const received = createHash("sha256").update(header ?? "").digest();
  return timingSafeEqual(expected, received);
}

/**
 * Fila do conector de ERP (JON-192): para cada conexão ativa, envia vendas e
 * movimentos de estoque e aplica o catálogo recebido. A resposta traz só
 * contagens, nunca ids de loja ou de registro.
 */
export async function GET(request: NextRequest) {
  const { CRON_SECRET } = getCronEnv();
  if (!authorized(request.headers.get("authorization"), CRON_SECRET)) {
    return new NextResponse(null, { status: 401 });
  }
  const startedAt = Date.now();
  const total = { connections: 0, processed: 0, succeeded: 0, retry: 0, review: 0, failed: 0 };
  for (const connection of await listActiveErpConnections(10)) {
    if (Date.now() - startedAt > RUN_BUDGET_MS) break;
    total.connections += 1;
    try {
      const s = await syncErpConnection(connection.id, erpStore, providerFor(connection), Math.min(startedAt + RUN_BUDGET_MS, Date.now() + PER_CONNECTION_BUDGET_MS));
      total.processed += s.processed;
      total.succeeded += s.succeeded;
      total.retry += s.retry;
      total.review += s.review;
    } catch {
      total.failed += 1;
    }
  }
  return NextResponse.json(total);
}
