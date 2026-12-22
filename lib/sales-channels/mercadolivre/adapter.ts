import "server-only";

import type { ChannelSyncAdapter } from "../sync";
import { getMercadoLivreOrder, MERCADO_LIVRE_PAGE_SIZE, searchMercadoLivreOrders } from "./api";
import { MERCADO_LIVRE_FINAL_STATUSES, mapMercadoLivreOrder } from "./mapper";

/**
 * A busca oficial guarda só até 12 meses e os filtros de data descartam
 * minutos e segundos. Fatias de 7 dias mantêm cada paginação curta (o
 * offset pode "andar" se um pedido mudar durante a leitura; a sobreposição
 * de 1 hora entre execuções e a idempotência do upsert cobrem esse caso).
 */
const SLICE_MS = 7 * 24 * 60 * 60 * 1000;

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
      const orders = result.results.map((raw) => mapMercadoLivreOrder(raw));
      const nextOffset = result.offset + result.limit;
      const hasMore = result.results.length > 0 && nextOffset < result.total;
      return { orders, nextPage: hasMore ? String(nextOffset) : null };
    },
    async fetchOrder(externalOrderId) {
      const accessToken = await params.getAccessToken();
      const raw = await getMercadoLivreOrder(accessToken, externalOrderId);
      return raw ? mapMercadoLivreOrder(raw) : null;
    },
  };
}
