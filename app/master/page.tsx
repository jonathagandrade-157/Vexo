import type { Metadata } from "next";
import Link from "next/link";

import { AtRiskSection, AttentionSection, IndicatorsSection } from "@/components/master/overview";
import { loadAtRiskStores } from "@/features/master/health-data";
import { getMasterDashboardStats } from "@/features/master/dashboard-data";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { getMasterOverview } from "@/features/master/overview-data";
import { Icon } from "@/components/ui/icon";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Visão geral MASTER — Only Seller" };

/**
 * JON-222 etapa 8 (referência Tremor) — cada indicador abre a lista já
 * filtrada que ele resume; o destaque marca o que pede ação (trials
 * vencidos, lojas pendentes de aprovação).
 */
function StatCard({ icon, label, value, href, hint, attention = false }: { icon: string; label: string; value: number; href: string; hint: string; attention?: boolean }) {
  const highlighted = attention && value > 0;
  return (
    <Link
      className={`group flex min-h-24 items-center gap-4 rounded-xl border p-5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tertiary ${
        highlighted ? "border-warning/40 bg-warning-bg hover:border-warning/70" : "border-surface-container-highest bg-surface-container-lowest hover:border-tertiary/40"
      }`}
      data-testid="master-stat-card"
      href={href}
    >
      <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${highlighted ? "bg-warning-bg text-warning" : "bg-tertiary-container/20 text-tertiary"}`}>
        <Icon name={icon} size={22} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="font-headline text-headline-sm text-on-surface">{value}</p>
        <p className="font-body text-body-sm text-on-surface-variant">{label}</p>
        <span className="sr-only">{hint}</span>
      </div>
      <Icon name="chevron_right" size={18} className="text-on-surface-variant transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
    </Link>
  );
}

/**
 * Visão geral do MASTER (JON-266 D). Ordem: o que precisa de atenção, indicadores e atalhos para as listas.
 * Só dados reais, sem estimar nada: o que o banco não tem aparece como “sem dado” (ver `getMasterOverview`).
 * Receita e valores de cobrança só são consultados para MASTER; suporte vê o restante.
 */
export default async function MasterDashboardPage() {
  const admin = await getCurrentPlatformAdmin();
  // O layout já manda quem não é da plataforma embora, mas ele e a página renderizam ao mesmo tempo: sem este retorno a página
  // consultaria trial_records, subscriptions e canais com a sessão de um lojista (e registraria "permission denied" à toa).
  if (!admin) return null;
  const isMaster = admin.role === "MASTER";
  const [stats, overview, atRisk] = await Promise.all([getMasterDashboardStats(), getMasterOverview({ isMaster }), loadAtRiskStores()]);

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Visão geral</h1>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            Plataforma Only Seller · atualizada em {formatBrasilia(overview.generatedAt, "dateTime")}
          </p>
        </div>
        {isMaster ? (
          <Link
            className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-tertiary px-4 font-label text-label-md text-on-tertiary transition-colors hover:bg-tertiary/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            data-testid="open-metrics"
            href="/master/metricas"
          >
            <Icon name="bar_chart" size={18} />
            Abrir painel de métricas
          </Link>
        ) : null}
      </div>

      <AttentionSection attention={overview.attention} canSeeMoney={isMaster} />

      <AtRiskSection risk={atRisk} />

      <IndicatorsSection indicators={overview.indicators} />

      <section aria-labelledby="master-shortcuts-title" className="flex flex-col gap-4">
        <h2 className="font-headline text-headline-sm text-on-surface" id="master-shortcuts-title">
          Lojas e planos
        </h2>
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
      </section>
    </div>
  );
}
