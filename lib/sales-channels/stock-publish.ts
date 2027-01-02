import "server-only";

import { mercadoLivreAccessTokenProvider } from "./mercadolivre/service";
import { updateMercadoLivreStock } from "./mercadolivre/api";
import {
  claimStockPublications,
  finishStockPublication,
  getConnectionById,
  type ConnectionRow,
  type StockPublicationJob,
  type StockPublicationOutcome,
} from "./repository";
import { shopeeAuthProvider } from "./shopee/service";
import { updateShopeeStock } from "./shopee/api";
import { tiktokShopAuthProvider } from "./tiktokshop/service";
import { TIKTOK_SHOP_MAX_QUANTITY, TIKTOK_SHOP_MIN_QUANTITY, updateTikTokShopInventory } from "./tiktokshop/api";
import { ConnectionUnavailableError } from "./tokens";
import { ChannelApiError, type SalesChannel } from "./types";

/**
 * Distribuição do estoque VEXO aos anúncios vinculados (JON-178).
 *
 * DESLIGADA por padrão, com duas travas: a variável de ambiente
 * `SALES_CHANNEL_STOCK_PUBLISH=enabled` (sem ela o worker nem lê a fila) e a
 * opção por conexão `stock_publish_enabled` (o lojista liga no painel). Envia
 * sempre o valor ABSOLUTO mais recente; zeros primeiro.
 */
export function isStockPublishEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.SALES_CHANNEL_STOCK_PUBLISH === "enabled";
}

export type PublishResult = { ok: true } | { ok: false; reason: string };

/** Uma escrita de estoque num canal. Injetável nos testes. */
export type StockPublisher = (connection: ConnectionRow, job: StockPublicationJob) => Promise<PublishResult>;

function defaultPublishers(): Record<SalesChannel, StockPublisher> {
  const ml = new Map<string, () => Promise<string>>();
  const shopee = new Map<string, ReturnType<typeof shopeeAuthProvider>>();
  const tiktok = new Map<string, ReturnType<typeof tiktokShopAuthProvider>>();
  const cached = <T,>(map: Map<string, T>, key: string, make: () => T): T => {
    const hit = map.get(key);
    if (hit) return hit;
    const value = make();
    map.set(key, value);
    return value;
  };
  return {
    mercadolivre: async (connection, job) => {
      const token = await cached(ml, connection.id, () => mercadoLivreAccessTokenProvider(connection))();
      return updateMercadoLivreStock(token, {
        itemId: job.external_item_id,
        variationId: job.external_variation_id || null,
        quantity: job.desired_quantity,
      });
    },
    shopee: async (connection, job) => {
      const auth = await cached(shopee, connection.id, () => shopeeAuthProvider(connection))();
      return updateShopeeStock(auth, { itemId: job.external_item_id, modelId: job.external_variation_id || null, stock: job.desired_quantity });
    },
    tiktokshop: async (connection, job) => {
      // Update Inventory só aceita de 1 a 99.999: zerar exige ação no canal.
      if (job.desired_quantity < TIKTOK_SHOP_MIN_QUANTITY) return { ok: false, reason: "zero_not_supported" };
      if (!job.external_variation_id) return { ok: false, reason: "sku_required" };
      const auth = await cached(tiktok, connection.id, () => tiktokShopAuthProvider(connection))();
      return updateTikTokShopInventory(auth, {
        productId: job.external_item_id,
        skuId: job.external_variation_id,
        quantity: Math.min(job.desired_quantity, TIKTOK_SHOP_MAX_QUANTITY),
      });
    },
  };
}

/** Converte o resultado ou o erro de um envio no desfecho gravado na fila. */
export function classifyPublishOutcome(result: PublishResult | unknown): { outcome: StockPublicationOutcome; errorCode: string | null } {
  if (result && typeof result === "object" && "ok" in result) {
    const r = result as PublishResult;
    return r.ok ? { outcome: "confirmed", errorCode: null } : { outcome: "blocked", errorCode: r.reason };
  }
  if (result instanceof ConnectionUnavailableError) return { outcome: "retry", errorCode: result.code };
  if (result instanceof ChannelApiError) {
    const errorCode = result.code.toLowerCase();
    // 401: o token pode ser renovado na próxima tentativa.
    if (result.retryable || result.code === "UNAUTHORIZED") return { outcome: "retry", errorCode };
    return { outcome: "blocked", errorCode };
  }
  return { outcome: "retry", errorCode: "unexpected_error" };
}

export interface StockPublishSummary {
  skipped?: "disabled";
  claimed: number;
  confirmed: number;
  retry: number;
  blocked: number;
}

export async function runStockPublish(
  deadline: number,
  deps: {
    enabled?: boolean;
    publishers?: Record<SalesChannel, StockPublisher>;
    claim?: typeof claimStockPublications;
    finish?: typeof finishStockPublication;
    loadConnection?: typeof getConnectionById;
    batchSize?: number;
  } = {},
): Promise<StockPublishSummary> {
  const summary: StockPublishSummary = { claimed: 0, confirmed: 0, retry: 0, blocked: 0 };
  if (!(deps.enabled ?? isStockPublishEnabled())) return { ...summary, skipped: "disabled" };
  const publishers = deps.publishers ?? defaultPublishers();
  const claim = deps.claim ?? claimStockPublications;
  const finish = deps.finish ?? finishStockPublication;
  const loadConnection = deps.loadConnection ?? getConnectionById;
  const connections = new Map<string, ConnectionRow | null>();

  while (Date.now() < deadline) {
    const jobs = await claim(deps.batchSize ?? 20);
    if (jobs.length === 0) break;
    summary.claimed += jobs.length;
    for (const job of jobs) {
      let connection = connections.get(job.connection_id);
      if (connection === undefined) {
        connection = await loadConnection(job.connection_id);
        connections.set(job.connection_id, connection);
      }
      let classified: { outcome: StockPublicationOutcome; errorCode: string | null };
      if (!connection || connection.status !== "connected" || connection.channel !== job.channel) {
        classified = { outcome: "retry", errorCode: "not_connected" };
      } else if (Date.now() >= deadline) {
        // Sem tempo: devolve à fila sem contar como falha do canal.
        classified = { outcome: "retry", errorCode: "time_budget_exceeded" };
      } else {
        try {
          classified = classifyPublishOutcome(await publishers[job.channel](connection, job));
        } catch (err) {
          classified = classifyPublishOutcome(err);
        }
      }
      await finish(job.id, job.claim_token, job.desired_quantity, classified.outcome, classified.errorCode);
      summary[classified.outcome]++;
    }
  }
  return summary;
}
