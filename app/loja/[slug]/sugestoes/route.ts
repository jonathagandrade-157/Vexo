import { NextResponse, type NextRequest } from "next/server";

import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { getStorefrontSearchSuggestions } from "@/features/storefront/catalog";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";

/**
 * JON-266 C — sugestões da busca da vitrine (Tecnologia): `/loja/<loja>/sugestoes?q=...`. Só dado público, a mesma leitura
 * da listagem; loja que não está publicada responde vazio (igual a "nada encontrado"), sem revelar se ela existe.
 * Cache curto na borda: a mesma letra digitada por vários visitantes não volta ao banco.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const term = request.nextUrl.searchParams.get("q") ?? "";
  const headers = { "Cache-Control": "public, max-age=30, s-maxage=60, stale-while-revalidate=60", "X-Content-Type-Options": "nosniff" };

  const resolution = await resolveStorefrontTenant(slug);
  if (resolution.status !== "ready") return NextResponse.json({ suggestions: [] }, { headers });

  const found = await getStorefrontSearchSuggestions(resolution.tenant.id, term);
  return NextResponse.json(
    {
      suggestions: found.map((item) => ({
        name: item.name,
        href: `/loja/${resolution.tenant.slug}/produto/${item.slug}`,
        price: item.price,
        image: item.image ? getProductImagePublicUrl(item.image) : null,
        category: item.category,
      })),
    },
    { headers },
  );
}
