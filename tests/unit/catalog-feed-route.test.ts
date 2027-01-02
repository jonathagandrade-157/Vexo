import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * R-1 — `/catalogo.xml`: quando a leitura falha, responde 503 sem cache. Antes, o erro virava um arquivo vazio com 200 e
 * cache de 1 h na borda: o Google e a Meta tirariam do ar todos os produtos da loja.
 */

const loadPage = vi.fn();

vi.mock("@/features/storefront/resolve-tenant", () => ({
  resolveStorefrontTenant: async () => ({ status: "ready", tenant: { id: "t1", slug: "loja", name: "Loja", description: null } }),
}));
vi.mock("@/features/catalog-feed/data", async () => {
  class CatalogFeedReadError extends Error {}
  return {
    CatalogFeedReadError,
    isCatalogFeedEnabled: async () => true,
    feedStoreBaseUrl: async () => "https://site.test/loja/loja",
    loadCatalogFeedPage: (...args: unknown[]) => loadPage(...args),
  };
});

const request = () => new NextRequest("https://site.test/loja/loja/catalogo.xml");

beforeEach(() => {
  loadPage.mockReset();
});

describe("R-1: /catalogo.xml com falha de leitura", () => {
  it("responde 503, sem cache e sem XML", async () => {
    const { CatalogFeedReadError } = await import("@/features/catalog-feed/data");
    loadPage.mockImplementation(async () => {
      throw new CatalogFeedReadError("produtos");
    });
    const { GET } = await import("@/app/loja/[slug]/catalogo.xml/route");
    const response = await GET(request(), { params: Promise.resolve({ slug: "loja" }) });
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain("<rss");
  });

  it("leitura boa continua 200 com cache", async () => {
    loadPage.mockResolvedValue({ items: [], skipped: [], page: 1, pageCount: 1, totalProducts: 0 });
    const { GET } = await import("@/app/loja/[slug]/catalogo.xml/route");
    const response = await GET(request(), { params: Promise.resolve({ slug: "loja" }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("s-maxage=3600");
  });

  it("erro que não é de leitura não é engolido", async () => {
    loadPage.mockImplementation(async () => {
      throw new TypeError("bug");
    });
    const { GET } = await import("@/app/loja/[slug]/catalogo.xml/route");
    await expect(GET(request(), { params: Promise.resolve({ slug: "loja" }) })).rejects.toBeInstanceOf(TypeError);
  });
});
