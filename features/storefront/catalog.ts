import "server-only";

import { cache } from "react";

import { createSupabasePublicClient } from "@/lib/supabase/server";

import { cardAvailability, type CardStockRow } from "./card-availability";
import { pickRelatedProducts, RELATED_PRODUCTS_FETCH } from "./product-page";
import { pickSuggestions, RESULTS_SUGGESTIONS_FETCH } from "@/features/storefront/results-view";

export interface PublicCategory {
  id: string;
  name: string;
  slug: string;
}

export interface PublicProductSummary {
  id: string;
  name: string;
  slug: string;
  price: number;
  promotional_price: number | null;
  main_image: string | null;
  category: PublicCategory | null;
  /** JON-222 etapa 7 — o card oferece "Adicionar" só para produto simples disponível. */
  inStock: boolean;
  /** Produto com variantes ativas: o card leva a "Escolher opções" na página do produto. */
  hasVariants: boolean;
}

export interface PublicProduct extends Omit<PublicProductSummary, "hasVariants"> {
  description: string | null;
  /** D19.1.2 — `true` quando o produto não tem controle de estoque definido (D19.1.1 §8) OU tem estoque > 0; `false` só quando há uma linha em product_inventory com stock_quantity = 0. */
  inStock: boolean;
}

interface CategoryJoinRow {
  category: { id: string; name: string; slug: string } | { id: string; name: string; slug: string }[] | null;
}

function firstCategory(row: CategoryJoinRow["category"]): PublicCategory | null {
  const c = Array.isArray(row) ? row[0] : row;
  return c ? { id: c.id, name: c.name, slug: c.slug } : null;
}

/**
 * Categorias/produtos publicados do storefront (arquitetura §16 Etapa 7)
 * — sempre pela mesma RLS pública restrita a `anon` (migration
 * 20260817220026), nunca por tenant_id vindo do client: `tenantId` aqui
 * vem exclusivamente de `resolveStorefrontTenant(slug)`, resolvido a
 * partir da URL, não de parâmetro do formulário/query string.
 */
export const getStorefrontCategories = cache(
  async (tenantId: string): Promise<PublicCategory[]> => {
    const supabase = createSupabasePublicClient();
    const { data } = await supabase
      .from("categories")
      .select("id, name, slug")
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .order("sort_order", { ascending: true })
      .order("name", { ascending: true });
    return (data ?? []) as PublicCategory[];
  },
);

const LISTING_COLUMNS =
  "id, name, slug, price, promotional_price, main_image, category:categories(id, name, slug), product_inventory(stock_quantity, variant_id), product_variants(id), product_options(id)";

type ListingRow = Omit<PublicProductSummary, "category" | "inStock" | "hasVariants"> &
  CategoryJoinRow & { product_inventory: CardStockRow | CardStockRow[] | null; product_variants: { id: string }[] | null; product_options: { id: string }[] | null };

function toSummary({ product_inventory, product_variants, product_options, ...row }: ListingRow): PublicProductSummary {
  return { ...row, category: firstCategory(row.category), ...cardAvailability(product_inventory, product_variants, product_options) };
}

export const getStorefrontProducts = cache(
  async (tenantId: string, categorySlug?: string, searchQuery?: string): Promise<PublicProductSummary[]> => {
    const supabase = createSupabasePublicClient();
    const { data } = await supabase
      .from("products")
      .select(LISTING_COLUMNS)
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .order("created_at", { ascending: false });

    let products: PublicProductSummary[] = ((data ?? []) as unknown as ListingRow[]).map(toSummary);

    // Filtro por categoria em memória, não via PostgREST embedded filter
    // (`.eq("category.slug", ...)`) — esse filtro só funciona de forma
    // confiável com `!inner` no embed, e o catálogo de uma loja nesta
    // etapa é pequeno o bastante para isso não ser um problema real de
    // performance.
    if (categorySlug) products = products.filter((p) => p.category?.slug === categorySlug);

    // Busca por nome (Etapa 15 §8) — mesma justificativa do filtro de
    // categoria acima: em memória, sem novo índice/migration.
    const trimmedQuery = searchQuery?.trim().toLowerCase();
    if (trimmedQuery) products = products.filter((p) => p.name.toLowerCase().includes(trimmedQuery));

    return products;
  },
);

/**
 * JON-222 ordem visual 3 (item 2) — produtos da mesma categoria para a página do
 * produto, numa consulta só (mesmas colunas e mesma regra de disponibilidade da
 * vitrine, sem N+1). Traz alguns a mais porque os esgotados e o próprio produto
 * saem depois, em `pickRelatedProducts`.
 */
export const getStorefrontRelatedProducts = cache(
  async (tenantId: string, categoryId: string, productId: string): Promise<PublicProductSummary[]> => {
    const supabase = createSupabasePublicClient();
    const { data } = await supabase
      .from("products")
      .select(LISTING_COLUMNS)
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .eq("category_id", categoryId)
      .neq("id", productId)
      .order("created_at", { ascending: false })
      .limit(RELATED_PRODUCTS_FETCH);
    return pickRelatedProducts(((data ?? []) as unknown as ListingRow[]).map(toSummary), productId);
  },
);

/**
 * JON-222 visual 4 — "Veja também" quando a busca ou a categoria não tem
 * resultado: os mais recentes da loja, numa consulta limitada; os esgotados
 * saem em `pickSuggestions`.
 */
export const getStorefrontSuggestedProducts = cache(async (tenantId: string): Promise<PublicProductSummary[]> => {
  const supabase = createSupabasePublicClient();
  const { data } = await supabase
    .from("products")
    .select(LISTING_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(RESULTS_SUGGESTIONS_FETCH);
  return pickSuggestions(((data ?? []) as unknown as ListingRow[]).map(toSummary));
});

interface StockJoinRow {
  product_inventory: { stock_quantity: number } | { stock_quantity: number }[] | null;
}

function isInStock(row: StockJoinRow["product_inventory"]): boolean {
  const inv = Array.isArray(row) ? row[0] : row;
  // Ausência de linha = "não controlado" (D19.1.1 §8) → sempre disponível.
  if (!inv) return true;
  return inv.stock_quantity > 0;
}

export const getStorefrontProduct = cache(
  async (tenantId: string, productSlug: string): Promise<PublicProduct | null> => {
    const supabase = createSupabasePublicClient();
    const { data } = await supabase
      .from("products")
      .select(
        "id, name, slug, description, price, promotional_price, main_image, category:categories(id, name, slug), product_inventory(stock_quantity)",
      )
      .eq("tenant_id", tenantId)
      .eq("slug", productSlug)
      .eq("status", "active")
      .maybeSingle();

    if (!data) return null;
    const row = data as unknown as PublicProduct & CategoryJoinRow & StockJoinRow;
    return { ...row, category: firstCategory(row.category), inStock: isInStock(row.product_inventory) };
  },
);

export interface PublicProductImage {
  id: string;
  path: string;
}

/**
 * D13.1 — galeria pública de UM produto, buscada só na página de
 * detalhe (nunca na grade/listagem — `getStorefrontProducts` continua
 * só com `main_image`, sem N+1 de galeria por card). RLS pública de
 * `product_images` (migration 20260817220096) já exige produto
 * `status='active'` de um tenant não suspenso/excluído, mesmo critério
 * de `getStorefrontProduct` — chamar isto para um produto que não
 * passaria nesse filtro simplesmente retorna `[]`.
 */
export const getStorefrontProductImages = cache(
  async (tenantId: string, productId: string): Promise<PublicProductImage[]> => {
    const supabase = createSupabasePublicClient();
    const { data } = await supabase
      .from("product_images")
      .select("id, storage_path")
      .eq("tenant_id", tenantId)
      .eq("product_id", productId)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true });

    return ((data ?? []) as { id: string; storage_path: string }[]).map((row) => ({ id: row.id, path: row.storage_path }));
  },
);
