import { createHash, timingSafeEqual } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { getCronEnv, getSalesChannelConfiguration } from "@/lib/env";
import { syncMercadoLivreConnection } from "@/lib/sales-channels/mercadolivre/service";
import { listConnectionsToSync } from "@/lib/sales-channels/repository";

export const maxDuration = 60;

/** Tempo total de trabalho por invocação; o que sobrar é retomado na próxima. */
const RUN_BUDGET_MS = 45_000;
const PER_CONNECTION_BUDGET_MS = 20_000;
const MAX_CONNECTIONS_PER_RUN = 10;

/**
 * Sincronização agendada dos canais de venda (vercel.json). Protegida pelo
 * mesmo padrão do cron de reconciliação: `Authorization: Bearer <CRON_SECRET>`.
 * Conexões com sincronização mais antiga vão primeiro; cada uma tem uma
 * fatia de tempo, e a que não terminar fica `interrupted` com checkpoint.
 * A resposta traz só contagens, nunca ids de loja, conta ou pedido.
 */
function authorized(header: string | null, secret: string): boolean {
  // Compara digests de tamanho fixo em tempo constante.
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  const received = createHash("sha256").update(header ?? "").digest();
  return timingSafeEqual(expected, received);
}

export async function GET(request: NextRequest) {
  const { CRON_SECRET } = getCronEnv();
  if (!authorized(request.headers.get("authorization"), CRON_SECRET)) {
    return new NextResponse(null, { status: 401 });
  }

  if (!getSalesChannelConfiguration().mercadolivre) {
    return NextResponse.json({ skipped: "mercadolivre_not_configured" });
  }

  const startedAt = Date.now();
  const runDeadline = startedAt + RUN_BUDGET_MS;
  const summary = { connections: 0, succeeded: 0, interrupted: 0, failed: 0, skipped: 0, inserted: 0, updated: 0 };

  const connections = await listConnectionsToSync("mercadolivre", MAX_CONNECTIONS_PER_RUN);
  for (const connection of connections) {
    if (Date.now() >= runDeadline - 5_000) break;
    summary.connections++;
    try {
      const outcome = await syncMercadoLivreConnection(connection, "scheduled", Math.min(runDeadline, Date.now() + PER_CONNECTION_BUDGET_MS));
      summary.inserted += outcome.counters.inserted;
      summary.updated += outcome.counters.updated;
      if (outcome.status === "succeeded") summary.succeeded++;
      else if (outcome.status === "interrupted") summary.interrupted++;
      else if (outcome.status === "failed") summary.failed++;
      else summary.skipped++;
    } catch {
      summary.failed++;
    }
  }

  return NextResponse.json(summary);
}
