import { NextResponse, type NextRequest } from "next/server";

import { resumeNoticeFor } from "@/features/abandoned-carts/core";
import { isAbandonedCartRecoveryEnabled, toRecord, verifyCartLink } from "@/features/abandoned-carts/data";
import { rebuildCart } from "@/features/abandoned-carts/resume";
import { getCartCookieName } from "@/features/cart/cart-cookie-name";
import { isOwnDomainRequest } from "@/features/storefront/own-domain";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * K5 — link de retomada (`/loja/<loja>/retomar?c=<id>&t=<assinatura>`, 7 dias). Nunca mostra dado de ninguém: valida a
 * assinatura (loja + carrinho + finalidade + validade), refaz um carrinho NOVO com o preço e o estoque de hoje, guarda o cookie
 * de quem abriu e leva ao carrinho com um aviso. Qualquer falha (assinatura, prazo, plano, carrinho já virou pedido) termina no
 * mesmo lugar: o carrinho da loja, com um aviso. O destino é sempre montado a partir do slug da própria loja.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const resolution = await resolveStorefrontTenant(slug);
  const storeSlug = resolution.status === "ready" ? resolution.tenant.slug : slug;
  const customDomain = resolution.status === "ready" && (await isOwnDomainRequest(request.headers, storeSlug));
  const cartPath = customDomain ? "/carrinho" : `/loja/${encodeURIComponent(storeSlug)}/carrinho`;
  const go = (notice: string, cookie?: string) => {
    const response = new NextResponse(null, { status: 302, headers: { Location: `${cartPath}?retomada=${notice}` } });
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    response.headers.set("Referrer-Policy", "no-referrer");
    if (cookie) {
      response.cookies.set(getCartCookieName(storeSlug), cookie, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      });
    }
    return response;
  };

  if (resolution.status !== "ready") return go("invalid");
  const tenantId = resolution.tenant.id;
  const recordId = request.nextUrl.searchParams.get("c") ?? "";
  const token = request.nextUrl.searchParams.get("t");
  if (!UUID.test(recordId)) return go("invalid");

  const verdict = verifyCartLink("resume", tenantId, recordId, token);
  if (verdict === "expired") return go("expired");
  if (verdict !== "valid") return go("invalid");
  if (!(await isAbandonedCartRecoveryEnabled(tenantId))) return go("invalid");

  const { data } = await createSupabaseServiceRoleClient()
    .from("abandoned_carts")
    .select("id, created_at, updated_at, contact_email, contact_phone, total, items, step, reminded_at, order_id, ordered_at")
    .eq("tenant_id", tenantId)
    .eq("id", recordId)
    .maybeSingle();
  if (!data) return go("invalid");
  const record = toRecord(data);
  if (record.orderId) return go("ordered");

  const rebuilt = await rebuildCart(tenantId, record.items);
  // O registro passa a apontar para o carrinho refeito: quando ESTE carrinho virar pedido, a linha é baixada e conta como recuperada.
  if (rebuilt.credentials) {
    await createSupabaseServiceRoleClient().from("abandoned_carts").update({ cart_id: rebuilt.credentials.cartId }).eq("tenant_id", tenantId).eq("id", recordId).is("order_id", null);
  }
  return go(resumeNoticeFor(rebuilt.plan), rebuilt.cookieValue ?? undefined);
}
