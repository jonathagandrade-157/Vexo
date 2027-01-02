import { NextResponse, type NextRequest } from "next/server";

import { CatalogFeedReadError, feedStoreBaseUrl, isCatalogFeedEnabled, loadCatalogFeedPage, type CatalogFeedPage } from "@/features/catalog-feed/data";
import { parseFeedPage, renderFeedXml } from "@/features/catalog-feed/feed";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";

/**
 * K3 — feed de catálogo da loja (`/loja/<loja>/catalogo.xml`, e `/catalogo.xml` no domínio próprio) para o Google
 * Merchant Center e o Catálogo da Meta. RSS 2.0 com `g:`. Só dado público (produto ativo, foto, preço, disponibilidade):
 * o mesmo que qualquer visitante já vê na vitrine.
 *
 * Responde 404 (igual ao de uma loja que não existe) quando a loja não está publicada ou quando o plano dela não inclui o
 * recurso, para não revelar nada. Cache de 1 h na borda: o Google busca de tempos em tempos e o arquivo pode ser grande.
 * Lojas com mais de 2000 produtos têm mais de um arquivo: `?pagina=2`, `?pagina=3`...
 *
 * Se alguma leitura falhar, responde 503 sem cache (o Google e a Meta tentam de novo depois e mantêm os produtos que já
 * tinham). Nunca um arquivo vazio com 200: isso tiraria todos os produtos da loja do ar e ficaria 1 h guardado na borda.
 */
const TEMPORARILY_UNAVAILABLE = () =>
  new NextResponse("Catálogo indisponível no momento. Tente de novo em alguns minutos.", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "300" },
  });
const NOT_AVAILABLE = () => new NextResponse("Catálogo indisponível.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const resolution = await resolveStorefrontTenant(slug);
  if (resolution.status !== "ready") return NOT_AVAILABLE();
  const { tenant } = resolution;
  if (!(await isCatalogFeedEnabled(tenant.id))) return NOT_AVAILABLE();

  const baseUrl = await feedStoreBaseUrl(tenant.id, tenant.slug);
  let feed: CatalogFeedPage;
  try {
    feed = await loadCatalogFeedPage(tenant.id, baseUrl, parseFeedPage(request.nextUrl.searchParams.get("pagina")));
  } catch (error) {
    if (error instanceof CatalogFeedReadError) return TEMPORARILY_UNAVAILABLE();
    throw error;
  }
  const xml = renderFeedXml({
    storeName: tenant.name,
    storeUrl: baseUrl,
    description: tenant.description?.trim() || `Catálogo de ${tenant.name}`,
    items: feed.items,
  });

  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600, stale-while-revalidate=600",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
    },
  });
}
