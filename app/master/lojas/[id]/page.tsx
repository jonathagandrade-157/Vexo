import { abandonedCartCountsForMaster, isAbandonedCartRecoveryEnabled } from "@/features/abandoned-carts/data";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ConfirmDialog } from "@/components/painel/confirm-dialog";
import { SendResetCodeButton } from "@/components/master/send-reset-code-button";
import { UnlockAccessButton } from "@/components/master/unlock-access-button";
import { TenantPlanDialog } from "@/components/master/tenant-plan-dialog";
import { listPlans } from "@/features/commercial/data";
import { formatPrice } from "@/features/products/format-price";
import { getCurrentPlatformAdmin } from "@/features/master/current-admin";
import { lockedUntilByEmail, lockedUntilFor } from "@/features/master/lockout-data";
import { sendOwnerResetCodeAction, unlockTenantOwnerAction } from "@/features/master/lockout-actions";
import { returnHref, safeMasterReturnPath } from "@/features/master/list-nav";
import { updateTenantStatusAction, type TenantNextStatus } from "@/features/master/tenants-actions";
import { listAuditLogsForMaster } from "@/features/master/audit-data";
import { ACTION_LABELS, AUDIT_ACTOR_TYPE_LABELS } from "@/features/master/audit-labels";
import { subscriptionMrrCents } from "@/features/master/attention";
import { DomainMasterActions } from "@/components/master/domain-master-actions";
import { OwnDeliveryZonesEditor } from "@/components/painel/own-delivery-zones-editor";
import { OwnDeliveryScheduleEditor } from "@/components/painel/own-delivery-schedule-editor";
import { OwnDeliveryDistanceEditor } from "@/components/painel/own-delivery-distance-editor";
import { saveOwnDeliveryDistanceAsMasterAction, saveOwnDeliveryScheduleAsMasterAction, saveOwnDeliveryZonesAsMasterAction } from "@/features/master/delivery-actions";
import { draftFromDefaults as distanceDraftFromDefaults, draftFromPayload as distanceDraftFromPayload } from "@/features/shipping/distance-draft";
import { readDistance } from "@/features/shipping/distance-save";
import { draftFromConfig, draftFromDefaults } from "@/features/shipping/schedule-draft";
import { readSchedule } from "@/features/shipping/schedule-save";
import { draftFromZone } from "@/features/shipping/zones-draft";
import { readZones } from "@/features/shipping/zones-save";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { countFeedProducts, feedStoreBaseUrl, isCatalogFeedEnabled } from "@/features/catalog-feed/data";
import { isPriceCalculatorEnabled } from "@/features/margin/calculator-data";
import { StatusBadge } from "@/components/ui/status-badge";
import { listTenantDomainsForMaster, vercelCredentialConfigured } from "@/features/master/domains-data";
import { canConnectToVercel, expectedRecordHints, masterDomainState } from "@/features/master/domains-view";
import { StoreHealthCard } from "@/components/master/store-health-card";
import { loadTenantHealth } from "@/features/master/health-data";
import { getTenantDetailForMaster, listTenantChannelsForMaster, listTenantInvoicesForMaster } from "@/features/master/tenants-data";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { segmentLabel } from "@/features/settings/segments";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Detalhe da loja — Only Seller Master" };

const STATUS_LABELS: Record<string, string> = {
  active: "Ativa",
  pending: "Pendente",
  suspended: "Suspensa",
  deleted: "Excluída",
};

/** Rótulo do `subscriptions.status` (Etapa 20.1) — mesmo vocabulário do banco, só traduzido para exibição. */
const SUBSCRIPTION_STATUS_LABELS: Record<string, string> = {
  trialing: "Em trial",
  active: "Ativa",
  past_due: "Pagamento pendente",
  suspended: "Suspensa",
  cancelled: "Cancelada",
  expired: "Expirada",
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return formatBrasilia(iso, "dateLong");
}

const TRIAL_STATUS_LABELS: Record<string, string> = { active: "Em andamento", expired: "Expirado", converted: "Convertido" };

const INVOICE_STATUS_LABELS: Record<string, string> = { PENDING: "Pendente", PAID: "Paga", FAILED: "Falhou", CANCELLED: "Cancelada", REFUNDED: "Reembolsada" };
const CHANNEL_STATUS_LABELS: Record<string, string> = { connected: "Conectado", needs_reconnection: "Precisa reconectar", disconnected: "Desconectado" };
const SYNC_STATUS_LABELS: Record<string, string> = { never: "Nunca sincronizou", running: "Sincronizando", succeeded: "Sincronização em dia", failed: "Última sincronização falhou", partial: "Sincronização parcial" };
const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ voltar?: string | string[] }>;
}

/** Mesma máquina de estados de `components/master/tenant-row.tsx` — mantida local (não compartilhada) porque aquele arquivo é `"use client"` e não pode ser importado por um Server Component para uma chamada direta. */
function nextStatusFor(status: string): { next: TenantNextStatus; label: string; done: string } | null {
  if (status === "pending") return { next: "active", label: "Ativar", done: "ativada" };
  if (status === "active") return { next: "suspended", label: "Suspender", done: "suspensa" };
  if (status === "suspended") return { next: "active", label: "Reativar", done: "reativada" };
  return null;
}

/** `/master/lojas/[id]` (Etapa 18) — visão completa de uma loja para o MASTER: dados, plano/trial, equipe, e a ação de mudança de status. */
export default async function MasterLojaDetalhePage({ params, searchParams }: PageProps) {
  const { id } = await params;
  // JON-197: volta para a mesma lista (filtro, busca e página) e para a linha desta loja.
  const returnPath = safeMasterReturnPath((await searchParams).voltar);
  const backLabel = returnPath.startsWith("/master/trials") ? "← Trials" : returnPath.startsWith("/master/metricas") ? "← Métricas" : returnPath === "/master" || returnPath.startsWith("/master?") ? "← Visão geral" : "← Lojas";
  const [admin, tenant, plans] = await Promise.all([getCurrentPlatformAdmin(), getTenantDetailForMaster(id), listPlans()]);
  if (!tenant) notFound();

  const canManage = admin?.role === "MASTER";
  const domains = await listTenantDomainsForMaster(id);
  const vercelReady = vercelCredentialConfigured();
  const domainsNow = new Date();
  const [catalogFeedOn, catalogFeedProducts, catalogFeedBase, calculatorOn, abandonedOn, abandonedCounts] = await Promise.all([
    isCatalogFeedEnabled(tenant.id),
    countFeedProducts(tenant.id),
    feedStoreBaseUrl(tenant.id, tenant.slug),
    isPriceCalculatorEnabled(tenant.id),
    isAbandonedCartRecoveryEnabled(tenant.id),
    abandonedCartCountsForMaster(tenant.id),
  ]);
  // F-1a — zonas de entrega própria da loja (lidas com a sessão de quem está vendo; a RLS deixa plataforma ler).
  const masterSupabase = await createSupabaseServerClient();
  const zonesInfo = await readZones(masterSupabase, tenant.id);
  const scheduleInfo = await readSchedule(masterSupabase, tenant.id);
  const distanceInfo = await readDistance(masterSupabase, tenant.id);
  const ownerLockedUntil = lockedUntilFor(await lockedUntilByEmail([tenant.ownerEmail]), tenant.ownerEmail);
  // Histórico e canais para toda a equipe; cobranças e MRR (valores financeiros) só para MASTER.
  const [history, channels, invoices, healthMap] = await Promise.all([
    listAuditLogsForMaster({ tenantId: tenant.id, page: 1 }),
    listTenantChannelsForMaster(tenant.id),
    canManage ? listTenantInvoicesForMaster(tenant.id) : Promise.resolve([]),
    loadTenantHealth([{ id: tenant.id, createdAt: tenant.createdAt, onboardingCompletedAt: tenant.onboardingCompletedAt, subscriptionStatus: tenant.subscription?.status ?? null }]),
  ]);
  const health = healthMap.get(tenant.id) ?? null;
  const mrrCents = canManage && tenant.subscription
    ? subscriptionMrrCents(tenant.subscription.status, tenant.subscription.billingCycle, { monthlyPrice: tenant.subscription.monthlyPrice, yearlyPrice: tenant.subscription.yearlyPrice })
    : null;
  const action = nextStatusFor(tenant.status);
  const activePlans = plans.filter((p) => p.is_active).map((p) => ({ id: p.id, name: p.name, monthlyPrice: p.monthly_price }));
  const subscriptionDate = tenant.subscription
    ? tenant.subscription.status === "trialing"
      ? { label: "Trial termina em", value: formatDate(tenant.subscription.trialEnd) }
      : { label: "Período atual termina em", value: formatDate(tenant.subscription.currentPeriodEnd) }
    : null;

  return (
    <div className="master-page-in mx-auto flex max-w-[900px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link
          className="w-fit rounded font-label text-label-sm text-on-surface-variant hover:text-tertiary"
          data-testid="master-tenant-back"
          href={returnHref(returnPath, tenant.id)}
          scroll={false}
        >
          {backLabel}
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-headline text-headline-md text-on-surface">{tenant.name}</h1>
            <p className="mt-1 font-body text-body-sm text-on-surface-variant">
              {segmentLabel(tenant.segment)} · /{tenant.slug} · criada em {formatDate(tenant.createdAt)}
            </p>
          </div>
          <span className="rounded-full bg-surface-container-highest px-3 py-1.5 font-label text-label-sm text-on-surface-variant">
            {STATUS_LABELS[tenant.status] ?? tenant.status}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5">
          <p className="font-label text-label-sm text-on-surface-variant">Proprietário</p>
          <p className="mt-2 font-body text-body-md text-on-surface">{tenant.ownerName ?? "—"}</p>
          <p className="font-body text-body-sm text-on-surface-variant">{tenant.ownerEmail ?? "—"}</p>
          {ownerLockedUntil ? (
            <div className="mt-3 flex flex-col items-start gap-2" data-testid="owner-access-locked">
              <p className="rounded-full bg-warning-bg px-3 py-1 font-label text-label-sm text-warning">
                Acesso bloqueado até {formatBrasilia(ownerLockedUntil, "dateTime")} por senhas erradas
              </p>
              {canManage ? <UnlockAccessButton action={unlockTenantOwnerAction.bind(null, tenant.id)} label={tenant.ownerName ?? "este proprietário"} /> : null}
            </div>
          ) : null}
          {canManage && tenant.ownerEmail ? (
            <div className="mt-3">
              <SendResetCodeButton action={sendOwnerResetCodeAction.bind(null, tenant.id)} label={tenant.ownerName ?? "o proprietário"} />
            </div>
          ) : null}
        </div>
        <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5">
          <p className="font-label text-label-sm text-on-surface-variant">Onboarding</p>
          <p className="mt-2 font-body text-body-md text-on-surface">
            {tenant.onboardingCompletedAt ? `Concluído em ${formatDate(tenant.onboardingCompletedAt)}` : "Pendente"}
          </p>
        </div>
        <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5">
          <p className="font-label text-label-sm text-on-surface-variant">Trial (cadastro)</p>
          <p className="mt-2 font-body text-body-md text-on-surface">
            {tenant.trialStatus
              ? `${TRIAL_STATUS_LABELS[tenant.trialStatus] ?? tenant.trialStatus} — término em ${formatDate(tenant.trialEndsAt)}`
              : "Sem trial"}
          </p>
        </div>
      </div>

      <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <p className="font-label text-label-sm text-on-surface-variant">Plano da loja</p>
          {canManage && tenant.subscription ? (
            <TenantPlanDialog currentPlanId={tenant.subscription.planId} plans={activePlans} tenantId={tenant.id} />
          ) : null}
        </div>
        {tenant.subscription ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <p className="font-body text-body-sm text-on-surface-variant">Plano atual</p>
              <p className="mt-1 font-body text-body-md text-on-surface">{tenant.subscription.planName}</p>
            </div>
            <div>
              <p className="font-body text-body-sm text-on-surface-variant">Status da assinatura</p>
              <p className="mt-1 font-body text-body-md text-on-surface">
                {SUBSCRIPTION_STATUS_LABELS[tenant.subscription.status] ?? tenant.subscription.status}
              </p>
            </div>
            <div>
              <p className="font-body text-body-sm text-on-surface-variant">Preço mensal</p>
              <p className="mt-1 font-body text-body-md text-on-surface">
                {tenant.subscription.monthlyPrice !== null ? `${formatPrice(tenant.subscription.monthlyPrice)}/mês` : "A definir"}
              </p>
            </div>
            <div>
              <p className="font-body text-body-sm text-on-surface-variant">Preço anual</p>
              <p className="mt-1 font-body text-body-md text-on-surface">
                {tenant.subscription.yearlyPrice !== null ? `${formatPrice(tenant.subscription.yearlyPrice)}/ano` : "A definir"}
              </p>
            </div>
            {subscriptionDate ? (
              <div>
                <p className="font-body text-body-sm text-on-surface-variant">{subscriptionDate.label}</p>
                <p className="mt-1 font-body text-body-md text-on-surface">{subscriptionDate.value}</p>
              </div>
            ) : null}
          </div>
        ) : (
          <p className="font-body text-body-sm text-on-surface-variant">Esta loja ainda não possui uma assinatura configurada.</p>
        )}
      </div>

      <StoreHealthCard health={health} />

      {canManage ? (
        <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="master-tenant-billing">
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
            <p className="font-label text-label-sm text-on-surface-variant">Cobranças da assinatura</p>
            <p className="font-body text-body-sm text-on-surface-variant" data-testid="master-tenant-mrr">
              MRR desta loja: {mrrCents === null ? "fora do MRR (assinatura não está ativa ou o plano não tem preço)" : BRL.format(mrrCents / 100)}
            </p>
          </div>
          {invoices.length === 0 ? (
            <p className="font-body text-body-sm text-on-surface-variant">Nenhuma cobrança registrada.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-surface-container-highest/60">
              {invoices.map((invoice) => (
                <li className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="master-tenant-invoice" key={invoice.id}>
                  <span className="font-body text-body-sm text-on-surface">
                    {INVOICE_STATUS_LABELS[invoice.status] ?? invoice.status} · vence em {formatDate(invoice.dueAt)}
                  </span>
                  <span className="font-body text-body-sm tabular-nums text-on-surface">{BRL.format(invoice.amountCents / 100)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="master-tenant-channels">
        <p className="mb-4 font-label text-label-sm text-on-surface-variant">Canais de venda</p>
        {channels.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum canal conectado.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest/60">
            {channels.map((channel) => {
              const bad = channel.status === "needs_reconnection" || channel.syncStatus === "failed";
              return (
                <li className="flex flex-wrap items-center justify-between gap-2 py-2" key={channel.channel}>
                  <span className="font-body text-body-sm text-on-surface">{CHANNEL_LABELS[channel.channel as keyof typeof CHANNEL_LABELS] ?? channel.channel}</span>
                  <span className={`font-body text-body-sm ${bad ? "text-error" : "text-on-surface-variant"}`}>
                    {CHANNEL_STATUS_LABELS[channel.status] ?? channel.status} · {SYNC_STATUS_LABELS[channel.syncStatus] ?? channel.syncStatus}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <section aria-labelledby="loja-dominios" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="store-domains">
        <h2 className="mb-1 font-label text-label-sm text-on-surface-variant" id="loja-dominios">
          Domínios
        </h2>
        {domains.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="store-domains-empty">
            Esta loja não tem domínio próprio. Abre no endereço padrão.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest/50">
            {domains.map((row) => {
              const state = masterDomainState(row, domainsNow);
              return (
                <li className="grid gap-3 py-4 md:grid-cols-12 md:items-start" data-domain={row.domain} data-state={state.key} data-testid="store-domain-row" key={row.id}>
                  <div className="flex flex-col gap-2 md:col-span-7">
                    <p className="break-all font-label text-label-md text-on-surface">{row.domain}</p>
                    <div className="flex flex-col items-start gap-1">
                      <StatusBadge badge={state.key} tone={state.tone}>
                        {state.label}
                      </StatusBadge>
                      <p className="font-body text-body-sm text-on-surface-variant">{state.reason}</p>
                    </div>
                    <ul aria-label={`Registros esperados de ${row.domain}`} className="flex flex-col gap-0.5 font-body text-body-sm text-on-surface-variant" data-testid="store-domain-records">
                      {expectedRecordHints(row.domain).map((record) => (
                        <li key={`${record.type}-${record.host}`}>
                          <span className="font-label text-on-surface">{record.type}</span> em <span className="font-label text-on-surface">{record.host}</span> — {record.note}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div className="md:col-span-5 md:justify-self-end">
                    {canManage ? <DomainMasterActions canConnect={canConnectToVercel(row) && vercelReady} domain={row.domain} domainId={row.id} /> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="loja-catalogo" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="store-catalog-feed">
        <h2 className="mb-1 font-label text-label-sm text-on-surface-variant" id="loja-catalogo">
          Catálogo para Google e Instagram
        </h2>
        <div className="flex flex-col items-start gap-1">
          <StatusBadge badge={catalogFeedOn ? "on" : "off"} tone={catalogFeedOn ? "success" : "neutral"}>
            {catalogFeedOn ? "Liberado pelo plano" : "Fora do plano"}
          </StatusBadge>
          <p className="font-body text-body-sm text-on-surface-variant">
            {catalogFeedProducts === 1 ? "1 produto ativo" : `${catalogFeedProducts} produtos ativos`}.{" "}
            {catalogFeedOn ? "O arquivo está no ar no endereço abaixo." : "O arquivo responde «indisponível» enquanto o plano não incluir o recurso."}
          </p>
          <p className="break-all font-label text-label-md text-on-surface" data-testid="store-catalog-feed-url">
            {catalogFeedBase}/catalogo.xml
          </p>
          <p className="font-body text-body-sm text-on-surface-variant">
            {canManage ? "Para liberar ou retirar, use a matriz em Planos. A mudança fica na auditoria." : "Somente leitura: quem altera a matriz é o MASTER."}
          </p>
        </div>
      </section>

      <section aria-labelledby="loja-entrega" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="store-own-delivery">
        <h2 className="mb-1 font-label text-label-sm text-on-surface-variant" id="loja-entrega">
          Entrega
        </h2>
        {!zonesInfo.available ? (
          <p className="font-body text-body-sm text-on-surface-variant">As zonas de entrega própria ainda não estão disponíveis neste ambiente.</p>
        ) : !zonesInfo.featureEnabled ? (
          <div className="flex flex-col items-start gap-1">
            <StatusBadge badge="off" tone="neutral">Fora do plano</StatusBadge>
            <p className="font-body text-body-sm text-on-surface-variant">
              A entrega própria por região não está no plano desta loja, então a opção não aparece para os clientes. {canManage ? "Para liberar, use a matriz em Planos." : "Somente leitura: quem altera a matriz é o MASTER."}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p className="font-body text-body-sm text-on-surface-variant">
              {canManage ? "Zonas, preços, prazos, pedido mínimo e frete grátis da entrega própria desta loja. Toda alteração exige um motivo e fica na auditoria; o lojista vê «ajustado pela plataforma»." : "Somente leitura: quem altera é o MASTER."}
            </p>
            <OwnDeliveryZonesEditor
              action={saveOwnDeliveryZonesAsMasterAction}
              adjustedByPlatformAt={null}
              canManage={canManage}
              initial={zonesInfo.zones.map(draftFromZone)}
              requireReason
              tenantId={tenant.id}
              testId="master-own-delivery-zones"
            />
            {distanceInfo.available ? (
              distanceInfo.featureEnabled ? (
                <OwnDeliveryDistanceEditor
                  action={saveOwnDeliveryDistanceAsMasterAction}
                  adjustedByPlatformAt={distanceInfo.adjustedByPlatformAt}
                  canManage={canManage}
                  initial={distanceInfo.config ? distanceDraftFromPayload(distanceInfo.config) : distanceDraftFromDefaults(distanceInfo.limits)}
                  limits={distanceInfo.limits}
                  requireReason
                  storeAddressOk={distanceInfo.storeAddressOk}
                  tenantId={tenant.id}
                  testId="master-own-delivery-distance"
                />
              ) : (
                <div className="flex flex-col items-start gap-1" data-testid="master-own-delivery-distance-off">
                  <StatusBadge badge="off" tone="neutral">Preço por distância fora do plano</StatusBadge>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    O preço por distância entre cidades não está no plano desta loja. {canManage ? "Para liberar, use a matriz em Planos." : ""}
                  </p>
                </div>
              )
            ) : null}
            {scheduleInfo.available ? (
              scheduleInfo.featureEnabled ? (
                <OwnDeliveryScheduleEditor
                  action={saveOwnDeliveryScheduleAsMasterAction}
                  canManage={canManage}
                  initial={scheduleInfo.config ? draftFromConfig(scheduleInfo.config) : draftFromDefaults(scheduleInfo.platform)}
                  platform={scheduleInfo.platform}
                  requireReason
                  tenantId={tenant.id}
                  testId="master-own-delivery-schedule"
                />
              ) : (
                <div className="flex flex-col items-start gap-1" data-testid="master-own-delivery-schedule-off">
                  <StatusBadge badge="off" tone="neutral">Agendamento fora do plano</StatusBadge>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    O agendamento de dia e horário da entrega própria não está no plano desta loja. {canManage ? "Para liberar, use a matriz em Planos." : ""}
                  </p>
                </div>
              )
            ) : null}
          </div>
        )}
      </section>

      <section aria-labelledby="loja-calculadora" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="store-price-calculator">
        <h2 className="mb-1 font-label text-label-sm text-on-surface-variant" id="loja-calculadora">
          Calculadora de preço e lucro
        </h2>
        <div className="flex flex-col items-start gap-1">
          <StatusBadge badge={calculatorOn ? "on" : "off"} tone={calculatorOn ? "success" : "neutral"}>
            {calculatorOn ? "Liberada pelo plano" : "Fora do plano"}
          </StatusBadge>
          <p className="font-body text-body-sm text-on-surface-variant">
            {calculatorOn ? "A loja vê a calculadora em Financeiro e os atalhos «Simular preço»." : "A tela avisa que o recurso não está no plano e os atalhos não aparecem."} Só lê o custo e as taxas da própria loja; não grava nada.
          </p>
          <p className="font-body text-body-sm text-on-surface-variant">
            {canManage ? "Para liberar ou retirar, use a matriz em Planos. A mudança fica na auditoria." : "Somente leitura: quem altera a matriz é o MASTER."}
          </p>
        </div>
      </section>

      <section aria-labelledby="loja-carrinhos" className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="store-abandoned-carts">
        <h2 className="mb-1 font-label text-label-sm text-on-surface-variant" id="loja-carrinhos">
          Recuperação de carrinho abandonado
        </h2>
        <div className="flex flex-col items-start gap-1">
          <StatusBadge badge={abandonedOn ? "on" : "off"} tone={abandonedOn ? "success" : "neutral"}>
            {abandonedOn ? "Liberada pelo plano" : "Fora do plano"}
          </StatusBadge>
          <p className="font-body text-body-sm text-on-surface-variant">
            {abandonedOn
              ? "O checkout da loja mostra o aceite do lembrete e o painel mostra a tela Carrinhos abandonados."
              : "O checkout não mostra o aceite, o painel avisa que o recurso não está no plano e o link de retomada deixa de funcionar."}
          </p>
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="store-abandoned-carts-counts">
            Carrinhos registrados com aceite: {abandonedCounts.registered} · lembrados: {abandonedCounts.reminded} · viraram pedido: {abandonedCounts.ordered}. O suporte vê só as contagens, nunca
            o contato do cliente.
          </p>
          <p className="font-body text-body-sm text-on-surface-variant">
            {canManage ? "Para liberar ou retirar, use a matriz em Planos. A mudança fica na auditoria." : "Somente leitura: quem altera a matriz é o MASTER."}
          </p>
        </div>
      </section>

      <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5">
        <p className="mb-4 font-label text-label-sm text-on-surface-variant">Equipe</p>
        <div className="flex flex-col gap-3">
          {tenant.members.length === 0 ? (
            <p className="font-body text-body-sm text-on-surface-variant">Nenhum membro ativo.</p>
          ) : (
            tenant.members.map((member) => (
              <div className="flex items-center justify-between gap-4" key={member.userId}>
                <div>
                  <p className="font-body text-body-sm text-on-surface">{member.fullName ?? "—"}</p>
                  <p className="font-body text-body-sm text-on-surface-variant">{member.email ?? "—"}</p>
                </div>
                <span className="font-label text-label-sm text-on-surface-variant">{member.roleKey}</span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="master-tenant-history">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-label text-label-sm text-on-surface-variant">Histórico de auditoria</p>
          <Link className="font-label text-label-sm text-tertiary underline underline-offset-2" href="/master/auditoria">
            Ver toda a auditoria
          </Link>
        </div>
        {history.logs.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum evento registrado para esta loja.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest/60">
            {history.logs.slice(0, 10).map((log) => (
              <li className="flex flex-col gap-0.5 py-2 sm:flex-row sm:items-center sm:justify-between" data-testid="master-tenant-history-item" key={log.id}>
                <span className="font-body text-body-sm font-medium text-on-surface">{ACTION_LABELS[log.action] ?? log.action}</span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  {log.actorName ?? AUDIT_ACTOR_TYPE_LABELS[log.actorType] ?? log.actorType} · {formatBrasilia(log.createdAt, "dateTime")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {canManage && action ? (
        <div className="flex justify-end">
          <ConfirmDialog
            confirmLabel={action.label}
            description={`Tem certeza que deseja ${action.label.toLowerCase()} a loja "${tenant.name}"?`}
            onConfirm={updateTenantStatusAction.bind(null, tenant.id, action.next)}
            successMessage={`Loja "${tenant.name}" ${action.done}.`}
            title={`${action.label} loja`}
            trigger={
              <span className="rounded-lg bg-tertiary-container px-5 py-2.5 font-label text-label-md text-on-tertiary-container transition-opacity hover:opacity-90">
                {action.label}
              </span>
            }
          />
        </div>
      ) : null}
    </div>
  );
}
