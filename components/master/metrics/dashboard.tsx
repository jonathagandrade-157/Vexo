import Link from "next/link";
import type { ReactNode } from "react";

import { BarChart, Funnel, HBarList, Legend, LineChart, type ChartSeries, type HBarRow } from "@/components/master/metrics/charts";
import { ChartCard } from "@/components/master/metrics/chart-card";
import { formatDays, formatInt, formatMoney, formatMoneyCompact, formatPercentDecimal, formatVariation, variationTone, type Tone } from "@/components/master/metrics/format";
import { Icon } from "@/components/ui/icon";
import { tenantDetailHref } from "@/features/master/list-nav";
import { HEALTH_BAND_LABELS, HEALTH_BAND_SLUGS, HEALTH_BANDS } from "@/features/master/health";
import type { MetricsReport } from "@/features/master/metrics/data";
import { CHANNEL_FILTER_LABELS, crossFilterHref, monthLabel, type ChannelFilter, type CrossDimension } from "@/features/master/metrics/filters";
import { chartTable, type ChartKey } from "@/features/master/metrics/tables";
import { variation, type Variation } from "@/features/master/metrics/formulas";

/**
 * JON-266 G — o painel de métricas do MASTER: cinco seções (receita, lojas, trial e ativação, GMV, saúde operacional) mais a
 * saúde das lojas (K4) e a lista do que ainda não dá para medir. Server Component: tudo sai calculado no servidor.
 * Cada número mostra o valor, a variação contra o período anterior e a fonte (a fórmula completa fica em "Como calculamos").
 */

function Kpi({
  id,
  label,
  value,
  variation,
  days,
  tone = "up-good",
  source,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  variation?: Variation;
  days: number;
  tone?: Tone;
  source: string;
  hint?: string;
}) {
  const v = variation ? variationTone(variation, tone) : "neutral";
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-panel p-4" data-testid={`kpi-${id}`}>
      <p className="font-label text-label-md text-on-surface-variant">{label}</p>
      <p className="font-headline text-headline-md tabular-nums text-on-surface" data-testid={`kpi-${id}-value`}>
        {value}
      </p>
      {variation ? (
        <p className={`font-body text-body-sm ${v === "good" ? "text-success" : v === "bad" ? "text-critical" : "text-on-surface-variant"}`} data-testid={`kpi-${id}-variation`}>
          {formatVariation(variation, days)}
        </p>
      ) : hint ? (
        <p className="font-body text-body-sm text-on-surface-variant">{hint}</p>
      ) : null}
      <p className="font-body text-body-sm text-on-surface-variant" data-testid={`kpi-${id}-source`}>
        Fonte: {source}
      </p>
    </div>
  );
}

function Pending({ label, reason }: { label: string; reason: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-dashed border-line bg-panel p-4" data-testid="kpi-pending">
      <p className="font-label text-label-md text-on-surface-variant">{label}</p>
      <p className="font-headline text-headline-sm text-on-surface">Sem dado</p>
      <p className="font-body text-body-sm text-on-surface-variant">Precisa de view ou RPC (janela): {reason}</p>
    </div>
  );
}

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-4" data-testid={`metrics-section-${id}`}>
      <div>
        <h2 className="font-headline text-headline-md text-on-surface" id={`${id}-heading`}>
          {title}
        </h2>
        {intro ? <p className="mt-1 font-body text-body-md text-on-surface-variant">{intro}</p> : null}
      </div>
      {children}
    </section>
  );
}

const KPI_GRID = "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4";
const CARD_GRID = "grid grid-cols-1 gap-4 lg:grid-cols-12";

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2 font-body text-body-sm text-on-surface" data-testid="metrics-warning" role="status">
      <Icon className="mt-0.5 shrink-0 text-warning" name="warning" size={16} />
      <span>{children}</span>
    </p>
  );
}

export function MetricsDashboard({ report }: { report: MetricsReport }) {
  const { filters, months, period } = report;
  const labels = months.map(monthLabel);
  const days = period.days;
  const href = (dimension: CrossDimension, value: string) => crossFilterHref(filters, dimension, value);
  const table = (key: ChartKey) => chartTable(key, report);
  const planIdByName = new Map(report.options.plans.map((p) => [p.name, p.id]));
  const { revenue, stores, activation, gmv, operations, health } = report;
  const trialStarted = activation.cohorts.reduce((sum, c) => sum + c.started, 0);
  const trialConverted = activation.cohorts.reduce((sum, c) => sum + c.converted, 0);

  const planSeries: ChartSeries[] = revenue.byPlan.plans.map((plan) => {
    const id = planIdByName.get(plan);
    return { key: plan, name: plan, values: revenue.byPlan.values[plan] ?? [], href: id ? href("plan", id) : undefined, active: id ? filters.plan === id : undefined };
  });
  const channelSeries: ChartSeries[] = gmv.byChannel.channels.map((channel) => ({
    key: channel,
    name: CHANNEL_FILTER_LABELS[channel as ChannelFilter] ?? channel,
    values: gmv.byChannel.values[channel] ?? [],
    href: href("channel", channel),
    active: filters.channel === channel,
  }));
  const segmentRows: HBarRow[] = stores.bySegment.map((row) => ({
    key: row.key,
    label: row.key,
    value: row.count,
    valueLabel: formatInt(row.count),
    href: row.key === "Sem segmento" ? undefined : href("segment", row.key),
    active: filters.segment === row.key,
  }));
  const planRows: HBarRow[] = stores.byPlan.map((row) => {
    const id = planIdByName.get(row.key);
    return { key: row.key, label: row.key, value: row.count, valueLabel: formatInt(row.count), href: id ? href("plan", id) : undefined, active: id ? filters.plan === id : false };
  });

  return (
    <div className="flex flex-col gap-10" data-testid="metrics-dashboard">
      <p className="font-body text-body-md text-on-surface-variant" data-testid="metrics-scope-note">
        {period.label}, comparado com os {days} dias anteriores. {formatInt(report.cohortSize)} de {formatInt(report.totalStores)} {report.totalStores === 1 ? "loja" : "lojas"} neste recorte.
      </p>
      {revenue.truncated || gmv.truncated ? <Warning>A leitura passou do limite de 20 mil linhas e os totais podem estar incompletos. Reduza o período ou use um filtro. O número exato precisa de view (janela).</Warning> : null}

      {/* ─── 1. Receita da plataforma ─────────────────────────────────────────── */}
      <Section id="receita" intro="O que a plataforma cobra das lojas." title="Receita da plataforma">
        <div className={KPI_GRID}>
          <Kpi days={days} hint={revenue.mrr.withoutPrice > 0 ? `${revenue.mrr.withoutPrice} assinatura(s) ativa(s) sem preço no plano ficam fora` : "Hoje, assinaturas ativas"} id="mrr" label="MRR" source="subscriptions.status + plans.monthly_price / yearly_price" value={formatMoney(revenue.mrr.cents)} />
          <Kpi days={days} hint="MRR × 12, projeção com as assinaturas de hoje" id="arr" label="ARR" source="MRR × 12" value={formatMoney(revenue.mrr.cents * 12)} />
          <Kpi days={days} hint={revenue.arpuCents === null ? "Nenhuma assinatura paga no recorte" : `${revenue.mrr.counted} assinatura(s) paga(s)`} id="arpu" label="ARPU" source="MRR ÷ assinaturas que entraram no MRR" value={revenue.arpuCents === null ? "Sem dado" : formatMoney(revenue.arpuCents)} />
          <Kpi days={days} id="received" label="Recebido no período" source="billing_invoices.amount (PAID, paid_at)" value={formatMoney(revenue.received.current)} variation={revenue.received.variation} />
          <Kpi days={days} id="new-mrr" label="MRR novo" source="subscriptions.created_at + preço do plano" value={formatMoney(revenue.newMrr.current)} variation={revenue.newMrr.variation} />
          <Kpi days={days} id="lost-mrr" label="MRR perdido" source="subscriptions.cancelled_at + preço do plano" tone="up-bad" value={formatMoney(revenue.lostMrr.current)} variation={revenue.lostMrr.variation} />
          <Pending label="MRR de upgrade" reason="o banco guarda só o plano atual, sem histórico de troca" />
        </div>
        <div className={CARD_GRID}>
          <ChartCard chartKey="mrr" filters={filters} formula="Por loja, a fatura paga mais recente cujo período cobre o último instante do mês (anual ÷ 12). Uma fatura por loja por mês." id="mrr" source="billing_invoices (status, period_start, period_end, amount, billing_cycle)" table={table("mrr")} title="MRR por mês" wide>
            <LineChart ariaLabel="MRR por mês" format={formatMoneyCompact} labels={labels} series={[{ key: "mrr", name: "MRR", values: revenue.mrrSeries }]} />
          </ChartCard>
          <ChartCard chartKey="receita_plano" filters={filters} formula="Faturas pagas somadas pelo mês do pagamento e pelo plano gravado na fatura (quem trocou de plano aparece nos dois)." id="receita-plano" note="Clique numa barra para filtrar pelo plano." source="billing_invoices (status PAID, paid_at, plan_name_snapshot, amount)" table={table("receita_plano")} title="Receita por plano" wide>
            <BarChart ariaLabel="Receita por plano, por mês" axisFormat={formatMoneyCompact} format={formatMoney} labels={labels} mode="stacked" series={planSeries} />
            <Legend items={planSeries} />
          </ChartCard>
          <ChartCard chartKey="faturas" filters={filters} formula="Pagas: paid_at no período. Falhadas: failed_at no período. Em aberto: PENDING vencidas até o fim do período." id="faturas" source="billing_invoices (status, paid_at, failed_at, due_at, amount)" table={table("faturas")} title="Faturas: pagas, falhadas e em aberto">
            <HBarList
              ariaLabel="Faturas do período"
              rows={[
                { key: "paid", label: "Pagas", value: revenue.invoices.current.paid.count, valueLabel: `${formatInt(revenue.invoices.current.paid.count)} · ${formatMoney(revenue.invoices.current.paid.cents)}`, note: formatVariation(variation(revenue.invoices.current.paid.count, revenue.invoices.previous.paid.count), days) },
                { key: "failed", label: "Falhadas", value: revenue.invoices.current.failed.count, valueLabel: `${formatInt(revenue.invoices.current.failed.count)} · ${formatMoney(revenue.invoices.current.failed.cents)}`, note: formatVariation(variation(revenue.invoices.current.failed.count, revenue.invoices.previous.failed.count), days) },
                { key: "open", label: "Em aberto", value: revenue.invoices.current.open.count, valueLabel: `${formatInt(revenue.invoices.current.open.count)} · ${formatMoney(revenue.invoices.current.open.cents)}` },
              ]}
            />
          </ChartCard>
        </div>
      </Section>

      {/* ─── 2. Lojas ─────────────────────────────────────────────────────────── */}
      <Section id="lojas" intro="Quantas lojas a plataforma tem e quantas saem." title="Lojas">
        <div className={KPI_GRID}>
          <Kpi days={days} hint="Hoje, sem assinatura cancelada" id="active" label="Lojas ativas" source="tenants (status) + subscriptions.cancelled_at" value={formatInt(stores.active)} />
          <Kpi days={days} id="created" label="Lojas novas" source="tenants.created_at" value={formatInt(stores.created.current)} variation={stores.created.variation} />
          <Kpi days={days} id="cancelled" label="Lojas canceladas" source="subscriptions.cancelled_at" tone="up-bad" value={formatInt(stores.cancelled.current)} variation={stores.cancelled.variation} />
          <Kpi
            days={days}
            hint={stores.churn.percent === null ? "Nenhuma loja ativa no início do período" : `${stores.churn.cancelled} de ${stores.churn.base} lojas ativas no início${stores.churn.previousPercent === null ? "" : ` · período anterior: ${formatPercentDecimal(stores.churn.previousPercent)}`}`}
            id="churn"
            label="Churn"
            source="cancelamentos ÷ lojas ativas no início do período"
            value={formatPercentDecimal(stores.churn.percent)}
          />
          <Pending label="Lojas sem acesso há 14 dias ou mais" reason="o último acesso fica em auth.users, que o painel não lê" />
        </div>
        <div className={CARD_GRID}>
          <ChartCard chartKey="lojas_mes" filters={filters} formula="Ativa no fim do mês: criada até lá e sem cancelamento de assinatura até lá. Novas por created_at, canceladas por cancelled_at." id="lojas-mes" source="tenants.created_at, subscriptions.cancelled_at" table={table("lojas_mes")} title="Lojas ativas, novas e canceladas por mês" wide>
            <BarChart
              ariaLabel="Lojas ativas, novas e canceladas por mês"
              format={formatInt}
              labels={labels}
              mode="grouped"
              series={[
                { key: "active", name: "Ativas no fim do mês", values: stores.monthly.map((s) => s.active) },
                { key: "created", name: "Novas", values: stores.monthly.map((s) => s.created) },
                { key: "cancelled", name: "Canceladas", values: stores.monthly.map((s) => s.cancelled) },
              ]}
            />
            <Legend items={[{ key: "active", name: "Ativas no fim do mês" }, { key: "created", name: "Novas" }, { key: "cancelled", name: "Canceladas" }]} />
          </ChartCard>
          <ChartCard chartKey="lojas_segmento" filters={filters} formula="Contagem de lojas do recorte por business_type." id="lojas-segmento" note="Clique num segmento para filtrar." source="tenants.business_type" table={table("lojas_segmento")} title="Lojas por segmento">
            <HBarList ariaLabel="Lojas por segmento" rows={segmentRows} testId="chart-segments" />
          </ChartCard>
          <ChartCard chartKey="lojas_plano" filters={filters} formula="Contagem de lojas do recorte pelo plano atual da assinatura." id="lojas-plano" note="Clique num plano para filtrar." source="subscriptions.plan_id → plans.name" table={table("lojas_plano")} title="Lojas por plano">
            <HBarList ariaLabel="Lojas por plano" colorIndex={1} rows={planRows} testId="chart-plans" />
          </ChartCard>
        </div>
      </Section>

      {/* ─── 3. Trial e ativação ──────────────────────────────────────────────── */}
      <Section id="ativacao" intro="Do cadastro à primeira venda e ao pagamento." title="Trial e ativação">
        <div className={KPI_GRID}>
          <Kpi
            days={days}
            hint={trialStarted === 0 ? "Nenhum trial começou nos meses mostrados" : `${formatInt(trialConverted)} de ${formatInt(trialStarted)} trials dos últimos ${months.length} meses`}
            id="trial-conversion"
            label="Conversão trial → pago"
            source="trial_records.started_at + subscriptions.status (ativa ou em atraso)"
            value={trialStarted === 0 ? "Sem dado" : formatPercentDecimal((trialConverted / trialStarted) * 100)}
          />
          <Kpi days={days} hint={activation.medianDaysToFirstSale === null ? "Nenhuma das lojas novas vendeu ainda" : "Só das lojas novas que já venderam"} id="first-sale" label="Tempo até a primeira venda (mediana)" source="tenants.created_at até o primeiro pedido do site ou marketplace" value={formatDays(activation.medianDaysToFirstSale)} />
        </div>
        <div className={CARD_GRID}>
          <ChartCard chartKey="funil" filters={filters} formula="Lojas criadas no período; cada etapa só conta quem passou pela anterior: publicada (onboarding concluído), com produto, com venda, pagante." id="funil" note={activation.funnelTruncated ? "Leitura incompleta: precisa de view (janela)." : "Vendas do balcão não entram (precisa de RPC, janela)."} source="tenants, tenants.onboarding_completed_at, products, orders, sales_channel_orders, subscriptions.status" table={table("funil")} title="Funil de ativação">
            <Funnel ariaLabel="Funil de ativação" rows={activation.funnel} />
          </ChartCard>
          <ChartCard chartKey="coorte_trial" filters={filters} formula="Coorte = lojas que começaram o trial no mês; convertida = hoje com assinatura ativa ou em atraso." id="coorte" source="trial_records.started_at + subscriptions.status" table={table("coorte_trial")} title="Conversão do trial por coorte" wide>
            <BarChart
              ariaLabel="Conversão do trial por coorte do mês"
              format={formatInt}
              labels={labels}
              mode="grouped"
              series={[
                { key: "started", name: "Começaram o trial", values: activation.cohorts.map((c) => c.started) },
                { key: "converted", name: "Viraram pagantes", values: activation.cohorts.map((c) => c.converted) },
              ]}
            />
            <Legend items={[{ key: "started", name: "Começaram o trial" }, { key: "converted", name: "Viraram pagantes" }]} />
          </ChartCard>
        </div>
      </Section>

      {/* ─── 4. GMV das lojas ─────────────────────────────────────────────────── */}
      <Section id="gmv" intro="O que as lojas vendem por dentro da plataforma (não é receita da Only Seller)." title="O que as lojas vendem (GMV)">
        {filters.channel === "balcao" ? <Warning>Balcão: precisa de RPC (janela). A tabela de vendas do balcão não tem leitura para a plataforma, então este canal não aparece em nenhum número.</Warning> : null}
        <div className={KPI_GRID}>
          <Kpi days={days} id="gmv" label="GMV das lojas" source="orders.total + sales_channel_orders.paid_amount (pago a entregue)" value={formatMoney(gmv.totals.current.cents)} variation={variation(gmv.totals.current.cents, gmv.totals.previous.cents)} />
          <Kpi days={days} id="orders" label="Pedidos" source="orders + sales_channel_orders (pago a entregue)" value={formatInt(gmv.totals.current.orders)} variation={variation(gmv.totals.current.orders, gmv.totals.previous.orders)} />
          <Kpi days={days} hint={gmv.totals.current.ticketCents === null ? "Nenhum pedido no período" : undefined} id="ticket" label="Ticket médio" source="GMV ÷ pedidos" value={gmv.totals.current.ticketCents === null ? "Sem dado" : formatMoney(gmv.totals.current.ticketCents)} variation={gmv.totals.current.ticketCents !== null && gmv.totals.previous.ticketCents !== null ? variation(gmv.totals.current.ticketCents, gmv.totals.previous.ticketCents) : undefined} />
          <Pending label="Vendas do balcão" reason="a tabela de vendas do balcão não tem leitura para a plataforma" />
        </div>
        <div className={CARD_GRID}>
          <ChartCard chartKey="gmv_canal" filters={filters} formula="Pedidos pagos, em preparo, enviados ou entregues, somados pelo mês e pelo canal. Marketplace: valor pago (ou total) em BRL." id="gmv-canal" note="Clique numa barra para filtrar pelo canal." source="orders.total, sales_channel_orders.paid_amount / total_amount" table={table("gmv_canal")} title="GMV por canal e por mês" wide>
            <BarChart ariaLabel="GMV por canal, por mês" axisFormat={formatMoneyCompact} format={formatMoney} labels={labels} mode="stacked" series={channelSeries} />
            <Legend items={channelSeries} />
          </ChartCard>
          <ChartCard chartKey="top_lojas" filters={filters} formula="As 10 lojas com maior GMV no período." id="top-lojas" note="Clique numa loja para filtrar." source="orders + sales_channel_orders agrupados por tenant_id" table={table("top_lojas")} title="Top 10 lojas por GMV">
            <HBarList
              ariaLabel="Top 10 lojas por GMV"
              rows={gmv.top.map((row) => ({ key: row.id, label: row.name, value: row.cents, valueLabel: formatMoney(row.cents), note: `${formatInt(row.orders)} ${row.orders === 1 ? "pedido" : "pedidos"}`, href: href("store", row.id), active: filters.store === row.id }))}
              testId="chart-top-stores"
            />
          </ChartCard>
          <ChartCard chartKey="top_segmentos" filters={filters} formula="GMV do período somado pelo segmento (business_type) da loja." id="top-segmentos" note="Clique num segmento para filtrar." source="orders + sales_channel_orders × tenants.business_type" table={table("top_segmentos")} title="Segmentos por GMV">
            <HBarList
              ariaLabel="Segmentos por GMV"
              colorIndex={2}
              rows={gmv.topSegments.map((row) => ({ key: row.key, label: row.key, value: row.cents, valueLabel: formatMoney(row.cents), note: `${formatInt(row.orders)} ${row.orders === 1 ? "pedido" : "pedidos"}`, href: row.key === "Sem segmento" ? undefined : href("segment", row.key), active: filters.segment === row.key }))}
              testId="chart-top-segments"
            />
          </ChartCard>
        </div>
      </Section>

      {/* ─── 5. Saúde operacional e saúde das lojas ──────────────────────────── */}
      <Section id="saude" intro="O que está quebrado agora e quais lojas estão esfriando." title="Saúde operacional">
        <div className={KPI_GRID}>
          <Kpi days={days} hint={`${formatInt(operations.channelErrors.stores)} ${operations.channelErrors.stores === 1 ? "loja" : "lojas"}`} id="channel-errors" label="Canais com erro de sincronização" source="sales_channel_connections (status, sync_status)" value={formatInt(operations.channelErrors.connections)} />
          <Kpi days={days} hint={operations.failedPayments.count > 0 ? formatMoney(operations.failedPayments.cents) : undefined} id="failed-payments" label="Pagamentos de assinatura falhados" source="billing_invoices (FAILED, failed_at)" value={formatInt(operations.failedPayments.count)} />
          <Kpi days={days} hint="Loja com canal conectado e nenhuma regra de taxa" id="no-fee-rule" label="Lojas sem regra de taxa (margem)" source="sales_channel_connections × margin_fee_rules" value={formatInt(operations.storesWithoutFeeRule)} />
        </div>
        <div className={CARD_GRID}>
          <ChartCard chartKey="saude" filters={filters} formula="Nota de 0 a 100 por loja (ver lista de lojas). Saudável 75 ou mais, Atenção 50 a 74, Em risco abaixo de 50." id="saude-faixas" note={health.capped ? `Nota calculada para as ${health.evaluated} lojas mais recentes do recorte.` : "Vendas do balcão e último acesso não entram na nota (precisa de RPC, janela)."} source="orders, sales_channel_orders, products, sales_channel_connections, billing_invoices, tenants" table={table("saude")} title="Distribuição da saúde das lojas">
            <HBarList
              ariaLabel="Lojas por faixa de saúde"
              rows={HEALTH_BANDS.map((band) => ({ key: band, label: HEALTH_BAND_LABELS[band], value: health.distribution[band], valueLabel: formatInt(health.distribution[band]), href: `/master/lojas?saude=${HEALTH_BAND_SLUGS[band]}` }))}
              testId="chart-health"
            />
            <p className="font-body text-body-sm text-on-surface-variant" data-testid="health-history-pending">
              Evolução da nota ao longo do tempo: precisa de view (janela). A nota é calculada na hora e não há histórico gravado.
            </p>
          </ChartCard>
          <ChartCard chartKey="lojas_vendendo" filters={filters} formula="Lojas do recorte com pelo menos um pedido (site ou marketplace) em cada mês." id="lojas-vendendo" source="orders + sales_channel_orders (tenant_id distintos por mês)" table={table("lojas_vendendo")} title="Lojas vendendo por mês" wide>
            <LineChart ariaLabel="Lojas com pelo menos um pedido, por mês" format={formatInt} labels={labels} series={[{ key: "selling", name: "Lojas vendendo", values: gmv.sellingByMonth }]} />
          </ChartCard>
          <ChartCard chartKey="saude_risco" filters={filters} formula="As 10 lojas com menor nota entre as que estão na faixa Em risco." id="lojas-risco" source="nota de saúde (features/master/health.ts)" table={table("saude_risco")} title="Lojas em risco" wide>
            {health.atRisk.length === 0 ? (
              <p className="font-body text-body-md text-on-surface-variant" data-testid="at-risk-empty">
                Nenhuma loja em risco neste recorte.
              </p>
            ) : (
              <ul className="flex flex-col divide-y divide-line" data-testid="at-risk-list">
                {health.atRisk.map((store) => (
                  <li key={store.id}>
                    <Link className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 text-on-surface hover:text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" href={tenantDetailHref(store.id, "/master/metricas")}>
                      <span className="font-body text-body-md font-medium">{store.name}</span>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Nota {store.score}
                        {store.reason ? ` · ${store.reason}` : ""}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </ChartCard>
        </div>
      </Section>

      <section aria-labelledby="pendencias-heading" className="flex flex-col gap-3 rounded-xl border border-dashed border-line p-5" data-testid="metrics-unavailable">
        <h2 className="font-headline text-headline-sm text-on-surface" id="pendencias-heading">
          O que ainda não dá para medir
        </h2>
        <p className="font-body text-body-sm text-on-surface-variant">Esta lista vai para a janela de publicação: cada item pede uma view ou RPC nova no banco.</p>
        <ul className="flex flex-col gap-1">
          {report.unavailable.map((item) => (
            <li className="font-body text-body-sm text-on-surface" key={item.key}>
              <strong className="font-medium">{item.label}:</strong> {item.reason}.
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
