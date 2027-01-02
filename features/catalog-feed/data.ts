import "server-only";

import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { liveOwnDomain } from "@/features/storefront/own-domain";
import { getPublicEnv } from "@/lib/env";
import { createSupabasePublicClient } from "@/lib/supabase/server";

import {
  buildFeedItems,
  FEED_PAGE_SIZE,
  feedPageCount,
  type FeedBuildResult,
  type FeedInventoryRow,
  type FeedProductRow,
  type FeedVariantRow,
} from "./feed";

/** Chave do recurso de plano que liga o feed (rascunho `supabase/migrations/20270102131000_catalog_feed.sql`). */
export const CATALOG_FEED_FEATURE = "catalog_feed";

const FEED_COLUMNS =
  "id, name, slug, description, price, promotional_price, sku, barcode, main_image, category:categories(name), product_inventory(stock_quantity, variant_id), product_variants(id, sku, price, promotional_price, option_value_ids, barcode), product_options(id)";

interface FeedRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  price: number;
  promotional_price: number | null;
  sku: string | null;
  barcode: string | null;
  main_image: string | null;
  category: { name: string } | { name: string }[] | null;
  product_inventory: FeedInventoryRow | FeedInventoryRow[] | null;
  product_variants: FeedVariantRow[] | null;
  product_options: { id: string }[] | null;
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * A loja tem o recurso ligado no plano? A leitura do plano de uma loja exige sessão de membro, e o feed é público: por isso
 * a pergunta vai para `catalog_feed_enabled` (função fechada, só responde sobre esta chave, rascunho SQL da janela). Sem o
 * rascunho aplicado a função não existe e a resposta é "não": o feed simplesmente não sai (fail-closed), sem quebrar nada.
 */
export async function isCatalogFeedEnabled(tenantId: string): Promise<boolean> {
  const { data, error } = await createSupabasePublicClient().rpc("catalog_feed_enabled", { p_tenant_id: tenantId });
  return !error && data === true;
}

/** Endereço público da loja: o domínio próprio no ar, se houver; senão o da plataforma com `/loja/<loja>`. Sem barra final. */
export async function feedStoreBaseUrl(tenantId: string, slug: string): Promise<string> {
  const domain = await liveOwnDomain(tenantId);
  if (domain) return `https://${domain}`;
  return `${getPublicEnv().NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "")}/loja/${encodeURIComponent(slug)}`;
}

export async function countFeedProducts(tenantId: string): Promise<number> {
  const { count } = await createSupabasePublicClient()
    .from("products")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .eq("status", "active");
  return count ?? 0;
}

async function readPage(tenantId: string, page: number): Promise<FeedProductRow[]> {
  const supabase = createSupabasePublicClient();
  const from = (page - 1) * FEED_PAGE_SIZE;
  const { data } = await supabase
    .from("products")
    .select(FEED_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .range(from, from + FEED_PAGE_SIZE - 1);
  const rows = (data ?? []) as unknown as FeedRow[];
  if (rows.length === 0) return [];

  const productIds = rows.map((row) => row.id);
  const { data: imageRows } = await supabase
    .from("product_images")
    .select("product_id, storage_path")
    .eq("tenant_id", tenantId)
    .in("product_id", productIds)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  const images = new Map<string, string[]>();
  for (const image of (imageRows ?? []) as { product_id: string; storage_path: string }[]) {
    images.set(image.product_id, [...(images.get(image.product_id) ?? []), image.storage_path]);
  }

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    price: Number(row.price),
    promotional_price: row.promotional_price === null ? null : Number(row.promotional_price),
    sku: row.sku,
    barcode: row.barcode,
    main_image: row.main_image,
    categoryName: asArray(row.category)[0]?.name ?? null,
    inventory: asArray(row.product_inventory),
    variants: (row.product_variants ?? []).map((variant) => ({
      ...variant,
      price: Number(variant.price),
      promotional_price: variant.promotional_price === null ? null : Number(variant.promotional_price),
    })),
    hasOptions: asArray(row.product_options).length > 0,
    imagePaths: images.get(row.id) ?? [],
  }));
}

async function optionValueLabels(tenantId: string, products: FeedProductRow[]): Promise<Map<string, string>> {
  const labels = new Map<string, string>();
  const ids = [...new Set(products.flatMap((product) => product.variants.flatMap((variant) => variant.option_value_ids)))];
  if (ids.length === 0) return labels;
  const { data } = await createSupabasePublicClient().from("product_option_values").select("id, value").eq("tenant_id", tenantId).in("id", ids);
  for (const row of (data ?? []) as { id: string; value: string }[]) labels.set(row.id, row.value);
  return labels;
}

export interface CatalogFeedPage extends FeedBuildResult {
  page: number;
  pageCount: number;
  totalProducts: number;
}

/** Uma página do feed (até `FEED_PAGE_SIZE` produtos), só com dado público. */
export async function loadCatalogFeedPage(tenantId: string, storeBaseUrl: string, page: number): Promise<CatalogFeedPage> {
  const [totalProducts, products] = await Promise.all([countFeedProducts(tenantId), readPage(tenantId, page)]);
  const built = buildFeedItems(products, {
    storeBaseUrl,
    imageUrl: getProductImagePublicUrl,
    optionValueLabels: await optionValueLabels(tenantId, products),
  });
  return { ...built, page, pageCount: feedPageCount(totalProducts), totalProducts };
}

export interface CatalogFeedSummary {
  /** Itens que vão para o feed (uma variante = um item). */
  items: number;
  /** Produtos ativos que ficaram de fora por falta de foto ou de preço. */
  pending: number;
  pageCount: number;
}

/** Contagem da tela do painel: percorre todas as páginas com a mesma regra do arquivo. */
export async function summarizeCatalogFeed(tenantId: string, storeBaseUrl: string): Promise<CatalogFeedSummary> {
  const first = await loadCatalogFeedPage(tenantId, storeBaseUrl, 1);
  let items = first.items.length;
  let pending = first.skipped.length;
  for (let page = 2; page <= first.pageCount; page += 1) {
    const next = await loadCatalogFeedPage(tenantId, storeBaseUrl, page);
    items += next.items.length;
    pending += next.skipped.length;
  }
  return { items, pending, pageCount: first.pageCount };
}
