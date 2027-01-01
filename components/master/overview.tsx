import Link from "next/link";
import type { ReactNode } from "react";

import { AnimatedCount, AnimatedMoney } from "@/components/ui/animated-number";
import { Icon } from "@/components/ui/icon";
import { variationText, INDICATOR_WINDOW_DAYS, TRIALS_ENDING_WINDOW_DAYS, type Variation } from "@/features/master/attention";
import { tenantDetailHref } from "@/features/master/list-nav";
import type { AtRiskSummary } from "@/features/master/health-data";
import type { AttentionGroup, MasterAttention, MasterIndicators } from "@/features/master/overview-data";
import { CHANNEL_LABELS } from "@/features/sales-channels/schema";
import { formatBrasilia } from "@/lib/date/brasilia";

/**
 * JON-266 D — blocos da visão geral do MASTER (Server Components; só os números animados são client).
 * Cada item de atenção é um link direto para a loja, com o caminho de volta para a lista de origem.
 */

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = (cents: number) => BRL.format(cents / 100);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function GroupCard({
  testId,
  icon,
  title,
  group,
  allHref,
  allLabel,
  children,
}: {
  testId: string;
  icon: string;
  title: string;
  group: AttentionGroup<unknown>;
  allHref?: string;
  allLabel?: string;
  children: ReactNode;
}) {
  const hidden = group.total - group.items.length;
  return (
    <section aria-labelledby={`${testId}-title`} className="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning-bg p-5" data-testid={testId}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 font-headline text-headline-sm text-on-surface" id={`${testId}-title`}>
          <Icon name={icon} size={20} className="text-warning" />
          {title}
        </h3>
        <span className="rounded-full bg-surface-container-lowest px-2.5 py-1 font-label text-label-sm text-on-surface" data-testid={`${testId}-count`}>
          {group.total}
          {group.capped ? "+" : ""}
        </span>
      </div>
      <ul className="flex flex-col divide-y divide-warning/20">{children}</ul>
      {hidden > 0 || allHref ? (
        <p className="font-body text-body-sm text-on-surface-variant">
          {hidden > 0 ? `e mais ${hidden}. ` : null}
          {allHref ? (
            <Link className="font-medium text-tertiary underline underline-offset-2" href={allHref}>
              {allLabel ?? "Ver todas"}
            </Link>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}

function ItemLink({ tenantId, from, children, meta }: { tenantId: string; from: string; children: ReactNode; meta: ReactNode }) {
  return (
    <li>
      <Link
        className="flex min-h-11 flex-col justify-center gap-0.5 py-2 text-on-surface hover:text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tertiary sm:flex-row sm:items-center sm:justify-between sm:gap-4"
        data-testid="master-attention-item"
        href={tenantDetailHref(tenantId, from)}
      >
        <span className="font-body text-body-md font-medium">{children}</span>
        <span className="font-body text-body-sm text-on-surface-variant">{meta}</span>
      </Link>
    </li>
  );
}

export function AttentionSection({ attention, canSeeMoney }: { attention: MasterAttention; canSeeMoney: boolean }) {
  const { overdue, failedPayments, channelErrors, trialsEnding } = attention;
  const empty = overdue.total + failedPayments.total + channelErrors.total + trialsEnding.total === 0;

  return (
    <section aria-labelledby="master-attention-title" className="flex flex-col gap-4" data-testid="master-attention">
      <div>
        <h2 className="font-headline text-headline-sm text-on-surface" id="master-attention-title">
          O que precisa de atenção
        </h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">Do mais urgente para o menos urgente. Cada linha abre a loja.</p>
      </div>
      {empty ? (
        <div className="flex items-center gap-3 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid="master-attention-empty">
          <Icon name="check_circle" size={22} className="text-success" />
          <p className="font-body text-body-md text-on-surface">Nada pede atenção agora: nenhuma assinatura vencida, cobrança com falha, canal com erro ou trial acabando.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {overdue.total > 0 ? (
            <GroupCard allHref="/master/lojas?assinatura=past_due" allLabel="Ver todas as lojas em atraso" group={overdue} icon="receipt_long" testId="master-attention-overdue" title="Assinaturas vencidas">
              {overdue.items.map((item) => (
                <ItemLink
                  from="/master/lojas?assinatura=past_due"
                  key={item.tenantId}
                  meta={`${plural(item.daysOverdue, "dia", "dias")} de atraso${canSeeMoney && item.amountCents !== null ? ` · ${money(item.amountCents)}` : ""}`}
                  tenantId={item.tenantId}
                >
                  {item.tenantName}
                </ItemLink>
              ))}
            </GroupCard>
          ) : null}
          {failedPayments.total > 0 ? (
            <GroupCard group={failedPayments} icon="credit_card_off" testId="master-attention-failed" title="Pagamentos que falharam">
              {failedPayments.items.map((item) => (
                <ItemLink
                  from="/master/lojas"
                  key={`${item.tenantId}-${item.failedAt}`}
                  meta={`${money(item.amountCents)} · falhou em ${formatBrasilia(item.failedAt, "date")}`}
                  tenantId={item.tenantId}
                >
                  {item.tenantName}
                </ItemLink>
              ))}
            </GroupCard>
          ) : null}
          {channelErrors.total > 0 ? (
            <GroupCard group={channelErrors} icon="sync_problem" testId="master-attention-channels" title="Lojas com erro de canal">
              {channelErrors.items.map((item) => (
                <ItemLink
                  from="/master/lojas"
                  key={`${item.tenantId}-${item.channel}`}
                  meta={`${CHANNEL_LABELS[item.channel as keyof typeof CHANNEL_LABELS] ?? item.channel}: ${item.kind === "needs_reconnection" ? "precisa reconectar" : "a sincronização falhou"}`}
                  tenantId={item.tenantId}
                >
                  {item.tenantName}
                </ItemLink>
              ))}
            </GroupCard>
          ) : null}
          {trialsEnding.total > 0 ? (
            <GroupCard
              allHref="/master/trials?trial=ending"
              allLabel={`Ver todos os trials que terminam em até ${TRIALS_ENDING_WINDOW_DAYS} dias`}
              group={trialsEnding}
              icon="hourglass_top"
              testId="master-attention-trials"
              title={`Trials que terminam em até ${TRIALS_ENDING_WINDOW_DAYS} dias`}
            >
              {trialsEnding.items.map((item) => (
                <ItemLink
                  from="/master/trials?trial=ending"
                  key={item.tenantId}
                  meta={item.daysLeft <= 1 ? "termina hoje ou amanhã" : `faltam ${item.daysLeft} dias`}
                  tenantId={item.tenantId}
                >
                  {item.tenantName}
                </ItemLink>
              ))}
            </GroupCard>
          ) : null}
        </div>
      )}
    </section>
  );
}

function VariationLine({ variation, goodWhen, window = INDICATOR_WINDOW_DAYS }: { variation: Variation; goodWhen: "up" | "down"; window?: number }) {
  const text = variationText(variation, window);
  const tone =
    variation.kind === "change" ? (variation.direction === goodWhen ? "text-success" : "text-error") : "text-on-surface-variant";
  return (
    <p className={`flex items-center gap-1 font-body text-body-sm ${tone}`} data-testid="master-indicator-variation">
      {variation.kind === "change" ? <Icon name={variation.direction === "up" ? "arrow_upward" : "arrow_downward"} size={14} /> : null}
      {text}
    </p>
  );
}

function IndicatorCard({ testId, label, children, footer }: { testId: string; label: string; children: ReactNode; footer: ReactNode }) {
  return (
    <div className="flex min-h-32 flex-col justify-between gap-3 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-5" data-testid={testId}>
      <p className="font-label text-label-md text-on-surface-variant">{label}</p>
      <div className="font-headline text-headline-md tabular-nums text-on-surface">{children}</div>
      {footer}
    </div>
  );
}

export function IndicatorsSection({ indicators }: { indicators: MasterIndicators }) {
  const { money: moneyInd } = indicators;
  const conversion = indicators.trialConversion;
  const delta = conversion.deltaPoints;

  return (
    <section aria-labelledby="master-indicators-title" className="flex flex-col gap-4" data-testid="master-indicators">
      <div>
        <h2 className="font-headline text-headline-sm text-on-surface" id="master-indicators-title">
          Indicadores
        </h2>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant">Só dados que existem no banco. Onde não há como calcular, a tela diz “sem dado”.</p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <IndicatorCard footer={<p className="font-body text-body-sm text-on-surface-variant">Variação: sem dado (o banco não guarda o histórico de status)</p>} label="Lojas ativas" testId="master-indicator-active-tenants">
          <AnimatedCount value={indicators.activeTenants} />
        </IndicatorCard>
        <IndicatorCard footer={<p className="font-body text-body-sm text-on-surface-variant">Variação: sem dado (o banco não guarda o histórico de trials)</p>} label="Trials ativos" testId="master-indicator-active-trials">
          <AnimatedCount value={indicators.activeTrials} />
        </IndicatorCard>
        <IndicatorCard footer={<VariationLine goodWhen="up" variation={indicators.newTenants.variation} />} label={`Lojas novas (${INDICATOR_WINDOW_DAYS} dias)`} testId="master-indicator-new-tenants">
          <AnimatedCount value={indicators.newTenants.value} />
        </IndicatorCard>
        <IndicatorCard
          footer={
            <p className="font-body text-body-sm text-on-surface-variant" data-testid="master-indicator-variation">
              {conversion.percent === null
                ? "Nenhum trial terminou no período"
                : `${conversion.converted} de ${conversion.ended} trials que terminaram${delta === null ? "" : ` · ${delta >= 0 ? "+" : "−"}${Math.abs(delta)} pontos contra os ${INDICATOR_WINDOW_DAYS} dias anteriores`}`}
            </p>
          }
          label={`Conversão de trial em pago (${INDICATOR_WINDOW_DAYS} dias)`}
          testId="master-indicator-conversion"
        >
          {conversion.percent === null ? <span>Sem dado</span> : <AnimatedCount text={`${conversion.percent}%`} value={conversion.percent} />}
          {conversion.percent === null ? null : <span aria-hidden="true">%</span>}
        </IndicatorCard>
        <IndicatorCard footer={<VariationLine goodWhen="down" variation={indicators.cancellations.variation} />} label={`Cancelamentos (${INDICATOR_WINDOW_DAYS} dias)`} testId="master-indicator-cancellations">
          <AnimatedCount value={indicators.cancellations.value} />
        </IndicatorCard>
        {moneyInd ? (
          <>
            <IndicatorCard
              footer={
                <div className="flex flex-col gap-0.5">
                  <p className="font-body text-body-sm text-on-surface-variant" data-testid="master-indicator-variation">
                    Variação: sem dado (o banco não guarda o MRR de ontem)
                  </p>
                  {moneyInd.mrr.withoutPrice > 0 ? (
                    <p className="font-body text-body-sm text-warning" data-testid="master-mrr-without-price">
                      {plural(moneyInd.mrr.withoutPrice, "assinatura ativa fica", "assinaturas ativas ficam")} fora: o plano não tem preço
                    </p>
                  ) : null}
                  {moneyInd.truncated ? <p className="font-body text-body-sm text-warning">Soma parcial: passou do limite de linhas lidas.</p> : null}
                </div>
              }
              label="Receita recorrente mensal (MRR)"
              testId="master-indicator-mrr"
            >
              <AnimatedMoney cents={moneyInd.mrr.cents} />
            </IndicatorCard>
            <IndicatorCard footer={<VariationLine goodWhen="up" variation={moneyInd.receivedVariation} />} label={`Recebido (${INDICATOR_WINDOW_DAYS} dias)`} testId="master-indicator-received">
              <AnimatedMoney cents={moneyInd.receivedCents} />
            </IndicatorCard>
          </>
        ) : (
          <IndicatorCard footer={<p className="font-body text-body-sm text-on-surface-variant">Receita e cobranças aparecem só para administradores MASTER.</p>} label="Receita (MRR e recebido)" testId="master-indicator-money-restricted">
            <span className="text-body-md">Restrito ao MASTER</span>
          </IndicatorCard>
        )}
      </div>
      <details className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" data-testid="master-indicator-sources">
        <summary className="cursor-pointer font-label text-label-md text-on-surface">De onde vem cada número</summary>
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-2 font-body text-body-sm text-on-surface-variant sm:grid-cols-[max-content_1fr]">
          <dt className="font-medium text-on-surface">Lojas ativas</dt>
          <dd>Lojas com situação “ativa” agora.</dd>
          <dt className="font-medium text-on-surface">Trials ativos</dt>
          <dd>Trials em andamento e ainda dentro do prazo.</dd>
          <dt className="font-medium text-on-surface">Lojas novas</dt>
          <dd>Lojas criadas nos últimos {INDICATOR_WINDOW_DAYS} dias, contra os {INDICATOR_WINDOW_DAYS} anteriores.</dd>
          <dt className="font-medium text-on-surface">Conversão de trial</dt>
          <dd>
            Dos trials que terminaram no período, quantos hoje têm assinatura com acesso. Usa a situação atual da assinatura, não a do dia em que o
            trial terminou.
          </dd>
          <dt className="font-medium text-on-surface">Cancelamentos</dt>
          <dd>Assinaturas com data de cancelamento dentro do período.</dd>
          <dt className="font-medium text-on-surface">MRR</dt>
          <dd>Assinaturas ativas com preço no plano: mensal pelo preço do mês, anual por 1/12 do preço do ano. Atrasadas ficam fora.</dd>
          <dt className="font-medium text-on-surface">Recebido</dt>
          <dd>Cobranças de assinatura pagas no período (não é o MRR).</dd>
        </dl>
      </details>
    </section>
  );
}

/**
 * JON-266 K4 — "Lojas em risco": as de menor nota de saúde, cada uma com o motivo principal e link direto para a loja.
 * Só nota e motivo (sem dinheiro), então aparece igual para MASTER e suporte.
 */
export function AtRiskSection({ risk }: { risk: AtRiskSummary }) {
  return (
    <section aria-labelledby="master-at-risk-title" className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-5" data-testid="master-at-risk">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-headline text-headline-sm text-on-surface" id="master-at-risk-title">
          <Icon name="monitor_heart" size={20} className="text-error" />
          Lojas em risco
        </h2>
        <span className="rounded-full bg-surface-container-low px-2.5 py-1 font-label text-label-sm text-on-surface" data-testid="master-at-risk-count">
          {risk.total}
        </span>
      </div>
      {risk.items.length === 0 ? (
        <p className="font-body text-body-md text-on-surface-variant" data-testid="master-at-risk-empty">
          Nenhuma loja em risco agora.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {risk.items.map((store) => (
            <li key={store.id}>
              <Link
                className="flex min-h-11 flex-col justify-center gap-0.5 py-2 text-on-surface hover:text-tertiary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
                data-testid="master-at-risk-item"
                href={tenantDetailHref(store.id, "/master")}
              >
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
      <p className="font-body text-body-sm text-on-surface-variant">
        {risk.total > risk.items.length ? `e mais ${risk.total - risk.items.length}. ` : null}
        {risk.capped ? `Avaliadas as ${risk.evaluated} lojas ativas mais recentes. ` : null}
        Vendas do balcão e último acesso não entram na nota (precisam de RPC, janela).{" "}
        <Link className="font-medium text-tertiary underline underline-offset-2" href="/master/lojas?saude=risco">
          Ver todas as lojas em risco
        </Link>
      </p>
    </section>
  );
}
