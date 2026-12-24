import "server-only";

import { getCatalogCursor, setCatalogCursor, setCatalogState, upsertChannelListings, type ConnectionRow, type ListingPayload } from "../repository";
import { ChannelApiError } from "../types";
import { getTikTokShopProduct, searchTikTokShopProducts, type TikTokShopAuth } from "./api";
import { mapTikTokShopListings, type TikTokShopListing } from "./mapper";
import { tiktokShopAuthProvider } from "./service";

function toPayload(listing: TikTokShopListing): ListingPayload {
  return {
    external_item_id: listing.externalItemId,
    external_variation_id: listing.externalVariationId,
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

function skuCount(raw: unknown): number {
  const skus = raw && typeof raw === "object" ? (raw as { skus?: unknown }).skus : null;
  return Array.isArray(skus) ? skus.length : 0;
}

/**
 * Lê uma página de produtos. A busca não traz os nomes das variações; só
 * produtos com mais de um SKU são relidos (Get Product) para o rótulo.
 */
export async function readTikTokShopCatalogPage(
  auth: TikTokShopAuth,
  pageToken: string | null,
): Promise<{ listings: TikTokShopListing[]; nextPageToken: string | null }> {
  const page = await searchTikTokShopProducts(auth, pageToken);
  const listings: TikTokShopListing[] = [];
  for (const raw of page.products) {
    const productId = raw && typeof raw === "object" ? String((raw as { id?: unknown }).id ?? "") : "";
    const detail = skuCount(raw) > 1 && productId ? await getTikTokShopProduct(auth, productId) : null;
    try {
      listings.push(...mapTikTokShopListings(raw, detail));
    } catch {
      // Produto fora do formato documentado: ignorado nesta leitura.
    }
  }
  return { listings, nextPageToken: page.nextPageToken };
}

/**
 * Leitura do catálogo até `deadline`, com retomada pelo page_token guardado
 * na conexão. Somente leitura: nada é alterado no TikTok Shop.
 */
export async function syncTikTokShopCatalog(
  connection: ConnectionRow,
  deadline: number,
): Promise<{ saved: number; completed: boolean; errorCode: string | null }> {
  const getAuth = tiktokShopAuthProvider(connection);
  let cursor = await getCatalogCursor(connection.id);
  let saved = 0;
  try {
    while (Date.now() < deadline) {
      const auth = await getAuth();
      const page = await readTikTokShopCatalogPage(auth, cursor);
      saved += await upsertChannelListings(connection.id, page.listings.map(toPayload));
      cursor = page.nextPageToken;
      await setCatalogCursor(connection.id, cursor);
      if (cursor === null) {
        await setCatalogState(connection.id, { offset: 0, completed: true, errorCode: null });
        return { saved, completed: true, errorCode: null };
      }
      await setCatalogState(connection.id, { offset: 0, completed: false, errorCode: null });
    }
    return { saved, completed: false, errorCode: "time_budget_exceeded" };
  } catch (err) {
    const errorCode = err instanceof ChannelApiError ? err.code.toLowerCase() : "catalog_failed";
    await setCatalogState(connection.id, { offset: 0, completed: false, errorCode }).catch(() => undefined);
    return { saved, completed: false, errorCode };
  }
}
