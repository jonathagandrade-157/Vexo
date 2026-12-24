import "server-only";

import { PAYING_SUBSCRIPTION_EMBED, withExpiredTrialFilter, type TenantTrialQuery } from "@/features/master/trial-status";

type CountQuery = TenantTrialQuery<CountQuery> & PromiseLike<{ count: number | null }>;
import { createSupabaseServerClient } from "@/lib/supabase/server";

export interface MasterDashboardStats {
  totalTenants: number;
  activeTenants: number;
  suspendedTenants: number;
  /** Trial ativo e ainda dentro do prazo (situação efetiva). */
  activeTrials: number;
  /** Trial vencido: 'expired' ou 'active' com o prazo já passado. */
  expiredTrials: number;
  pendingTenants: number;
  totalPlans: number;
  totalSubscriptions: number;
}

/**
 * Dados reais, sem MRR inventado (prompt Etapa 14 §16: "não inventar MRR
 * real" — cobrança não existe ainda). Todas as consultas já são
 * permitidas por RLS a um platform admin (`is_platform_admin()` nas
 * policies de `tenants`/`trial_records`/`plans`/`subscriptions`, Etapas
 * 2/3/14) — nenhuma policy nova precisou ser criada para este dashboard.
 */
export async function getMasterDashboardStats(): Promise<MasterDashboardStats> {
  const supabase = await createSupabaseServerClient();

  const nowIso = new Date().toISOString();
  const [tenantsTotal, tenantsActive, tenantsSuspended, tenantsPending, trialsActive, trialsExpired, plansTotal, subscriptionsTotal] = await Promise.all([
    supabase.from("tenants").select("id", { count: "exact", head: true }),
    supabase.from("tenants").select("id", { count: "exact", head: true }).eq("status", "active"),
    supabase.from("tenants").select("id", { count: "exact", head: true }).eq("status", "suspended"),
    supabase.from("tenants").select("id", { count: "exact", head: true }).eq("status", "pending"),
    supabase.from("trial_records").select("id", { count: "exact", head: true }).eq("status", "active").gt("ends_at", nowIso),
    // Mesma consulta do filtro "Expirados" (sem as lojas cuja assinatura já dá acesso), para o card bater com a lista.
    withExpiredTrialFilter(
      // Tipagem mínima: o tipo gerado do supabase-js estoura a inferência com embed por alias.
      supabase.from("tenants").select(`id, trial_records!inner(status, ends_at), ${PAYING_SUBSCRIPTION_EMBED}`, { count: "exact", head: true }) as unknown as CountQuery,
      nowIso,
    ),
    supabase.from("plans").select("id", { count: "exact", head: true }),
    supabase.from("subscriptions").select("id", { count: "exact", head: true }),
  ]);

  return {
    totalTenants: tenantsTotal.count ?? 0,
    activeTenants: tenantsActive.count ?? 0,
    suspendedTenants: tenantsSuspended.count ?? 0,
    pendingTenants: tenantsPending.count ?? 0,
    activeTrials: trialsActive.count ?? 0,
    expiredTrials: trialsExpired.count ?? 0,
    totalPlans: plansTotal.count ?? 0,
    totalSubscriptions: subscriptionsTotal.count ?? 0,
  };
}
