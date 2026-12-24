import "server-only";

import { randomUUID } from "node:crypto";

import { buildProductGalleryImagePath, PRODUCT_IMAGE_BUCKET, PRODUCT_IMAGE_MAX_BYTES, sniffImageMime } from "@/features/products/image-storage";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { mapShopeeListingDraft, mapTikTokShopListingDraft, type ListingDraft } from "./listing-draft";
import { getConnectionById, type ConnectionRow } from "./repository";
import { getShopeeItemBaseInfo, getShopeeModelList } from "./shopee/api";
import { shopeeAuthProvider } from "./shopee/service";
import { getTikTokShopProduct } from "./tiktokshop/api";
import { tiktokShopAuthProvider } from "./tiktokshop/service";

/** Canais com importação de anúncio para a loja. */
export const IMPORTABLE_CHANNELS = ["shopee", "tiktokshop"] as const;
export type ImportableChannel = (typeof IMPORTABLE_CHANNELS)[number];

export function isImportableChannel(channel: string): channel is ImportableChannel {
  return (IMPORTABLE_CHANNELS as readonly string[]).includes(channel);
}

/** Lê o anúncio completo na API do canal. null = anúncio não existe mais. */
export async function fetchListingDraft(connection: ConnectionRow, itemId: string): Promise<ListingDraft | null> {
  if (connection.channel === "shopee") {
    if (!/^\d{1,20}$/.test(itemId)) return null;
    const auth = await shopeeAuthProvider(connection)();
    const [item] = await getShopeeItemBaseInfo(auth, [itemId]);
    if (!item) return null;
    const hasModel = typeof item === "object" && item !== null && (item as { has_model?: unknown }).has_model === true;
    const models = hasModel ? await getShopeeModelList(auth, itemId) : null;
    return mapShopeeListingDraft(item, models);
  }
  if (connection.channel === "tiktokshop") {
    const auth = await tiktokShopAuthProvider(connection)();
    const product = await getTikTokShopProduct(auth, itemId);
    return product ? mapTikTokShopListingDraft(product) : null;
  }
  return null;
}

// ------------------------------------------------------------------ imagens

/** CDNs oficiais de imagem dos canais. Qualquer outro endereço é ignorado. */
const IMAGE_HOST_SUFFIXES = [".susercontent.com", ".shopee.com.br", ".shopeemobile.com", ".ibyteimg.com", ".tiktokcdn.com", ".tiktokcdn-us.com"];

export function isAllowedImageUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return false;
  const host = url.hostname.toLowerCase();
  return IMAGE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

async function downloadImage(url: string, fetchImpl: typeof fetch): Promise<Uint8Array | null> {
  const res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(10_000), headers: { accept: "image/*" } });
  if (!res.ok || !res.body) return null;
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > PRODUCT_IMAGE_MAX_BYTES) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > PRODUCT_IMAGE_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Copia as imagens do anúncio para o Storage da loja (galeria do produto).
 * Só para produto recém-criado e ainda sem imagens. Falha de uma imagem não
 * desfaz a importação: devolve quantas entraram.
 */
export async function importListingImages(
  params: { tenantId: string; productId: string; urls: string[] },
  fetchImpl: typeof fetch = fetch,
): Promise<{ imported: number; skipped: number }> {
  const supabase = createSupabaseServiceRoleClient();
  const { count } = await supabase
    .from("product_images")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", params.tenantId)
    .eq("product_id", params.productId);
  if ((count ?? 0) > 0) return { imported: 0, skipped: params.urls.length };

  let imported = 0;
  for (const url of params.urls) {
    if (!isAllowedImageUrl(url)) continue;
    try {
      const bytes = await downloadImage(url, fetchImpl);
      const mime = bytes ? sniffImageMime(bytes) : null;
      if (!bytes || !mime) continue;
      const path = buildProductGalleryImagePath(params.tenantId, params.productId, randomUUID(), mime);
      const upload = await supabase.storage.from(PRODUCT_IMAGE_BUCKET).upload(path, bytes, { contentType: mime, upsert: false });
      if (upload.error) continue;
      const { error } = await supabase
        .from("product_images")
        .insert({ tenant_id: params.tenantId, product_id: params.productId, storage_path: path, sort_order: imported });
      if (error) {
        await supabase.storage.from(PRODUCT_IMAGE_BUCKET).remove([path]);
        continue;
      }
      imported += 1;
    } catch {
      // imagem indisponível: segue para a próxima
    }
  }
  return { imported, skipped: params.urls.length - imported };
}

// ------------------------------------------------- adesão aos anúncios novos

export function isListingAutoImportEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.SALES_CHANNEL_LISTING_IMPORT === "enabled";
}

export interface AutoImportDeps {
  candidates: (limit: number) => Promise<{ connection_id: string; channel: string; external_item_id: string }[]>;
  connection: (id: string) => Promise<ConnectionRow | null>;
  draft: (connection: ConnectionRow, itemId: string) => Promise<ListingDraft | null>;
  importListing: (connectionId: string, itemId: string, draft: ListingDraft) => Promise<{ action: string; product_id?: string }>;
  images: (tenantId: string, productId: string, urls: string[]) => Promise<unknown>;
}

function defaultAutoImportDeps(): AutoImportDeps {
  const supabase = createSupabaseServiceRoleClient();
  return {
    candidates: async (limit) => {
      const { data, error } = await supabase.rpc("sales_channel_auto_import_candidates", { p_limit: limit });
      if (error) throw new Error(`auto_import_candidates: ${error.message}`);
      return (data ?? []) as { connection_id: string; channel: string; external_item_id: string }[];
    },
    connection: getConnectionById,
    draft: fetchListingDraft,
    importListing: async (connectionId, itemId, draft) => {
      const { data, error } = await supabase.rpc("sales_channel_auto_import_listing", {
        p_connection_id: connectionId,
        p_item: itemId,
        p_draft: draft,
      });
      if (error) throw new Error(`auto_import_listing: ${error.code ?? "error"}`);
      return data as { action: string; product_id?: string };
    },
    images: (tenantId, productId, urls) => importListingImages({ tenantId, productId, urls }),
  };
}

/** Publica na loja os anúncios novos das lojas com a adesão ligada (cron). */
export async function runListingAutoImport(
  deadline: number,
  deps: AutoImportDeps = defaultAutoImportDeps(),
): Promise<{ checked: number; created: number; linked: number; review: number; failed: number }> {
  const result = { checked: 0, created: 0, linked: 0, review: 0, failed: 0 };
  const candidates = await deps.candidates(10);
  const connections = new Map<string, ConnectionRow | null>();
  for (const candidate of candidates) {
    if (Date.now() > deadline - 5_000) break;
    if (!isImportableChannel(candidate.channel)) continue;
    result.checked += 1;
    try {
      if (!connections.has(candidate.connection_id)) connections.set(candidate.connection_id, await deps.connection(candidate.connection_id));
      const connection = connections.get(candidate.connection_id);
      if (!connection || connection.status !== "connected") continue;
      const draft = await deps.draft(connection, candidate.external_item_id);
      if (!draft) {
        result.failed += 1;
        continue;
      }
      const plan = await deps.importListing(connection.id, candidate.external_item_id, draft);
      if (plan.action === "create") {
        result.created += 1;
        if (plan.product_id && draft.images.length > 0) await deps.images(connection.tenant_id, plan.product_id, draft.images);
      } else if (plan.action === "review") result.review += 1;
      else result.linked += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}
