import { NextResponse, type NextRequest } from "next/server";

import { couponLinkTargetPath, parseCouponLinkTarget, PENDING_COUPON_MAX_AGE_SECONDS, pendingCouponCookieName, readPendingCouponCode } from "@/features/coupons/coupon-link";
import { isReservedDomain } from "@/features/settings/domain-schema";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { resolveTenantByHost } from "@/features/storefront/resolve-tenant-by-host";
import { normalizeHost } from "@/lib/security/host-normalization";

/** O pedido chegou pelo domínio próprio desta loja (o proxy reescreveu "/cupom/X" para cá). */
async function onOwnDomain(request: NextRequest, storeSlug: string): Promise<boolean> {
  // Atrás do proxy de reescrita (e da Vercel) o host original do comprador vem em x-forwarded-host.
  // Só decide o formato do caminho: o host ainda precisa ser um domínio ativo desta mesma loja.
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0] ?? null;
  const host = normalizeHost(forwarded ?? request.headers.get("host"));
  if (!host || isReservedDomain(host)) return false;
  const resolution = await resolveTenantByHost(host);
  return resolution.status === "ready" && resolution.slug === storeSlug;
}

/**
 * JON-222 Vendas 1 — link que aplica o cupom (`/loja/<loja>/cupom/<CÓDIGO>`).
 *
 * Um GET simples (robôs e prévias de link abrem a URL) não grava nada no
 * banco nem gasta tentativa de cupom: só guarda o código num cookie httpOnly
 * daquela loja e leva ao destino. A aplicação acontece numa ação de servidor,
 * quando um produto entra no carrinho (features/coupons/pending-coupon.ts).
 * O destino é montado a partir de um slug validado: nunca sai da loja.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string; code: string }> }) {
  const { slug, code: rawCode } = await params;
  const resolution = await resolveStorefrontTenant(slug);
  const storeSlug = resolution.status === "ready" ? resolution.tenant.slug : slug;
  const target = resolution.status === "ready" ? parseCouponLinkTarget(request.nextUrl.searchParams) : ({ kind: "home" } as const);

  // Location relativo: o cookie acima vale para o host em que o link foi
  // aberto (domínio próprio da loja, prévia ou local), e o destino fica nele.
  // Montar uma URL absoluta a partir de request.url pode trocar o host.
  const customDomain = resolution.status === "ready" && (await onOwnDomain(request, storeSlug));
  // Location relativo: o navegador fica no mesmo host (domínio próprio ou o da VEXO), onde o cookie foi gravado.
  const response = new NextResponse(null, { status: 302, headers: { Location: couponLinkTargetPath(storeSlug, target, { customDomain }) } });
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  response.headers.set("Referrer-Policy", "no-referrer");

  let decoded: string | null = null;
  try {
    decoded = decodeURIComponent(rawCode);
  } catch {
    decoded = null;
  }
  const code = readPendingCouponCode(decoded ?? undefined);
  if (resolution.status === "ready" && code) {
    response.cookies.set(pendingCouponCookieName(storeSlug), code, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      // Como o carrinho: também vale nas rotas limpas de domínio personalizado.
      path: "/",
      maxAge: PENDING_COUPON_MAX_AGE_SECONDS,
    });
  }
  return response;
}
