import "server-only";

import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { liveOwnDomain } from "@/features/storefront/own-domain";
import { getPublicEnv } from "@/lib/env";
import { createSupabasePublicClient } from "@/lib/supabase/server";

import {
  buildFeedItems,
  FEED_ID_BATCH,
  FEED_PAGE_SIZE,
  FEED_READ_CHUNK,
  feedPageCount,
  type FeedBuildResult,
  type FeedInventoryRow,
  type FeedProductRow,
  type FeedVariantRow,
} from "./feed";

/** Chave do recurso de plano que liga o feed (rascunho `docs/drafts/catalog-feed.sql`). */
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

/**
 * Uma leitura do feed falhou (banco fora, tempo esgotado, permissão). Quem chama responde "indisponível agora", nunca um
 * catálogo vazio: um arquivo vazio com 200 faria o Google e a Meta tirarem todos os produtos do ar e ficaria 1 h no cache.
 */
export class CatalogFeedReadError extends Error {
  constructor(step: string) {
    super(`Leitura do catálogo falhou: ${step}.`);
    this.name = "CatalogFeedReadError";
  }
}

type PublicClient = ReturnType<typeof createSupabasePublicClient>;

export async function countFeedProducts(tenantId: string, supabase: PublicClient = createSupabasePublicClient()): Promise<number> {
  const { count, error } = await supabase
    .from("products")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .eq("status", "active");
  if (error || count === null) throw new CatalogFeedReadError("contagem de produtos");
  return count;
}

function batches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size));
  return out;
}

/** Fotos dos produtos, na ordem da galeria: ids em lotes e cada lote lido até a última página (mais de 1000 fotos por lote cabe). */
async function readImages(supabase: PublicClient, tenantId: string, productIds: string[]): Promise<Map<string, string[]>> {
  const images = new Map<string, string[]>();
  for (const ids of batches(productIds, FEED_ID_BATCH)) {
    for (let from = 0; ; from += FEED_READ_CHUNK) {
      const { data, error } = await supabase
        .from("product_images")
        .select("id, product_id, storage_path")
        .eq("tenant_id", tenantId)
        .in("product_id", ids)
        .order("product_id", { ascending: true })
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + FEED_READ_CHUNK - 1);
      if (error) throw new CatalogFeedReadError("fotos");
      const rows = (data ?? []) as { product_id: string; storage_path: string }[];
      for (const image of rows) images.set(image.product_id, [...(images.get(image.product_id) ?? []), image.storage_path]);
      if (rows.length < FEED_READ_CHUNK) break;
    }
  }
  return images;
}

async function readPage(tenantId: string, page: number, supabase: PublicClient): Promise<FeedProductRow[]> {
  const rows: FeedRow[] = [];
  const pageStart = (page - 1) * FEED_PAGE_SIZE;
  // Um arquivo tem até FEED_PAGE_SIZE produtos, mas o banco devolve no máximo FEED_READ_CHUNK por pedido: lê em pedaços.
  for (let from = pageStart; from < pageStart + FEED_PAGE_SIZE; from += FEED_READ_CHUNK) {
    const to = Math.min(from + FEED_READ_CHUNK, pageStart + FEED_PAGE_SIZE) - 1;
    const { data, error } = await supabase
      .from("products")
      .select(FEED_COLUMNS)
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    if (error) throw new CatalogFeedReadError("produtos");
    const chunk = (data ?? []) as unknown as FeedRow[];
    rows.push(...chunk);
    if (chunk.length < to - from + 1) break;
  }
  if (rows.length === 0) return [];

  const images = await readImages(supabase, tenantId, rows.map((row) => row.id));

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

interface OptionValueInfo {
  labels: Map<string, string>;
  optionNames: Map<string, string>;
}

/** Texto de cada valor de opção ("P", "Azul") e o nome da opção dele ("Tamanho", "Cor"), em lotes de ids. */
async function optionValueInfo(tenantId: string, products: FeedProductRow[], supabase: PublicClient): Promise<OptionValueInfo> {
  const labels = new Map<string, string>();
  const optionNames = new Map<string, string>();
  const ids = [...new Set(products.flatMap((product) => product.variants.flatMap((variant) => variant.option_value_ids)))];
  for (const batch of batches(ids, FEED_ID_BATCH)) {
    const { data, error } = await supabase
      .from("product_option_values")
      .select("id, value, option:product_options(name)")
      .eq("tenant_id", tenantId)
      .in("id", batch);
    if (error) throw new CatalogFeedReadError("opções das variações");
    for (const row of (data ?? []) as unknown as { id: string; value: string; option: { name: string } | { name: string }[] | null }[]) {
      labels.set(row.id, row.value);
      const optionName = asArray(row.option)[0]?.name;
      if (optionName) optionNames.set(row.id, optionName);
    }
  }
  return { labels, optionNames };
}

export interface CatalogFeedPage extends FeedBuildResult {
  page: number;
  pageCount: number;
  totalProducts: number;
}

/** Uma página do feed (até `FEED_PAGE_SIZE` produtos), só com dado público. Qualquer leitura que falhe lança `CatalogFeedReadError`. */
export async function loadCatalogFeedPage(
  tenantId: string,
  storeBaseUrl: string,
  page: number,
  supabase: PublicClient = createSupabasePublicClient(),
): Promise<CatalogFeedPage> {
  const [totalProducts, products] = await Promise.all([countFeedProducts(tenantId, supabase), readPage(tenantId, page, supabase)]);
  const options = await optionValueInfo(tenantId, products, supabase);
  const built = buildFeedItems(products, {
    storeBaseUrl,
    imageUrl: getProductImagePublicUrl,
    optionValueLabels: options.labels,
    optionValueOptionNames: options.optionNames,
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
export async function summarizeCatalogFeed(
  tenantId: string,
  storeBaseUrl: string,
  supabase: PublicClient = createSupabasePublicClient(),
): Promise<CatalogFeedSummary> {
  const first = await loadCatalogFeedPage(tenantId, storeBaseUrl, 1, supabase);
  let items = first.items.length;
  let pending = first.skipped.length;
  for (let page = 2; page <= first.pageCount; page += 1) {
    const next = await loadCatalogFeedPage(tenantId, storeBaseUrl, page, supabase);
    items += next.items.length;
    pending += next.skipped.length;
  }
  return { items, pending, pageCount: first.pageCount };
}
