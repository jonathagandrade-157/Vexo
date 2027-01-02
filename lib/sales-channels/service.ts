import "server-only";

import { syncMercadoLivreConnection } from "./mercadolivre/service";
import type { ConnectionRow } from "./repository";
import { syncShopeeConnection } from "./shopee/service";
import { syncTikTokShopConnection } from "./tiktokshop/service";
import type { SyncOutcome } from "./sync";
import type { SalesChannel } from "./types";

/** Canais com importação de pedidos implementada. */
export const SYNCABLE_CHANNELS = ["mercadolivre", "shopee", "tiktokshop"] as const satisfies readonly SalesChannel[];
export type SyncableChannel = (typeof SYNCABLE_CHANNELS)[number];

export function isSyncableChannel(channel: SalesChannel): channel is SyncableChannel {
  return (SYNCABLE_CHANNELS as readonly string[]).includes(channel);
}

export function syncSalesChannelConnection(connection: ConnectionRow, trigger: "manual" | "scheduled", deadline: number): Promise<SyncOutcome> {
  switch (connection.channel) {
    case "mercadolivre":
      return syncMercadoLivreConnection(connection, trigger, deadline);
    case "shopee":
      return syncShopeeConnection(connection, trigger, deadline);
    case "tiktokshop":
      return syncTikTokShopConnection(connection, trigger, deadline);
    default:
      throw new Error("sales channel without sync");
  }
}
