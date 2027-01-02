import "server-only";

import type { ChannelSyncAdapter } from "../sync";
import { getTikTokShopOrders, searchTikTokShopOrders, TIKTOK_SHOP_MAX_WINDOW_MS, type TikTokShopAuth } from "./api";
import { mapTikTokShopOrder, TIKTOK_SHOP_FINAL_STATUSES } from "./mapper";

/**
 * A busca por `update_time` (ordenada de forma crescente) já devolve o
 * pedido completo com os itens; o `page_token` é guardado como checkpoint,
 * então uma execução interrompida continua da página em que parou. A
 * releitura de um pedido usa Get Order Detail (202507).
 */
export function createTikTokShopAdapter(params: { getAuth: () => Promise<TikTokShopAuth> }): ChannelSyncAdapter {
  return {
    maxSliceMs: TIKTOK_SHOP_MAX_WINDOW_MS,
    finalStatuses: TIKTOK_SHOP_FINAL_STATUSES,
    async fetchUpdatedPage(window, page) {
      const auth = await params.getAuth();
      const result = await searchTikTokShopOrders(auth, { updatedFrom: window.from, updatedTo: window.to, pageToken: page });
      return { orders: result.orders.map((raw) => mapTikTokShopOrder(raw)), nextPage: result.nextPageToken };
    },
    async fetchOrder(externalOrderId) {
      const auth = await params.getAuth();
      const [raw] = await getTikTokShopOrders(auth, [externalOrderId]);
      if (!raw) return null;
      const order = mapTikTokShopOrder(raw);
      return order.externalOrderId === externalOrderId ? order : null;
    },
  };
}
