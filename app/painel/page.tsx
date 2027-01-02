import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { getCurrentMembership } from "@/features/painel/current-tenant";
import { resolveStoreSetupChecklist } from "@/features/painel/store-setup";
import { storefrontHref } from "@/features/painel/store-setup-logic";
import { isBusinessType } from "@/features/onboarding/step-definitions";
import { StoreSetupChecklistCard } from "@/components/painel/store-setup-checklist";
import { LiveRefresh } from "@/components/painel/live-refresh";
import { SalesSummaryCard } from "@/components/painel/sales-summary-card";
import { HomeNow, HomeNowSkeleton } from "@/components/painel/home-now";
import { getSalesSummary } from "@/features/painel/sales-summary";
import { parseSalesPeriod } from "@/features/painel/sales-summary-logic";
import { getPanelTasks } from "@/features/painel/panel-tasks";
import { firstStepsView } from "@/features/painel/first-steps-logic";
import { loadStockQueue } from "@/features/painel/stock-queue";
import { parseQueueChannel } from "@/features/painel/stock-queue-logic";
import { getPublicEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** O modelo de título do layout não vale para a página do mesmo segmento: o nome da loja entra aqui. */
export async function generateMetadata(): Promise<Metadata> {
  const membership = await getCurrentMembership();
  const name = membership?.tenant.name.trim();
  return { title: name ? `Início · ${name}` : "Painel" };
}

/** Situação da loja só aparece quando pede uma ação de quem administra. */
const STORE_STATUS_NOTICE: Record<string, { text: string; href?: string; cta?: string }> = {
  // Conferido no código: loja pendente abre para o cliente e recebe pedidos (RLS de anon e checkout só barram
  // suspensa e excluída); a expedição pelo painel (fulfillment) exige loja ativa.
  pending: {
    text: "Sua loja está esperando aprovação. Ela já abre para os clientes e recebe pedidos; separar e despachar pela Expedição libera quando ela for aprovada.",
  },
  // Sem link: o atendimento ainda não está cadastrado (a página de suporte só diz "em breve").
  suspended: { text: "Sua loja está suspensa e não recebe pedidos." },
};

/**
 * Início do painel. Primeiro "O que fazer agora" (JON-247): loja nova vê os
 * primeiros passos até a primeira venda; loja operando vê os pedidos do dia e
 * as divergências de saldo de todos os canais numa fila só. Depois as vendas
 * (só quando já há venda, nunca cinco linhas de R$ 0,00) e a configuração da
 * loja. Nada de métrica inventada nem botão "em breve"; a situação da loja só
 * aparece quando pede ação.
 */
export default async function PainelHomePage({ searchParams }: { searchParams: Promise<{ periodo?: string | string[]; canal?: string | string[] }> }) {
  const supabase = await createSupabaseServerClient();
  const params = await searchParams;
  const period = parseSalesPeriod(params.periodo);
  const channel = parseQueueChannel(params.canal);

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  // A fila de saldo dos canais começa a ler já; a página só espera por ela dentro do <Suspense>.
  const stockQueue = loadStockQueue(tenant.id);

  // Uma leitura a mais (as tarefas), no mesmo Promise.all: sem espera em série.
  const [setupChecklist, salesSummary, panelTasks, { count: activeProducts }, storefrontBlocked, { count: posSales, error: posSalesError }] = await Promise.all([
    resolveStoreSetupChecklist(supabase, tenant.id, isBusinessType(tenant.business_type) ? tenant.business_type : null),
    getSalesSummary(tenant.id, period),
    getPanelTasks(tenant.id, tenant.status === "active"),
    // Só produto ativo está na loja; rascunho e pausado contam no checklist, não aqui.
    supabase.from("products").select("id", { count: "exact", head: true }).eq("tenant_id", tenant.id).eq("status", "active"),
    // A mesma checagem que a vitrine faz (billing_blocked); falha de leitura = null.
    supabase.rpc("is_storefront_blocked", { p_tenant_id: tenant.id }).then(({ data, error }) => (error || typeof data !== "boolean" ? null : data)),
    // Venda no balcão também é venda: sem isto, quem só vende no PDV veria "faça a primeira venda".
    supabase.from("pos_sales").select("id", { count: "exact", head: true }).eq("tenant_id", tenant.id),
  ]);
  const posTotal = posSalesError ? null : (posSales ?? 0);
  const hasSales = Boolean((salesSummary && (salesSummary.totalCount > 0 || salesSummary.lastSaleAt)) || (posTotal ?? 0) > 0);
  const steps = firstStepsView({
    hasOrders: panelTasks.hasOrders,
    hasSales,
    tenantStatus: tenant.status,
    onboardingCompleted: tenant.onboarding_completed_at !== null,
    storefrontBlocked,
    anyProduct: setupChecklist.items.some((item) => item.key === "produtos" && item.completed),
    activeProducts: activeProducts ?? null,
    activeWithoutStock: panelTasks.activeWithoutStock ?? null,
    salesTotal: panelTasks.orderTotal === null || panelTasks.orderTotal === undefined || posTotal === null ? null : panelTasks.orderTotal + posTotal,
  });
  const shopHref = storefrontHref(tenant.slug);
  const storeLink = `${getPublicEnv().NEXT_PUBLIC_SITE_URL}${shopHref}`;
  const statusNotice = STORE_STATUS_NOTICE[tenant.status];

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      {statusNotice ? (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-panel border border-critical/40 bg-critical-bg px-4 py-3 font-body text-body-md text-on-surface" data-testid="store-status-notice" role="status">
          {statusNotice.text}
          {statusNotice.href ? (
            <Link className="font-semibold underline" href={statusNotice.href}>
              {statusNotice.cta}
            </Link>
          ) : null}
        </p>
      ) : null}

      <div>
        <h1 className="font-headline text-headline-md text-on-surface">{tenant.name}</h1>
      </div>

      <Suspense fallback={<HomeNowSkeleton />}>
        <HomeNow channel={channel} queuePromise={stockQueue} steps={steps} storeLink={storeLink} tasks={panelTasks} tenantId={tenant.id} />
      </Suspense>

      {salesSummary && steps.kind !== "queue" ? (
        <SalesSummaryCard live={<LiveRefresh tenantId={tenant.id} topics={["sales"]} />} summary={salesSummary} />
      ) : null}

      <StoreSetupChecklistCard checklist={setupChecklist} hasSold={hasSales || panelTasks.hasOrders === true} storefrontHref={shopHref} />
    </div>
  );
}
