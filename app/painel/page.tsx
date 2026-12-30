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
import { startSellingStep } from "@/features/painel/start-selling";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { getPublicEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = {
  title: "Painel — Only Seller",
};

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
  const [{ data: trial }, setupChecklist, salesSummary, panelTasks, { count: activeProducts }, storefrontBlocked] = await Promise.all([
    supabase.from("trial_records").select("ends_at, status").eq("tenant_id", tenant.id).maybeSingle(),
    resolveStoreSetupChecklist(supabase, tenant.id, isBusinessType(tenant.business_type) ? tenant.business_type : null),
    getSalesSummary(tenant.id, period),
    getPanelTasks(tenant.id, tenant.status === "active"),
    // Só produto ativo está na loja; rascunho e pausado contam no checklist, não aqui.
    supabase.from("products").select("id", { count: "exact", head: true }).eq("tenant_id", tenant.id).eq("status", "active"),
    // A mesma checagem que a vitrine faz (billing_blocked); falha de leitura = null.
    supabase.rpc("is_storefront_blocked", { p_tenant_id: tenant.id }).then(({ data, error }) => (error || typeof data !== "boolean" ? null : data)),
  ]);
  const hasSales = Boolean(salesSummary && (salesSummary.totalCount > 0 || salesSummary.lastSaleAt));
  const startSelling = startSellingStep({
    hasOrders: panelTasks.hasOrders,
    tenantStatus: tenant.status,
    onboardingCompleted: tenant.onboarding_completed_at !== null,
    storefrontBlocked,
    anyProduct: setupChecklist.items.some((item) => item.key === "produtos" && item.completed),
    activeProducts: activeProducts ?? null,
  });
  const shopHref = storefrontHref(tenant.slug);
  const storeLink = `${getPublicEnv().NEXT_PUBLIC_SITE_URL}${shopHref}`;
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

      {startSelling ? (
        <div className="flex flex-col items-center rounded-xl border border-surface-container-highest bg-surface-container-lowest px-6 py-12 text-center" data-step={startSelling} data-testid="start-selling">
          <span aria-hidden="true" className="material-symbols-outlined mb-4 text-4xl text-on-surface-variant opacity-50">
            shopping_bag
          </span>
          <h2 className="mb-3 font-headline text-headline-sm text-on-surface">Comece a vender</h2>
          <p className="mb-6 max-w-lg font-body text-body-md text-on-surface-variant">
            {startSelling === "share"
              ? "Seus produtos já estão na loja. Compartilhe o link com seus clientes para receber os primeiros pedidos."
              : startSelling === "publish"
                ? "Seus produtos ainda não aparecem na loja: estão como rascunho ou pausados. Publique um produto para começar a receber pedidos."
                : "Cadastre seu primeiro produto para a loja começar a receber pedidos."}
          </p>
          {startSelling === "share" ? (
            <div className="flex w-full max-w-lg flex-col items-center gap-3">
              {/* JON-222 visual 6 — o link fica visível e selecionável (copia à mão sem JavaScript ou com a área de transferência bloqueada). */}
              <p className="w-full break-all rounded-lg border border-outline-variant bg-surface-container px-3 py-2 font-body text-body-sm text-on-surface" data-testid="start-selling-link">
                {storeLink}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <CopyButton copiedAnnouncement="Link da loja copiado." data-testid="start-selling-copy" failedNotice="Não deu para copiar. Selecione o link acima e copie." label="Copiar link da loja" value={storeLink} variant="primary" />
                <Button href={shopHref} rel="noopener noreferrer" target="_blank" variant="secondary">
                  Ver minha loja
                </Button>
              </div>
            </div>
          ) : (
            <Button data-testid="start-selling-action" href="/painel/produtos">
              {startSelling === "publish" ? "Publicar um produto" : "Adicionar meu primeiro produto"}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
