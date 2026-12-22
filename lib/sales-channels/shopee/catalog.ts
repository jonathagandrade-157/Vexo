import "server-only";

import { getCatalogOffset, setCatalogState, upsertChannelListings, type ConnectionRow, type ListingPayload } from "../repository";
import { ChannelApiError } from "../types";
import { getShopeeItemBaseInfo, getShopeeModelList, listShopeeItems, type ShopeeShopAuth } from "./api";
import { mapShopeeListings, type ShopeeListing } from "./mapper";
import { shopeeAuthProvider } from "./service";

const BASE_INFO_BATCH = 50;

function toPayload(listing: ShopeeListing): ListingPayload {
  return {
    external_item_id: listing.externalItemId,
    external_variation_id: listing.externalVariationId ?? "",
    title: listing.title,
    item_sku: listing.itemSku,
    variation_sku: listing.variationSku,
    variation_label: listing.variationLabel,
    item_status: listing.itemStatus,
    variation_status: listing.variationStatus,
    channel_stock: listing.channelStock,
    gtin: listing.gtin,
    external_updated_at: listing.externalUpdatedAt,
  };
}

/** Lê uma página de anúncios (até 100) com variações e devolve as linhas do catálogo. */
export async function readShopeeCatalogPage(
  auth: ShopeeShopAuth,
  offset: number,
): Promise<{ listings: ShopeeListing[]; nextOffset: number | null }> {
  const page = await listShopeeItems(auth, { offset });
  const listings: ShopeeListing[] = [];
  const ids = page.items.map((i) => i.itemId);
  for (let i = 0; i < ids.length; i += BASE_INFO_BATCH) {
    const bases = await getShopeeItemBaseInfo(auth, ids.slice(i, i + BASE_INFO_BATCH));
    for (const base of bases) {
      const hasModel = Boolean(base && typeof base === "object" && (base as { has_model?: unknown }).has_model === true);
      const itemId = String((base as { item_id?: unknown }).item_id ?? "");
      const models = hasModel && itemId ? await getShopeeModelList(auth, itemId) : null;
      try {
        listings.push(...mapShopeeListings(base, models));
      } catch {
        // Anúncio fora do formato documentado: ignorado nesta leitura.
      }
    }
  }
  return { listings, nextOffset: page.nextOffset };
}

/**
 * Leitura do catálogo da loja até `deadline`, com retomada pelo offset
 * guardado na conexão. Somente leitura: nada é alterado na Shopee.
 */
export async function syncShopeeCatalog(
  connection: ConnectionRow,
  deadline: number,
): Promise<{ saved: number; completed: boolean; errorCode: string | null }> {
  const getAuth = shopeeAuthProvider(connection);
  let offset = await getCatalogOffset(connection.id);
  let saved = 0;
  try {
    while (Date.now() < deadline) {
      const auth = await getAuth();
      const page = await readShopeeCatalogPage(auth, offset);
      saved += await upsertChannelListings(connection.id, page.listings.map(toPayload));
      if (page.nextOffset === null) {
        await setCatalogState(connection.id, { offset: 0, completed: true, errorCode: null });
        return { saved, completed: true, errorCode: null };
      }
      offset = page.nextOffset;
      await setCatalogState(connection.id, { offset, completed: false, errorCode: null });
    }
    return { saved, completed: false, errorCode: "time_budget_exceeded" };
  } catch (err) {
    const errorCode = err instanceof ChannelApiError ? err.code.toLowerCase() : "catalog_failed";
    await setCatalogState(connection.id, { offset, completed: false, errorCode }).catch(() => undefined);
    return { saved, completed: false, errorCode };
  }
}
