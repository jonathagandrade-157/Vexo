import "server-only";

import { isReservedDomain } from "@/features/settings/domain-schema";
import { resolveTenantByHost } from "@/features/storefront/resolve-tenant-by-host";
import { normalizeHost } from "@/lib/security/host-normalization";

/**
 * O pedido chegou pelo domínio próprio desta loja (o proxy reescreveu
 * "/x" para "/loja/<loja>/x"). Atrás do proxy de reescrita (e da Vercel) o
 * host original vem em x-forwarded-host. Só decide o formato do caminho:
 * o host ainda precisa ser um domínio ativo desta mesma loja.
 */
export async function isOwnDomainRequest(requestHeaders: Headers, storeSlug: string): Promise<boolean> {
  const forwarded = requestHeaders.get("x-forwarded-host")?.split(",")[0] ?? null;
  const host = normalizeHost(forwarded ?? requestHeaders.get("host"));
  if (!host || isReservedDomain(host)) return false;
  const resolution = await resolveTenantByHost(host);
  return resolution.status === "ready" && resolution.slug === storeSlug;
}

/** Caminho de uma página da loja: limpo no domínio próprio, com /loja/<loja> no endereço da VEXO. */
export function storePagePath(storeSlug: string, path: string, ownDomain: boolean): string {
  return ownDomain ? path : `/loja/${encodeURIComponent(storeSlug)}${path}`;
}
