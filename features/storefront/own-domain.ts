import "server-only";

import { cache } from "react";
import { headers } from "next/headers";

import { isLiveForRedirect, type LiveDomainRow } from "@/features/settings/domain-setup";
import { isReservedDomain } from "@/features/settings/domain-schema";
import { resolveTenantByHost } from "@/features/storefront/resolve-tenant-by-host";
import { normalizeHost } from "@/lib/security/host-normalization";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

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

/**
 * O domínio próprio desta loja que já está no ar (posse provada, ligado à Vercel, certificado emitido e conferido há pouco),
 * ou `null`. Usa o cliente de serviço só para ler três colunas de `tenant_domains` que `anon` não enxerga; o `tenantId` sempre
 * vem da loja já resolvida pelo endereço, nunca do visitante.
 */
export const liveOwnDomain = cache(async (tenantId: string): Promise<string | null> => {
  const { data } = await createSupabaseServiceRoleClient()
    .from("tenant_domains")
    .select("domain, vercel_domain_status, vercel_registered_at, vercel_last_checked_at")
    .eq("tenant_id", tenantId)
    .eq("domain_type", "custom")
    .eq("status", "active")
    .eq("vercel_domain_status", "registered")
    .order("is_primary", { ascending: false })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!data || !isLiveForRedirect(data as LiveDomainRow, new Date())) return null;
  const domain = String(data.domain);
  return isReservedDomain(domain) ? null : domain;
});

/**
 * Endereço da Only Seller (`/loja/<loja>`): quando o domínio próprio está no ar, a vitrine (início e produto) leva para ele.
 * Carrinho, checkout, pedido e "Meus pedidos" NUNCA redirecionam: o carrinho é cookie por endereço, e o retorno do pagamento
 * e os links de e-mail já enviados continuam abrindo onde estavam. `null` = não redirecionar.
 */
export async function ownDomainRedirectUrl(tenantId: string, storeSlug: string, path: string, query: URLSearchParams): Promise<string | null> {
  if (await isOwnDomainRequest(await headers(), storeSlug)) return null;
  const domain = await liveOwnDomain(tenantId);
  if (!domain) return null;
  const search = query.toString();
  return `https://${domain}${path}${search ? `?${search}` : ""}`;
}
