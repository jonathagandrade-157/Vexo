import type { Metadata } from "next";
import Link from "next/link";

import { getMasterDashboardStats } from "@/features/master/dashboard-data";

export const metadata: Metadata = { title: "Dashboard MASTER — Only Seller" };

/**
 * JON-222 etapa 8 (referência Tremor) — cada indicador abre a lista já
 * filtrada que ele resume; o destaque marca o que pede ação (trials
 * vencidos, lojas pendentes de aprovação).
 */
function StatCard({ icon, label, value, href, hint, attention = false }: { icon: string; label: string; value: number; href: string; hint: string; attention?: boolean }) {
  const highlighted = attention && value > 0;
  return (
    <Link
      aria-label={`${label}: ${value}. ${hint}`}
      className={`group flex min-h-24 items-center gap-4 rounded-xl border p-5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tertiary ${
        highlighted ? "border-amber-400/40 bg-amber-500/5 hover:border-amber-400/70" : "border-surface-container-highest bg-surface-container-lowest hover:border-tertiary/40"
      }`}
      data-testid="master-stat-card"
      href={href}
    >
      <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${highlighted ? "bg-amber-500/15 text-amber-300" : "bg-tertiary-container/20 text-tertiary"}`}>
        <span aria-hidden className="material-symbols-outlined text-[22px]">
          {icon}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-headline text-headline-sm text-on-surface">{value}</p>
        <p className="font-body text-body-sm text-on-surface-variant">{label}</p>
      </div>
      <span aria-hidden className="material-symbols-outlined text-[18px] text-on-surface-variant transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none">
        chevron_right
      </span>
    </Link>
  );
}

/** Dashboard inicial do MASTER — só dados reais, sem estimar MRR a partir de cadastros ou cobranças pendentes. */
export default async function MasterDashboardPage() {
  const stats = await getMasterDashboardStats();

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Dashboard</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">Visão geral da plataforma Only Seller.</p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard hint="Abre a lista de trials vencidos." attention href="/master/trials?trial=expired" icon="hourglass_disabled" label="Trials expirados" value={stats.expiredTrials} />
        <StatCard hint="Abre a lista de lojas pendentes." attention href="/master/lojas?status=pending" icon="pending_actions" label="Lojas pendentes" value={stats.pendingTenants} />
        <StatCard hint="Abre a lista de trials em andamento." href="/master/trials?trial=active" icon="hourglass_top" label="Trials ativos" value={stats.activeTrials} />
        <StatCard hint="Abre a lista de lojas ativas." href="/master/lojas?status=active" icon="check_circle" label="Lojas ativas" value={stats.activeTenants} />
        <StatCard hint="Abre a lista de lojas suspensas." href="/master/lojas?status=suspended" icon="block" label="Lojas suspensas" value={stats.suspendedTenants} />
        <StatCard hint="Abre a lista de todas as lojas." href="/master/lojas" icon="storefront" label="Lojas totais" value={stats.totalTenants} />
        <StatCard hint="Abre os planos." href="/master/planos" icon="workspace_premium" label="Planos cadastrados" value={stats.totalPlans} />
        <StatCard hint="Abre as assinaturas." href="/master/assinaturas" icon="receipt_long" label="Assinaturas atribuídas" value={stats.totalSubscriptions} />
      </div>

      <div className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-5">
        <p className="font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Receita recorrente</p>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">
          Em breve — infraestrutura preparada, painel financeiro e ativação comercial ainda pendentes.
        </p>
      </div>
    </div>
  );
}
