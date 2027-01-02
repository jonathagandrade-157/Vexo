import "server-only";

import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { masterDomainState, type MasterDomainRow, type MasterDomainStateKey } from "@/features/master/domains-view";
import { getVercelEnv } from "@/lib/env";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

export const DOMAIN_PAGE_SIZE = 25;

/** Só diz se as três variáveis existem e não estão vazias; o valor nunca sai daqui. */
export function vercelCredentialConfigured(): boolean {
  try {
    getVercelEnv();
    return true;
  } catch {
    return false;
  }
}

interface RawRow {
  id: string;
  tenant_id: string;
  domain: string;
  is_primary: boolean;
  status: "pending" | "verifying" | "active";
  vercel_domain_status: string | null;
  vercel_error_code: string | null;
  vercel_registered_at: string | null;
  vercel_last_checked_at: string | null;
  verified_at: string | null;
  created_at: string;
  tenants: { name: string; slug: string } | { name: string; slug: string }[] | null;
}

export function toMasterDomainRow(raw: RawRow): MasterDomainRow {
  const tenant = Array.isArray(raw.tenants) ? raw.tenants[0] : raw.tenants;
  return {
    id: raw.id,
    tenantId: raw.tenant_id,
    storeName: tenant?.name ?? "Loja sem nome",
    storeSlug: tenant?.slug ?? "",
    domain: raw.domain,
    isPrimary: raw.is_primary,
    status: raw.status,
    vercelStatus: raw.vercel_domain_status,
    vercelErrorCode: raw.vercel_error_code,
    vercelRegisteredAt: raw.vercel_registered_at,
    vercelLastCheckedAt: raw.vercel_last_checked_at,
    verifiedAt: raw.verified_at,
    createdAt: raw.created_at,
  };
}

export interface MasterDomainList {
  rows: MasterDomainRow[];
  total: number;
  pageCount: number;
  counts: Record<MasterDomainStateKey, number>;
}

const EMPTY_COUNTS = (): Record<MasterDomainStateKey, number> => ({
  awaiting_dns: 0,
  verifying_ownership: 0,
  not_connected: 0,
  awaiting_pointing: 0,
  issuing_certificate: 0,
  live: 0,
  error: 0,
  unknown: 0,
});

/**
 * Domínios próprios de todas as lojas, para o master (MASTER e suporte leem). `tenant_domains` não tem política de leitura
 * para o master, então a leitura usa a chave de serviço, sempre DEPOIS de confirmar quem está pedindo, e só as colunas
 * abaixo: o hash do desafio de posse nunca é lido. (O SQL da janela em supabase/migrations/20270102125000_master_domains.sql troca isso por RLS.)
 * O estado vem do que está salvo; o filtro por estado é feito aqui porque depende da hora (janela do certificado).
 */
export async function listMasterDomains({ q, state, page, now = new Date() }: { q?: string; state?: MasterDomainStateKey; page: number; now?: Date }): Promise<MasterDomainList> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return { rows: [], total: 0, pageCount: 1, counts: EMPTY_COUNTS() };

  const supabase = createSupabaseServiceRoleClient();
  const query = supabase
    .from("tenant_domains")
    .select(
      "id, tenant_id, domain, is_primary, status, vercel_domain_status, vercel_error_code, vercel_registered_at, vercel_last_checked_at, verified_at, created_at, tenants(name, slug)",
    )
    .eq("domain_type", "custom")
    .order("created_at", { ascending: false })
    .limit(2000);
  const { data } = await query;

  // A busca olha o domínio, o nome e o endereço da loja; como o limite é de 2000 linhas, filtra aqui e não no banco.
  const term = q?.trim().toLowerCase();
  const all = ((data ?? []) as unknown as RawRow[])
    .map(toMasterDomainRow)
    .filter((row) => !term || [row.domain, row.storeName, row.storeSlug].some((text) => text.toLowerCase().includes(term)));
  const counts = EMPTY_COUNTS();
  for (const row of all) counts[masterDomainState(row, now).key] += 1;
  const filtered = state ? all.filter((row) => masterDomainState(row, now).key === state) : all;
  const pageCount = Math.max(1, Math.ceil(filtered.length / DOMAIN_PAGE_SIZE));
  const current = Math.min(Math.max(1, page), pageCount);
  return { rows: filtered.slice((current - 1) * DOMAIN_PAGE_SIZE, current * DOMAIN_PAGE_SIZE), total: filtered.length, pageCount, counts };
}

/** Domínios próprios de UMA loja, para a ficha da loja no master (leitura pelo service role, só depois de confirmar que há um admin da plataforma). */
export async function listTenantDomainsForMaster(tenantId: string): Promise<MasterDomainRow[]> {
  const admin = await getCurrentPlatformAdmin();
  if (!admin) return [];
  const supabase = createSupabaseServiceRoleClient();
  const { data } = await supabase
    .from("tenant_domains")
    .select(
      "id, tenant_id, domain, is_primary, status, vercel_domain_status, vercel_error_code, vercel_registered_at, vercel_last_checked_at, verified_at, created_at, tenants(name, slug)",
    )
    .eq("domain_type", "custom")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false });
  return ((data ?? []) as unknown as RawRow[]).map(toMasterDomainRow);
}
