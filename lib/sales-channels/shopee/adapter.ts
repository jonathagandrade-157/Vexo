import "server-only";

import type { ChannelSyncAdapter } from "../sync";
import type { NormalizedChannelOrder } from "../types";
import { getShopeeOrderDetails, listShopeeOrders, SHOPEE_MAX_WINDOW_MS, type ShopeeShopAuth } from "./api";
import { mapShopeeOrder, SHOPEE_FINAL_STATUSES } from "./mapper";

/**
 * get_order_list aceita no máximo 15 dias por consulta (`time_to - time_from`)
 * e pagina por cursor; cada página (até 50 pedidos) vira uma chamada de
 * get_order_detail com os mesmos 50 números. O cursor é guardado como
 * checkpoint da execução, então uma execução interrompida continua da página
 * em que parou.
 */
export function createShopeeAdapter(params: { getAuth: () => Promise<ShopeeShopAuth> }): ChannelSyncAdapter {
  async function details(orderSns: string[]): Promise<NormalizedChannelOrder[]> {
    if (orderSns.length === 0) return [];
    const auth = await params.getAuth();
    const raws = await getShopeeOrderDetails(auth, orderSns);
    return raws.map((raw) => mapShopeeOrder(raw));
  }

  return {
    maxSliceMs: SHOPEE_MAX_WINDOW_MS,
    finalStatuses: SHOPEE_FINAL_STATUSES,
    async fetchUpdatedPage(window, page) {
      const auth = await params.getAuth();
      const list = await listShopeeOrders(auth, { updatedFrom: window.from, updatedTo: window.to, cursor: page });
      return { orders: await details(list.orderSns), nextPage: list.nextCursor };
    },
    async fetchOrder(externalOrderId) {
      const [order] = await details([externalOrderId]);
      return order && order.externalOrderId === externalOrderId ? order : null;
    },
  };
}
