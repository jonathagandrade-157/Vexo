import "server-only";

import { cache } from "react";

import { createSupabasePublicClient } from "@/lib/supabase/server";

import { cardAvailability, type CardStockRow } from "./card-availability";
import { pickRelatedProducts, RELATED_PRODUCTS_FETCH } from "./product-page";
import { likePattern, pageCountOf, searchNormalize, pageRange, singlePage, type ListingPageInfo } from "@/features/storefront/listing-page";
import type { SortOrder } from "@/features/storefront/listing-sort";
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
  /** JON-266 C — segunda foto do produto, só preenchida (por `withSecondImages`) nos modelos que a mostram ao passar o mouse. */
  second_image?: string | null;
  category: PublicCategory | null;
  /** JON-222 etapa 7 — o card oferece "Adicionar" só para produto simples disponível. */
  inStock: boolean;
  /** Produto com variantes ativas: o card leva a "Escolher opções" na página do produto. */
  hasVariants: boolean;
  /** Produto simples com 1 a 3 unidades: o card avisa "Últimas N" (ver card-availability.ts). */
  lastUnits?: number;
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

export interface StorefrontListing extends ListingPageInfo {
  products: PublicProductSummary[];
}

export interface StorefrontListingQuery {
  /** Já resolvida a partir do slug (lista de categorias ativas); `null` = categoria inexistente, lista vazia. */
  categoryId?: string | null;
  searchQuery?: string;
  sortOrder?: SortOrder;
  page?: number;
}

/**
 * JON-222 visual 4 (item D) — uma página da lista da vitrine, montada no
 * banco: categoria, busca por nome e ordem valem para o catálogo inteiro
 * antes do corte de 24, e o total é o real (contagem exata, não limitada
 * pelo teto de linhas da API). Preço = o que o comprador paga
 * (`effective_price`, coluna gerada na migration 20261225110000). Página
 * além da última mostra a última.
 */
export const getStorefrontListing = cache(
  async (tenantId: string, { categoryId, searchQuery, sortOrder = "recentes", page = 1 }: StorefrontListingQuery = {}): Promise<StorefrontListing> => {
    if (categoryId === null) return { products: [], ...singlePage(0) };
    const supabase = createSupabasePublicClient();
    const term = searchQuery?.trim();
    const fetchPage = (pageNumber: number) => {
      let request = supabase.from("products").select(LISTING_COLUMNS, { count: "exact" }).eq("tenant_id", tenantId).eq("status", "active");
      if (categoryId) request = request.eq("category_id", categoryId);
      // Sem diferença de acento nem de caixa: compara com o nome normalizado pelo banco (search_name).
      if (term) request = request.ilike("search_name", likePattern(searchNormalize(term)));
      if (sortOrder === "menor-preco") request = request.order("effective_price", { ascending: true });
      else if (sortOrder === "maior-preco") request = request.order("effective_price", { ascending: false });
      else if (sortOrder === "nome") request = request.order("name", { ascending: true });
      const [from, to] = pageRange(pageNumber);
      return request.order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to);
    };

    let current = Math.max(1, page);
    let { data, count, error } = await fetchPage(current);
    if (error?.code === "PGRST103" || (!error && (data ?? []).length === 0 && (count ?? 0) > 0)) {
      // Página além da última: o PostgREST recusa o intervalo; mostra a última página que existe.
      const head = await fetchPage(1);
      current = pageCountOf(head.count ?? 0);
      ({ data, count, error } = current === 1 ? head : await fetchPage(current));
    }
    if (error) throw new Error("Não foi possível carregar os produtos da loja.");
    const total = count ?? 0;
    return {
      products: ((data ?? []) as unknown as ListingRow[]).map(toSummary),
      total,
      page: Math.min(current, pageCountOf(total)),
      pageCount: pageCountOf(total),
    };
  },
);

export interface StorefrontCollection {
  /** `null` = produtos sem categoria ativa ("Mais produtos"). */
  category: PublicCategory | null;
  /** Até STOREFRONT_COLLECTION_LIMIT, os mais recentes. */
  products: PublicProductSummary[];
  /** Total real da coleção (contagem no banco), não o tamanho da fileira. */
  total: number;
}

export const STOREFRONT_COLLECTION_LIMIT = 8;

/**
 * JON-222 visual 4 (correção do item A) — coleções da página inicial da
 * Beleza montadas no banco, independentes da paginação: até 8 produtos por
 * categoria ativa, com contagem exata. Produtos sem categoria, ou de
 * categoria inativa, formam "Mais produtos". Coleções vazias não voltam.
 */
export const getStorefrontCollections = cache(
  async (tenantId: string, categories: PublicCategory[]): Promise<StorefrontCollection[]> => {
    const supabase = createSupabasePublicClient();
    const ids = categories.map((category) => category.id);
    const collection = (category: PublicCategory | null) => {
      let request = supabase.from("products").select(LISTING_COLUMNS, { count: "exact" }).eq("tenant_id", tenantId).eq("status", "active");
      if (category) request = request.eq("category_id", category.id);
      else if (ids.length) request = request.or(`category_id.is.null,category_id.not.in.(${ids.join(",")})`);
      return request.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(STOREFRONT_COLLECTION_LIMIT);
    };
    const groups = [...categories, null];
    const results = await Promise.all(groups.map(collection));
    const collections: StorefrontCollection[] = [];
    results.forEach(({ data, count, error }, index) => {
      if (error) throw new Error("Não foi possível carregar as coleções da loja.");
      const total = count ?? 0;
      if (total > 0) collections.push({ category: groups[index]!, products: ((data ?? []) as unknown as ListingRow[]).map(toSummary), total });
    });
    return collections;
  },
);

/** Há ao menos um produto ativo em promoção? (link "Promoções" do cabeçalho nas páginas fora da inicial.) */
export const hasStorefrontPromotions = cache(async (tenantId: string): Promise<boolean> => {
  const { data, error } = await createSupabasePublicClient()
    .from("products")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .not("promotional_price", "is", null)
    .limit(1);
  if (error) return true; // na dúvida, o link fica (a página inicial decide de novo com a própria lista)
  return (data ?? []).length > 0;
});

/** Produtos em promoção para a seção de ofertas da página inicial: os mais recentes, numa consulta limitada. */
export const STOREFRONT_PROMOTIONS_LIMIT = 24;
export const getStorefrontPromotions = cache(async (tenantId: string): Promise<PublicProductSummary[]> => {
  const supabase = createSupabasePublicClient();
  const { data } = await supabase
    .from("products")
    .select(LISTING_COLUMNS)
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .not("promotional_price", "is", null)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(STOREFRONT_PROMOTIONS_LIMIT);
  return ((data ?? []) as unknown as ListingRow[]).map(toSummary);
});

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
 * detalhe (nunca na grade/listagem — `getStorefrontListing` continua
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

/**
 * JON-266 parte C — segunda foto dos cartões de Moda e Editorial (ao passar o
 * mouse). UMA consulta por página de listagem (nunca uma por cartão): a
 * primeira foto da galeria que não é a capa. Produto sem segunda foto fica sem
 * `second_image` e o cartão segue como era. A RLS pública de `product_images`
 * é a mesma da galeria do produto (só produto ativo de loja disponível).
 */
export async function withSecondImages(tenantId: string, products: PublicProductSummary[]): Promise<PublicProductSummary[]> {
  const ids = [...new Set(products.map((product) => product.id))];
  if (ids.length === 0) return products;
  const { data } = await createSupabasePublicClient()
    .from("product_images")
    .select("product_id, storage_path")
    .eq("tenant_id", tenantId)
    .in("product_id", ids)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  const secondByProduct = new Map<string, string>();
  const cover = new Map(products.map((product) => [product.id, product.main_image]));
  for (const row of (data ?? []) as { product_id: string; storage_path: string }[]) {
    if (secondByProduct.has(row.product_id) || row.storage_path === cover.get(row.product_id)) continue;
    secondByProduct.set(row.product_id, row.storage_path);
  }
  return products.map((product) => (secondByProduct.has(product.id) ? { ...product, second_image: secondByProduct.get(product.id)! } : product));
}

export interface SearchSuggestion {
  name: string;
  slug: string;
  price: number;
  image: string | null;
  category: string | null;
}

export const SUGGESTION_MIN_LENGTH = 2;
export const SUGGESTION_MAX_LENGTH = 60;
export const SUGGESTION_LIMIT = 6;

/**
 * JON-266 C (Tecnologia) — sugestões da busca: até 6 produtos ativos cujo nome contém o termo (mesma comparação sem
 * acento nem caixa da listagem). Só dado que já é público na vitrine; termo curto demais ou longo demais devolve vazio
 * sem consultar o banco.
 */
export async function getStorefrontSearchSuggestions(tenantId: string, rawTerm: string): Promise<SearchSuggestion[]> {
  const term = rawTerm.trim();
  if (term.length < SUGGESTION_MIN_LENGTH || term.length > SUGGESTION_MAX_LENGTH) return [];
  const { data } = await createSupabasePublicClient()
    .from("products")
    .select("name, slug, price, promotional_price, main_image, category:categories(id, name, slug)")
    .eq("tenant_id", tenantId)
    .eq("status", "active")
    .ilike("search_name", likePattern(searchNormalize(term)))
    .order("created_at", { ascending: false })
    .limit(SUGGESTION_LIMIT);
  return ((data ?? []) as unknown as (Pick<PublicProductSummary, "name" | "slug" | "price" | "promotional_price" | "main_image"> & CategoryJoinRow)[]).map((row) => ({
    name: row.name,
    slug: row.slug,
    price: Number(row.promotional_price ?? row.price),
    image: row.main_image,
    category: firstCategory(row.category)?.name ?? null,
  }));
}
