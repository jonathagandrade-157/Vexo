import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { segmentLabel } from "@/features/settings/segments";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { resolveStoreSetupChecklist } from "@/features/painel/store-setup";
import { storefrontHref } from "@/features/painel/store-setup-logic";
import { isBusinessType } from "@/features/onboarding/step-definitions";
import { StoreSetupChecklistCard } from "@/components/painel/store-setup-checklist";
import { LiveRefresh } from "@/components/painel/live-refresh";
import { SalesSummaryCard } from "@/components/painel/sales-summary-card";
import { getSalesSummary } from "@/features/painel/sales-summary";
import { parseSalesPeriod } from "@/features/painel/sales-summary-logic";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { countPaidAfterCancelOrders } from "@/features/orders/data";
import { PaidAfterCancelDashboardCard } from "@/components/painel/paid-after-cancel";

export const metadata: Metadata = {
  title: "Painel — Only Seller",
};

const STATUS_LABELS: Record<string, string> = {
  active: "Ativa",
  pending: "Pendente de aprovação",
  suspended: "Suspensa",
  deleted: "Excluída",
};

/**
 * Fora do corpo do componente de propósito: a regra de pureza do
 * react-compiler barra `Date.now()` dentro de uma função de componente
 * (mesmo Server Component), mas não dentro de uma função utilitária comum
 * chamada por ele.
 */
function daysRemaining(endsAtIso: string): number {
  return Math.max(0, Math.ceil((new Date(endsAtIso).getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
}

/**
 * Recria `vexo_dashboard_comece_a_vender_desktop` (Stitch) — a versão de
 * ESTADO VAZIO, não `vexo_dashboard_principal_*` (que tem vendas/pedidos/
 * clientes fictícios). Arquitetura §10 Etapa 5: "não inventar métricas...
 * se ainda não existirem dados, usar estados vazios apropriados."
 *
 * Indicadores derivados só de dados reais (tenants, trial_records,
 * tenant_members) e o card "Vendas — todos os canais"
 * (public.sales_summary: loja online, PDV e marketplaces, nunca valores
 * fictícios). O estado vazio "Comece a vender" some quando há venda no
 * período. Quem não tem reports.view não vê valores.
 */
export default async function PainelHomePage({ searchParams }: { searchParams: Promise<{ periodo?: string | string[] }> }) {
  const supabase = await createSupabaseServerClient();
  const period = parseSalesPeriod((await searchParams).periodo);

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  // JON-222 rev4: a contagem de "pago após cancelar" entra no mesmo Promise.all (sem nova espera em série).
  const [{ data: trial }, { count: memberCount }, setupChecklist, salesSummary, paidAfterCancel] = await Promise.all([
    supabase
      .from("trial_records")
      .select("started_at, ends_at, status")
      .eq("tenant_id", tenant.id)
      .maybeSingle(),
    supabase
      .from("tenant_members")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenant.id)
      .eq("status", "active"),
    resolveStoreSetupChecklist(supabase, tenant.id, isBusinessType(tenant.business_type) ? tenant.business_type : null),
    getSalesSummary(tenant.id, period),
    countPaidAfterCancelOrders(tenant.id),
  ]);
  const hasSales = Boolean(salesSummary && (salesSummary.totalCount > 0 || salesSummary.lastSaleAt));

  const trialDaysLeft = trial ? daysRemaining(trial.ends_at as string) : null;

  return (
    <div className="flex flex-col gap-8">
      {trial && trial.status === "active" ? (
        <div className="flex flex-col items-start justify-between gap-4 rounded-xl border border-primary/30 bg-primary/10 p-4 md:flex-row md:items-center">
          <div className="flex items-center gap-3">
            <span className="material-symbols-outlined text-primary">info</span>
            <div>
              <p className="font-body text-body-md text-on-surface">
                Seu teste grátis termina em <span className="font-bold">{trialDaysLeft} dias</span>.
              </p>
              <p className="font-label text-label-sm text-on-surface-variant">
                Aproveite todos os recursos durante o período de teste.
              </p>
            </div>
          </div>
          <span className="rounded-lg border border-primary/30 px-6 py-2 font-label text-label-md text-primary">
            Planos em breve
          </span>
        </div>
      ) : null}

      <div>
        <h1 className="font-headline text-headline-md text-on-surface md:text-display-lg">
          {tenant.name}
        </h1>
        <p className="mt-2 font-body text-body-lg text-on-surface-variant">
          Veja o resumo da sua loja.
        </p>
      </div>

      {paidAfterCancel > 0 ? <PaidAfterCancelDashboardCard count={paidAfterCancel} /> : null}

      {salesSummary ? (
        <SalesSummaryCard live={<LiveRefresh tenantId={tenant.id} topics={["sales"]} />} summary={salesSummary} />
      ) : null}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <IndicatorCard icon="storefront" label="Status da loja" value={STATUS_LABELS[tenant.status] ?? tenant.status} />
        <IndicatorCard
          icon="schedule"
          label="Trial"
          value={trialDaysLeft !== null ? `${trialDaysLeft} dias restantes` : "—"}
        />
        <IndicatorCard icon="sell" label="Segmento" value={segmentLabel(tenant.segment)} />
        <IndicatorCard icon="group" label="Membros da equipe" value={String(memberCount ?? 1)} />
      </div>

      <StoreSetupChecklistCard checklist={setupChecklist} storefrontHref={storefrontHref(tenant.slug)} />

      {hasSales ? null : (
      <div className="flex flex-col items-center rounded-xl border border-surface-container-highest bg-surface-container-lowest px-6 py-16 text-center">
        <div className="relative mb-6 flex h-24 w-24 items-center justify-center rounded-2xl border border-outline-variant bg-surface-container-low">
          <span className="material-symbols-outlined text-4xl text-on-surface-variant opacity-50">
            shopping_bag
          </span>
        </div>
        <h2 className="mb-4 font-headline text-headline-md text-on-surface">Comece a vender</h2>
        <p className="mb-10 max-w-lg font-body text-body-lg text-on-surface-variant">
          Assim que sua loja receber pedidos, você verá seus resultados aqui.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-4">
          <Link
            className="rounded-lg bg-primary-container px-6 py-3 font-label text-label-md font-bold text-on-primary-container transition-colors hover:bg-inverse-primary"
            href="/painel/produtos"
          >
            Adicionar meu primeiro produto
          </Link>
          <span className="flex items-center gap-2 rounded-lg border border-outline-variant/50 px-6 py-3 font-label text-label-md font-bold text-on-surface-variant">
            <span className="material-symbols-outlined text-[18px]">auto_awesome</span>
            Only Seller AI em breve
          </span>
        </div>
      </div>
      )}
    </div>
  );
}

function IndicatorCard({ icon, label, value }: { icon: string; label: string; value: string }) {
  return (
    <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 transition-colors hover:border-primary/30">
      <div className="mb-2 flex items-center justify-between">
        <p className="font-label text-label-md uppercase tracking-wider text-on-surface-variant">
          {label}
        </p>
        <span className="material-symbols-outlined text-[18px] text-primary">{icon}</span>
      </div>
      <h3 className="font-headline text-headline-sm text-on-surface">{value}</h3>
    </div>
  );
}
