import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import type { StockDivergenceView } from "@/features/sales-channels/stock-data";
import type { SalesChannel } from "@/lib/sales-channels/types";

/**
 * JON-247 — fila única de divergências de saldo no início do painel.
 * Os dados e as ações são os da JON-179 (`listStockDivergences` e
 * `resolveStockDivergenceAction`); aqui só se ordena, filtra e explica. O
 * número lido do canal nunca muda o saldo sozinho: quem decide é o gestor.
 */

export const STOCK_QUEUE_CHANNELS = ["mercadolivre", "shopee", "tiktokshop"] as const satisfies readonly SalesChannel[];
/** Linhas na tela inicial; o resto fica em "Ver todas" nos Canais de venda. */
export const STOCK_QUEUE_LIMIT = 8;

export interface StockQueueLine {
  /** Estável entre cargas: conexão + anúncio + variação. */
  key: string;
  channel: SalesChannel;
  connectionId: string;
  item: StockDivergenceView;
}

export type StockQueue =
  | { status: "hidden" }
  | { status: "error" }
  | { status: "ok"; canManage: boolean; lines: StockQueueLine[] };

/**
 * Urgência (menor = antes):
 * 0 o canal mostra MAIS do que há: pode vender o que não tem;
 * 1 o envio do saldo falhou ou foi recusado: o canal está desatualizado;
 * 2 o canal mostra MENOS do que há: venda perdida, sem risco de falta;
 * 3 o número do canal não foi lido.
 */
export function urgencyTier(item: StockDivergenceView): 0 | 1 | 2 | 3 {
  const vexo = Math.max(item.vexoQuantity, 0);
  if (item.channelQuantity !== null && item.channelQuantity > vexo) return 0;
  if (item.publishStatus === "failed" || item.publishStatus === "blocked") return 1;
  if (item.channelQuantity !== null && item.channelQuantity < vexo) return 2;
  return 3;
}

function gap(item: StockDivergenceView): number {
  return item.channelQuantity === null ? 0 : Math.abs(item.channelQuantity - Math.max(item.vexoQuantity, 0));
}

export function sortStockQueue(lines: StockQueueLine[]): StockQueueLine[] {
  return [...lines].sort(
    (a, b) =>
      urgencyTier(a.item) - urgencyTier(b.item) ||
      gap(b.item) - gap(a.item) ||
      a.item.productName.localeCompare(b.item.productName, "pt-BR") ||
      a.key.localeCompare(b.key),
  );
}

/** `?canal=` desconhecido ou ausente = todos. */
export function parseQueueChannel(raw: string | string[] | undefined): SalesChannel | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return STOCK_QUEUE_CHANNELS.find((c) => c === value) ?? null;
}

export function filterStockQueue(lines: StockQueueLine[], channel: SalesChannel | null): StockQueueLine[] {
  return channel ? lines.filter((l) => l.channel === channel) : lines;
}

export function countByChannel(lines: StockQueueLine[]): Record<SalesChannel, number> {
  const counts: Record<SalesChannel, number> = { mercadolivre: 0, shopee: 0, tiktokshop: 0 };
  for (const line of lines) counts[line.channel] += 1;
  return counts;
}

/** Frase específica de cada linha: o que está diferente e por que importa. */
export function describeStockLine(channel: SalesChannel, item: StockDivergenceView): string {
  const label = CHANNEL_LABELS[channel];
  const vexo = Math.max(item.vexoQuantity, 0);
  const tier = urgencyTier(item);
  if (tier === 0) return `O ${label} mostra ${item.channelQuantity} e você tem ${vexo}: pode vender o que não tem.`;
  if (tier === 1) return item.publishStatus === "blocked" ? `O ${label} recusou o envio do saldo ${vexo}.` : `O envio do saldo ${vexo} para o ${label} falhou.`;
  if (tier === 2) return `O ${label} mostra ${item.channelQuantity} e você tem ${vexo}: está deixando de vender.`;
  return `O número do ${label} ainda não foi lido; o saldo ${vexo} pode estar diferente lá.`;
}
