import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getCurrentMembership } from "@/features/painel/current-tenant";
import { resolveStoreSetupChecklist } from "@/features/painel/store-setup";
import { storefrontHref } from "@/features/painel/store-setup-logic";
import { isBusinessType } from "@/features/onboarding/step-definitions";
import { StoreSetupChecklistCard } from "@/components/painel/store-setup-checklist";
import { LiveRefresh } from "@/components/painel/live-refresh";
import { SalesSummaryCard } from "@/components/painel/sales-summary-card";
import { PanelTasksBlock } from "@/components/painel/panel-tasks";
import { getSalesSummary } from "@/features/painel/sales-summary";
import { parseSalesPeriod } from "@/features/painel/sales-summary-logic";
import { getPanelTasks } from "@/features/painel/panel-tasks";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Painel — VEXO",
};

/** Situação da loja só aparece quando pede uma ação de quem administra. */
const STORE_STATUS_NOTICE: Record<string, { text: string; href?: string; cta?: string }> = {
  pending: { text: "Sua loja está esperando aprovação. Você já pode deixar tudo pronto; as vendas começam quando ela for aprovada." },
  suspended: { text: "Sua loja está suspensa e não recebe pedidos.", href: "/painel/suporte", cta: "Falar com o suporte" },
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
 * Início do painel (JON-222 visual 5 F): primeiro o que pede ação agora
 * ("Para fazer agora", números que batem com as listas que os links
 * abrem), depois as vendas e os primeiros passos. Nada de métrica
 * inventada nem botão "em breve"; a situação da loja só aparece quando
 * pede ação. Loja sem nenhum pedido vê só os primeiros passos.
 */
export default async function PainelHomePage({ searchParams }: { searchParams: Promise<{ periodo?: string | string[] }> }) {
  const supabase = await createSupabaseServerClient();
  const period = parseSalesPeriod((await searchParams).periodo);

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  // Uma leitura a mais (as tarefas), no mesmo Promise.all: sem espera em série.
  const [{ data: trial }, setupChecklist, salesSummary, panelTasks] = await Promise.all([
    supabase.from("trial_records").select("ends_at, status").eq("tenant_id", tenant.id).maybeSingle(),
    resolveStoreSetupChecklist(supabase, tenant.id, isBusinessType(tenant.business_type) ? tenant.business_type : null),
    getSalesSummary(tenant.id, period),
    getPanelTasks(tenant.id, tenant.status === "active"),
  ]);
  const hasSales = Boolean(salesSummary && (salesSummary.totalCount > 0 || salesSummary.lastSaleAt));
  // "Comece a vender" só para loja sem nenhum pedido (contagem conhecida); com produto já cadastrado, o passo é divulgar a loja.
  const noOrdersYet = panelTasks.hasOrders === false;
  const hasProducts = setupChecklist.items.some((item) => item.key === "produtos" && item.completed);
  const shopHref = storefrontHref(tenant.slug);
  const trialDaysLeft = trial && trial.status === "active" ? daysRemaining(trial.ends_at as string) : null;
  const statusNotice = STORE_STATUS_NOTICE[tenant.status];

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      {statusNotice ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-error/30 bg-error-container/20 px-4 py-3 font-body text-body-md text-on-surface" data-testid="store-status-notice" role="status">
          {statusNotice.text}
          {statusNotice.href ? (
            <Link className="font-semibold underline" href={statusNotice.href}>
              {statusNotice.cta}
            </Link>
          ) : null}
        </p>
      ) : null}

      <div>
        <h1 className="font-headline text-headline-md text-on-surface md:text-display-lg">{tenant.name}</h1>
        {trialDaysLeft !== null ? (
          <p className="mt-1 font-body text-body-md text-on-surface-variant" data-testid="trial-days">
            Teste grátis: {trialDaysLeft === 1 ? "termina em 1 dia" : `termina em ${trialDaysLeft} dias`}.
          </p>
        ) : null}
      </div>

      <PanelTasksBlock tasks={panelTasks} />

      {salesSummary ? (
        <SalesSummaryCard live={<LiveRefresh tenantId={tenant.id} topics={["sales"]} />} summary={salesSummary} />
      ) : null}

      <StoreSetupChecklistCard checklist={setupChecklist} hasSold={hasSales || panelTasks.hasOrders === true} storefrontHref={shopHref} />

      {noOrdersYet ? (
        <div className="flex flex-col items-center rounded-xl border border-surface-container-highest bg-surface-container-lowest px-6 py-12 text-center" data-testid="start-selling">
          <span aria-hidden="true" className="material-symbols-outlined mb-4 text-4xl text-on-surface-variant opacity-50">
            shopping_bag
          </span>
          <h2 className="mb-3 font-headline text-headline-sm text-on-surface">Comece a vender</h2>
          <p className="mb-6 max-w-lg font-body text-body-md text-on-surface-variant">
            {hasProducts
              ? "Seus produtos já estão na loja. Compartilhe o link com seus clientes para receber os primeiros pedidos."
              : "Cadastre seu primeiro produto para a loja começar a receber pedidos."}
          </p>
          {hasProducts && shopHref ? (
            <Link
              className="rounded-lg bg-primary-container px-6 py-3 font-label text-label-md font-bold text-on-primary-container transition-colors hover:bg-inverse-primary"
              href={shopHref}
              rel="noopener noreferrer"
              target="_blank"
            >
              Ver minha loja
            </Link>
          ) : hasProducts ? null : (
            <Link
              className="rounded-lg bg-primary-container px-6 py-3 font-label text-label-md font-bold text-on-primary-container transition-colors hover:bg-inverse-primary"
              href="/painel/produtos"
            >
              Adicionar meu primeiro produto
            </Link>
          )}
        </div>
      ) : null}
    </div>
  );
}
