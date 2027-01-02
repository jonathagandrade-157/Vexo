import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R-1 — leitura do feed de catálogo contra um cliente falso que se comporta como o PostgREST do projeto:
 * devolve no máximo 1000 linhas por pedido (`max_rows` do supabase/config.toml) e recusa um `in (...)` grande demais
 * (na vida real, o endereço do pedido passa do limite). Confirma os achados: produtos 1001–2000 sumiam, fotos além de
 * 1000 sumiam, e qualquer erro virava catálogo vazio.
 */

const MAX_ROWS = 1000;
const MAX_IN_IDS = 100;

type Row = Record<string, unknown>;
interface FakeState {
  tables: Record<string, Row[]>;
  failOn: Set<string>;
  requests: { table: string; inSize: number; from: number; to: number }[];
}

const state: FakeState = { tables: {}, failOn: new Set(), requests: [] };

class FakeQuery implements PromiseLike<{ data: Row[] | null; error: { message: string } | null; count: number | null }> {
  private filters: ((row: Row) => boolean)[] = [];
  private inSize = 0;
  private rangeFrom = 0;
  private rangeTo = Number.POSITIVE_INFINITY;
  private head = false;
  private count = false;

  constructor(private table: string) {}

  select(_columns: string, options?: { count?: string; head?: boolean }) {
    this.head = Boolean(options?.head);
    this.count = options?.count === "exact";
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  in(column: string, values: unknown[]) {
    this.inSize = values.length;
    const set = new Set(values);
    this.filters.push((row) => set.has(row[column]));
    return this;
  }
  order() {
    return this;
  }
  range(from: number, to: number) {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }

  then<TResult1, TResult2 = never>(
    onfulfilled?: ((value: { data: Row[] | null; error: { message: string } | null; count: number | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected);
  }

  private run() {
    state.requests.push({ table: this.table, inSize: this.inSize, from: this.rangeFrom, to: this.rangeTo });
    if (state.failOn.has(this.table)) return { data: null, error: { message: "falha simulada" }, count: null };
    if (this.inSize > MAX_IN_IDS) return { data: null, error: { message: "URI too long" }, count: null };
    const matched = (state.tables[this.table] ?? []).filter((row) => this.filters.every((filter) => filter(row)));
    if (this.head) return { data: null, error: null, count: this.count ? matched.length : null };
    const end = Math.min(this.rangeTo, this.rangeFrom + MAX_ROWS - 1);
    return { data: matched.slice(this.rangeFrom, end + 1), error: null, count: null };
  }
}

const fakeClient = { from: (table: string) => new FakeQuery(table) };

vi.mock("@/lib/supabase/server", () => ({ createSupabasePublicClient: () => fakeClient }));
vi.mock("@/features/products/image-storage", () => ({ getProductImagePublicUrl: (path: string) => `https://cdn.test/${path}` }));
vi.mock("@/features/storefront/own-domain", () => ({ liveOwnDomain: async () => null }));
vi.mock("@/lib/env", () => ({ getPublicEnv: () => ({ NEXT_PUBLIC_SITE_URL: "https://site.test" }) }));

const TENANT = "tenant-1";

function seedProducts(total: number, photosPerProduct: number) {
  const products: Row[] = [];
  const images: Row[] = [];
  for (let index = 0; index < total; index += 1) {
    const id = `p${String(index).padStart(5, "0")}`;
    products.push({
      id,
      tenant_id: TENANT,
      status: "active",
      name: `Produto ${index}`,
      slug: `produto-${index}`,
      description: null,
      price: 10,
      promotional_price: null,
      sku: null,
      barcode: null,
      main_image: null,
      category: null,
      product_inventory: [],
      product_variants: [],
      product_options: [],
    });
    for (let photo = 0; photo < photosPerProduct; photo += 1) images.push({ tenant_id: TENANT, product_id: id, storage_path: `${id}/${photo}.jpg` });
  }
  state.tables.products = products;
  state.tables.product_images = images;
  state.tables.product_option_values = [];
}

beforeEach(() => {
  state.tables = {};
  state.failOn = new Set();
  state.requests = [];
});

describe("R-1: leitura do feed em lotes", () => {
  it("loja com 2500 produtos: a página 1 traz os 2000 (não para em 1000) e a página 2 traz os 500 restantes", async () => {
    seedProducts(2500, 1);
    const { loadCatalogFeedPage } = await import("@/features/catalog-feed/data");
    const first = await loadCatalogFeedPage(TENANT, "https://site.test/loja/x", 1);
    expect(first.totalProducts).toBe(2500);
    expect(first.pageCount).toBe(2);
    expect(first.items).toHaveLength(2000);
    expect(new Set(first.items.map((item) => item.id)).size).toBe(2000);
    expect(first.items.at(-1)!.id).toBe("p01999");
    const second = await loadCatalogFeedPage(TENANT, "https://site.test/loja/x", 2);
    expect(second.items).toHaveLength(500);
    expect(second.items[0]!.id).toBe("p02000");
  });

  it("mais de 1000 fotos: todas as fotos entram (ids em lotes pequenos, cada lote lido até o fim)", async () => {
    seedProducts(1200, 3); // 3600 fotos
    const { loadCatalogFeedPage } = await import("@/features/catalog-feed/data");
    const page = await loadCatalogFeedPage(TENANT, "https://site.test/loja/x", 1);
    expect(page.skipped).toEqual([]);
    expect(page.items).toHaveLength(1200);
    for (const item of page.items) {
      expect(item.imageLink).toBe(`https://cdn.test/${item.id}/0.jpg`);
      expect(item.additionalImageLinks).toEqual([`https://cdn.test/${item.id}/1.jpg`, `https://cdn.test/${item.id}/2.jpg`]);
    }
    expect(state.requests.filter((request) => request.inSize > MAX_IN_IDS)).toEqual([]);
  });

  it("lote com mais de 1000 fotos: lê a página seguinte do mesmo lote", async () => {
    seedProducts(100, 12); // um lote de 100 produtos com 1200 fotos
    const { loadCatalogFeedPage } = await import("@/features/catalog-feed/data");
    const page = await loadCatalogFeedPage(TENANT, "https://site.test/loja/x", 1);
    expect(page.items.every((item) => item.additionalImageLinks.length === 9)).toBe(true);
    expect(page.items.at(-1)!.imageLink).toBe("https://cdn.test/p00099/0.jpg");
  });
});

describe("R-1: erro de leitura não vira catálogo vazio", () => {
  for (const table of ["products", "product_images", "product_option_values"]) {
    it(`falha em ${table} lança CatalogFeedReadError`, async () => {
      seedProducts(3, 1);
      state.tables.products![0]!.product_variants = [{ id: "v1", sku: null, price: 10, promotional_price: null, option_value_ids: ["ov1"], barcode: null }];
      state.tables.products![0]!.product_options = [{ id: "o1" }];
      state.failOn.add(table);
      const { loadCatalogFeedPage, CatalogFeedReadError } = await import("@/features/catalog-feed/data");
      await expect(loadCatalogFeedPage(TENANT, "https://site.test/loja/x", 1)).rejects.toBeInstanceOf(CatalogFeedReadError);
    });
  }

  it("falha na contagem também lança (antes virava 0 produtos)", async () => {
    seedProducts(3, 1);
    const { countFeedProducts, CatalogFeedReadError } = await import("@/features/catalog-feed/data");
    state.failOn.add("products");
    await expect(countFeedProducts(TENANT)).rejects.toBeInstanceOf(CatalogFeedReadError);
  });

  it("o resumo do painel também lança (a tela mostra erro em vez de '0 produtos')", async () => {
    seedProducts(3, 1);
    state.failOn.add("products");
    const { summarizeCatalogFeed, CatalogFeedReadError } = await import("@/features/catalog-feed/data");
    await expect(summarizeCatalogFeed(TENANT, "https://site.test/loja/x")).rejects.toBeInstanceOf(CatalogFeedReadError);
  });
});
