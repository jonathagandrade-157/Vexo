import { createHash, timingSafeEqual } from "node:crypto";

import { NextResponse, type NextRequest } from "next/server";

import { getCronEnv, getSalesChannelConfiguration } from "@/lib/env";
import { recoverMercadoLivreMissedFeeds } from "@/lib/sales-channels/mercadolivre/push";
import { listConnectionsToSync, type ConnectionRow } from "@/lib/sales-channels/repository";
import { SYNCABLE_CHANNELS, syncSalesChannelConnection } from "@/lib/sales-channels/service";
import { recoverShopeeLostPushes } from "@/lib/sales-channels/shopee/push";
import { isListingAutoImportEnabled, runListingAutoImport } from "@/lib/sales-channels/listing-import";
import { isStockPublishEnabled, runStockPublish } from "@/lib/sales-channels/stock-publish";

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
 *
 * Canais sem variáveis configuradas ficam de fora. Na Shopee, antes da
 * sincronização por `update_time`, as notificações perdidas dos últimos
 * 3 dias são recuperadas (get_lost_push_message) e reconciliadas. No
 * Mercado Livre, idem com GET /missed_feeds (até 2 dias).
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

  const configuration = getSalesChannelConfiguration();
  const channels = SYNCABLE_CHANNELS.filter((channel) => configuration[channel]);
  if (channels.length === 0) {
    return NextResponse.json({ skipped: "not_configured" });
  }

  const startedAt = Date.now();
  const runDeadline = startedAt + RUN_BUDGET_MS;
  const summary = { connections: 0, succeeded: 0, interrupted: 0, failed: 0, skipped: 0, inserted: 0, updated: 0, pushes: 0 };

  if (configuration.shopee) {
    try {
      summary.pushes = await recoverShopeeLostPushes(Math.min(runDeadline, Date.now() + PER_CONNECTION_BUDGET_MS));
    } catch {
      // Recuperação de push é complementar: a sincronização por update_time cobre o resto.
    }
  }

  if (configuration.mercadolivre) {
    try {
      summary.pushes += await recoverMercadoLivreMissedFeeds(Math.min(runDeadline, Date.now() + PER_CONNECTION_BUDGET_MS));
    } catch {
      // Complementar: a sincronização por data de atualização cobre o resto.
    }
  }

  // Divide as vagas entre os canais configurados (as mais antigas primeiro em cada um).
  const perChannel = Math.max(1, Math.floor(MAX_CONNECTIONS_PER_RUN / channels.length));
  const connections: ConnectionRow[] = [];
  for (const channel of channels) connections.push(...(await listConnectionsToSync(channel, perChannel)));
  for (const connection of connections) {
    if (Date.now() >= runDeadline - 5_000) break;
    summary.connections++;
    try {
      const outcome = await syncSalesChannelConnection(connection, "scheduled", Math.min(runDeadline, Date.now() + PER_CONNECTION_BUDGET_MS));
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

  // Distribuição de estoque (desligada por padrão): só com
  // SALES_CHANNEL_STOCK_PUBLISH=enabled e conexões com a opção ligada.
  let stockPublish: { claimed: number; confirmed: number; retry: number; blocked: number } | null = null;
  if (isStockPublishEnabled() && Date.now() < runDeadline - 5_000) {
    try {
      const result = await runStockPublish(runDeadline);
      stockPublish = { claimed: result.claimed, confirmed: result.confirmed, retry: result.retry, blocked: result.blocked };
    } catch {
      // A fila continua; a próxima execução tenta de novo.
    }
  }

  // Anúncios novos para a loja (desligado por padrão): só com
  // SALES_CHANNEL_LISTING_IMPORT=enabled e lojas com a adesão ligada.
  let listingImport: Awaited<ReturnType<typeof runListingAutoImport>> | null = null;
  if (isListingAutoImportEnabled() && Date.now() < runDeadline - 10_000) {
    try {
      listingImport = await runListingAutoImport(runDeadline);
    } catch {
      // Os candidatos continuam pendentes; a próxima execução tenta de novo.
    }
  }

  return NextResponse.json({ ...summary, ...(stockPublish ? { stockPublish } : {}), ...(listingImport ? { listingImport } : {}) });
}
