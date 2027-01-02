import "server-only";

import { getServerEnv } from "@/lib/env";
import { createCartLinkToken, deriveCartResumeKey, verifyCartLinkToken, type CartLinkPurpose, type CartLinkVerification } from "@/lib/security/cart-resume-token";
import { createSupabasePublicClient, createSupabaseServerClient } from "@/lib/supabase/server";
import { feedStoreBaseUrl } from "@/features/catalog-feed/data";

import { RETENTION_DAYS, type AbandonedCartRecord, type SnapshotItem } from "./core";

/** O plano da loja inclui a recuperação? Só com a chave explícita no plano (função do rascunho; sem ele, falso). */
export async function isAbandonedCartRecoveryEnabled(tenantId: string): Promise<boolean> {
  const { data, error } = await createSupabasePublicClient().rpc("abandoned_cart_recovery_enabled", { p_tenant_id: tenantId });
  return !error && data === true;
}

function linkKey(): Buffer {
  const env = getServerEnv();
  return deriveCartResumeKey(env.ORDER_ACCESS_SECRET ?? env.TRIAL_HASH_SECRET);
}

export function signCartLink(purpose: CartLinkPurpose, tenantId: string, recordId: string, now?: number): string {
  return createCartLinkToken({ key: linkKey(), purpose, tenantId, recordId, now });
}

export function verifyCartLink(purpose: CartLinkPurpose, tenantId: string, recordId: string, token: string | null | undefined): CartLinkVerification {
  return verifyCartLinkToken({ key: linkKey(), purpose, tenantId, recordId, token });
}

/** Link absoluto para a pessoa: no domínio próprio da loja quando há, senão no endereço da plataforma. */
export async function buildCartLinks(tenantId: string, storeSlug: string, recordId: string): Promise<{ resumeUrl: string; forgetUrl: string }> {
  const base = await feedStoreBaseUrl(tenantId, storeSlug);
  const query = (purpose: CartLinkPurpose) => `?c=${encodeURIComponent(recordId)}&t=${encodeURIComponent(signCartLink(purpose, tenantId, recordId))}`;
  return { resumeUrl: `${base}/retomar${query("resume")}`, forgetUrl: `${base}/lembrete${query("forget")}` };
}

interface Row {
  id: string;
  created_at: string;
  updated_at: string;
  contact_email: string | null;
  contact_phone: string | null;
  total: number | string;
  items: unknown;
  step: string;
  reminded_at: string | null;
  order_id: string | null;
  ordered_at: string | null;
}

const COLUMNS = "id, created_at, updated_at, contact_email, contact_phone, total, items, step, reminded_at, order_id, ordered_at";

function toItems(raw: unknown): SnapshotItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const e = entry as Record<string, unknown>;
    if (typeof e.productId !== "string" || typeof e.name !== "string" || typeof e.quantity !== "number") return [];
    return [{ productId: e.productId, variantId: typeof e.variantId === "string" ? e.variantId : null, name: e.name, variantLabel: typeof e.variantLabel === "string" ? e.variantLabel : null, quantity: e.quantity }];
  });
}

export function toRecord(row: Row): AbandonedCartRecord {
  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    contactEmail: row.contact_email,
    contactPhone: row.contact_phone,
    total: Number(row.total),
    items: toItems(row.items),
    step: row.step,
    remindedAt: row.reminded_at,
    orderId: row.order_id,
    orderedAt: row.ordered_at,
  };
}

/** Lê com a sessão de quem está no painel: a RLS (`orders.view` na própria loja) é quem filtra, nunca esta função. */
export async function listAbandonedCartRecords(tenantId: string): Promise<AbandonedCartRecord[]> {
  const since = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data } = await (await createSupabaseServerClient())
    .from("abandoned_carts")
    .select(COLUMNS)
    .eq("tenant_id", tenantId)
    .gte("updated_at", since)
    .order("updated_at", { ascending: false })
    .limit(500);
  return ((data ?? []) as Row[]).map(toRecord);
}

/** Só números, para o master: nenhum e-mail, telefone ou item sai daqui. */
export async function abandonedCartCountsForMaster(tenantId: string): Promise<{ registered: number; reminded: number; ordered: number }> {
  const supabase = await createSupabaseServerClient();
  const count = async (filter: (q: ReturnType<typeof base>) => ReturnType<typeof base>) => {
    const { count: n } = await filter(base());
    return n ?? 0;
  };
  const base = () => supabase.from("abandoned_carts").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId);
  const [registered, reminded, ordered] = await Promise.all([
    count((q) => q),
    count((q) => q.not("reminded_at", "is", null)),
    count((q) => q.not("order_id", "is", null)),
  ]);
  return { registered, reminded, ordered };
}
