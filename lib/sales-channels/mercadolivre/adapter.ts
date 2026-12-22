import "server-only";

import type { ChannelSyncAdapter } from "../sync";
import type { NormalizedChannelOrder } from "../types";
import { getMercadoLivreOrder, getMercadoLivreShipment, MERCADO_LIVRE_PAGE_SIZE, searchMercadoLivreOrders } from "./api";
import { MERCADO_LIVRE_FINAL_STATUSES, mapMercadoLivreOrder, mapMercadoLivreShipment } from "./mapper";

/**
 * A busca oficial guarda só até 12 meses e os filtros de data descartam
 * minutos e segundos. Fatias de 7 dias mantêm cada paginação curta (o
 * offset pode "andar" se um pedido mudar durante a leitura; a sobreposição
 * de 1 hora entre execuções e a idempotência do upsert cobrem esse caso).
 */
const SLICE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Só o cancelamento integral consulta o envio: é o único caso em que o
 * estorno automático depende de a mercadoria não ter saído. Falha de
 * leitura deixa o envio como desconhecido (revisão do lojista).
 */
async function withShipment(order: NormalizedChannelOrder, accessToken: string): Promise<NormalizedChannelOrder> {
  if (order.externalStatus !== "cancelled" || !order.shippingId) return order;
  const raw = await getMercadoLivreShipment(accessToken, order.shippingId);
  if (!raw) return order;
  try {
    return { ...order, shipment: mapMercadoLivreShipment(raw) };
  } catch {
    return order;
  }
}

export function createMercadoLivreAdapter(params: {
  sellerId: string;
  getAccessToken: () => Promise<string>;
}): ChannelSyncAdapter {
  return {
    maxSliceMs: SLICE_MS,
    finalStatuses: MERCADO_LIVRE_FINAL_STATUSES,
    async fetchUpdatedPage(window, page) {
      const offset = page ? Number.parseInt(page, 10) : 0;
      const accessToken = await params.getAccessToken();
      const result = await searchMercadoLivreOrders({
        accessToken,
        sellerId: params.sellerId,
        updatedFrom: window.from,
        updatedTo: window.to,
        offset: Number.isFinite(offset) && offset >= 0 ? offset : 0,
        limit: MERCADO_LIVRE_PAGE_SIZE,
      });
      const orders: NormalizedChannelOrder[] = [];
      for (const raw of result.results) orders.push(await withShipment(mapMercadoLivreOrder(raw), accessToken));
      const nextOffset = result.offset + result.limit;
      const hasMore = result.results.length > 0 && nextOffset < result.total;
      return { orders, nextPage: hasMore ? String(nextOffset) : null };
    },
    async fetchOrder(externalOrderId) {
      const accessToken = await params.getAccessToken();
      const raw = await getMercadoLivreOrder(accessToken, externalOrderId);
      return raw ? withShipment(mapMercadoLivreOrder(raw), accessToken) : null;
    },
  };
}
