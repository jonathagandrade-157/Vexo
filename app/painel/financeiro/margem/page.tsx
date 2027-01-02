import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { BackfillButton, FeeRuleForm, MissingCostForm } from "@/components/painel/margin/margin-forms";
import { formatCents } from "@/features/finance/finance-schema";
import { canUsePriceCalculator } from "@/features/margin/calculator-data";
import { getMarginReport, listFeeRules } from "@/features/margin/margin-data";
import { CHANNEL_LABELS, formatBps, isMarginChannel, MARGIN_CHANNELS, MARGIN_STATUS_LABELS, marginPercent, validPeriod } from "@/features/margin/margin-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { brasiliaDateISO, formatBrasilia } from "@/lib/date/brasilia";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Margem e rentabilidade" };

const cents = (v: number | null | undefined) => formatCents(Number(v ?? 0));
const reais = (v: number) => (v / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Rentabilidade (JON-193): margem de contribuição com custo e taxas
 * vigentes na venda, por canal, produto e pedido; previsto x recebido.
 * Ver exige `margin.view`; configurar exige `margin.manage`.
 */
export default async function MargemPage({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string; canal?: string; visao?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.manage" }),
  ]);
  if (!canView) return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver a margem desta loja.</p>;

  const params = await searchParams;
  const today = brasiliaDateISO();
  const period = validPeriod(params.de, params.ate, today);
  const channel = isMarginChannel(params.canal) ? params.canal : null;
  const view = params.visao === "produto" ? "produto" : params.visao === "pedido" ? "pedido" : "canal";
  const [report, rules, showCalculator] = await Promise.all([
    getMarginReport(tenant.id, period.from, period.to, channel),
    canManage ? listFeeRules(tenant.id) : Promise.resolve(null),
    canUsePriceCalculator(tenant.id),
  ]);
  const s = report?.summary;
  const href = (v: string) => `?${new URLSearchParams({ de: period.from, ate: period.to, ...(channel ? { canal: channel } : {}), visao: v })}`;
  const tab = (v: string, label: string) => (
    <Link className={`rounded-full px-3 py-1.5 font-label text-label-md ${view === v ? "bg-primary text-on-primary" : "border border-outline-variant/50 text-on-surface"}`} data-testid={`margin-tab-${v}`} href={href(v)}>
      {label}
    </Link>
  );

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/financeiro">
          ← Financeiro
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-headline text-headline-md text-on-surface">Margem e rentabilidade</h1>
          {showCalculator ? (
            <Link className="rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:border-primary/50" data-testid="margin-simulate-price" href="/painel/financeiro/calculadora">
              Simular preço
            </Link>
          ) : null}
        </div>
        <p className="max-w-3xl font-body text-body-sm text-on-surface-variant">
          Margem de contribuição = receita líquida − mercadoria − comissões e taxas − frete assumido, <strong>antes de impostos e despesas fixas</strong>. Custo e taxas são
          os da data da venda; mudar depois não reescreve o passado.
        </p>
      </div>
      <ModuleTabs active="margem" set="financeiro" />

      <form className="flex flex-wrap items-end gap-3" method="get">
        <input name="visao" type="hidden" value={view} />
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">De</span>
          <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface" defaultValue={period.from} name="de" type="date" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Até</span>
          <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface" defaultValue={period.to} name="ate" type="date" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Canal</span>
          <select className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface" data-testid="margin-channel" defaultValue={channel ?? ""} name="canal">
            <option value="">Todos</option>
            {MARGIN_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <button className="rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary" data-testid="margin-filter" type="submit">
          Filtrar
        </button>
      </form>

      {!report || !s ? (
        <p className="font-body text-body-sm text-error">Não foi possível calcular a margem deste período.</p>
      ) : (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="margin-summary">
            {(
              [
                ["Receita líquida", s.net_revenue, "margin-revenue", `${s.orders} venda(s)`],
                ["Mercadoria", s.cost, "margin-cost", s.incomplete ? `${s.incomplete} com custo ausente` : "custo da data da venda"],
                ["Comissões e taxas + frete", s.fees + s.shipping, "margin-fees", `frete assumido ${cents(s.shipping)}`],
                ["Margem de contribuição", s.contribution, "margin-contribution", marginPercent(s.contribution, s.net_revenue) ?? "—"],
              ] as const
            ).map(([label, value, id, hint]) => (
              <div className="min-w-0 rounded-lg border border-surface-container-highest p-3" key={id}>
                <p className="font-label text-label-md text-on-surface-variant">{label}</p>
                <p className={`font-headline text-title-lg ${id === "margin-contribution" && value < 0 ? "text-error" : "text-on-surface"}`} data-testid={id}>
                  {cents(value)}
                </p>
                <p className="font-body text-body-sm text-on-surface-variant">{hint}</p>
              </div>
            ))}
          </section>

          <section className="grid gap-3 sm:grid-cols-3" data-testid="margin-payout">
            <div className="rounded-lg border border-surface-container-highest p-3">
              <p className="font-label text-label-md text-on-surface-variant">Repasse previsto (vendas já com recebimento)</p>
              <p className="font-headline text-title-lg text-on-surface" data-testid="margin-expected">
                {cents(s.expected_with_receipt)}
              </p>
            </div>
            <div className="rounded-lg border border-surface-container-highest p-3">
              <p className="font-label text-label-md text-on-surface-variant">Recebido</p>
              <p className="font-headline text-title-lg text-on-surface" data-testid="margin-received">
                {cents(s.received)}
              </p>
              <p className="font-body text-body-sm text-on-surface-variant">a receber {cents(s.open)}</p>
            </div>
            <div className="rounded-lg border border-surface-container-highest p-3">
              <p className="font-label text-label-md text-on-surface-variant">Diferença</p>
              <p className={`font-headline text-title-lg ${s.received - s.expected_with_receipt < 0 ? "text-error" : "text-on-surface"}`} data-testid="margin-difference">
                {cents(s.received - s.expected_with_receipt)}
              </p>
              <p className="font-body text-body-sm text-on-surface-variant">confira na Conciliação</p>
            </div>
          </section>

          {s.incomplete || s.without_rule || s.late ? (
            <ul className="flex flex-col gap-1 rounded-lg border border-error/40 bg-surface-container-low p-3 font-body text-body-sm text-on-surface" data-testid="margin-warnings">
              {s.incomplete ? <li>{s.incomplete} venda(s) com custo ausente: a margem delas está superestimada até o custo ser informado.</li> : null}
              {s.without_rule ? <li>{s.without_rule} venda(s) de canal sem regra de taxa na data da venda: comissão e frete considerados zero.</li> : null}
              {s.late ? <li>{s.late} venda(s) calculadas depois, com custo e taxas da data do cálculo.</li> : null}
            </ul>
          ) : null}

          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              {tab("canal", "Por canal")}
              {tab("produto", "Por produto")}
              {tab("pedido", "Por pedido")}
            </div>

            {view === "canal" ? (
              report.by_channel.length === 0 ? (
                <p className="font-body text-body-sm text-on-surface-variant">Nenhuma venda no período.</p>
              ) : (
                <ul className="flex flex-col gap-2" data-testid="margin-by-channel">
                  {report.by_channel.map((c) => (
                    <li className="flex min-w-0 flex-col gap-1 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4" data-testid={`margin-channel-${c.channel}`} key={c.channel}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-label text-label-lg text-on-surface">{CHANNEL_LABELS[c.channel]}</span>
                        <span className={`font-headline text-title-md ${c.contribution < 0 ? "text-error" : "text-on-surface"}`}>
                          {cents(c.contribution)} <span className="font-body text-body-sm text-on-surface-variant">({marginPercent(c.contribution, c.net_revenue) ?? "—"})</span>
                        </span>
                      </div>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        {c.orders} venda(s) · receita {cents(c.net_revenue)} · mercadoria {cents(c.cost)} · taxas {cents(c.fees)} · frete {cents(c.shipping)}
                        {c.incomplete ? ` · ${c.incomplete} sem custo` : ""}
                      </span>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        Repasse previsto {cents(c.expected)} · recebido {cents(c.received)}
                      </span>
                    </li>
                  ))}
                </ul>
              )
            ) : null}

            {view === "produto" ? (
              report.by_product.length === 0 ? (
                <p className="font-body text-body-sm text-on-surface-variant">Nenhum produto vendido no período.</p>
              ) : (
                <ul className="flex flex-col gap-2" data-testid="margin-by-product">
                  {report.by_product.map((p) => (
                    <li className="flex min-w-0 flex-col gap-1 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4" key={`${p.product_id}-${p.variant_id}-${p.label}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 break-words font-label text-label-lg text-on-surface">{p.label}</span>
                        <span className={`font-headline text-title-md ${p.contribution < 0 ? "text-error" : "text-on-surface"}`}>{cents(p.contribution)}</span>
                      </div>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        {p.quantity} un. · receita {cents(p.revenue)} · mercadoria {cents(p.cost)} · taxas, frete e descontos rateados {cents(p.fees_and_discounts)}
                        {p.missing ? " · custo ausente" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )
            ) : null}

            {view === "pedido" ? (
              report.orders.length === 0 ? (
                <p className="font-body text-body-sm text-on-surface-variant">Nenhuma venda no período.</p>
              ) : (
                <ul className="flex flex-col gap-2" data-testid="margin-orders">
                  {report.orders.map((o) => (
                    <li className="flex min-w-0 flex-col gap-1 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4" data-testid={`margin-order-${o.reference}`} key={o.margin_id}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 break-words font-label text-label-lg text-on-surface">
                          {CHANNEL_LABELS[o.channel]} · {o.reference}
                          {o.status !== "active" ? ` · ${MARGIN_STATUS_LABELS[o.status]}` : ""}
                        </span>
                        <span className={`font-headline text-title-md ${o.contribution_cents < 0 ? "text-error" : "text-on-surface"}`} data-testid="margin-order-contribution">
                          {cents(o.contribution_cents)}
                        </span>
                      </div>
                      <span className="font-body text-body-sm text-on-surface-variant" data-testid="margin-order-breakdown">
                        Receita {cents(o.net_revenue_cents)}
                        {o.returned_cents ? ` (devolvido ${cents(o.returned_cents)})` : ""} − mercadoria {cents(o.cost_cents)} − comissão {cents(o.commission_cents)}
                        {o.fixed_fee_cents ? ` − taxa ${cents(o.fixed_fee_cents)}` : ""} − frete {cents(o.shipping_cost_cents)}
                      </span>
                      <span className="font-body text-body-sm text-on-surface-variant" data-testid="margin-order-payout">
                        Previsto {cents(o.expected_payout_cents)} ·{" "}
                        {o.received_cents === null
                          ? "sem título no financeiro"
                          : `recebido ${cents(o.received_cents)} · diferença ${cents(o.received_cents - o.expected_payout_cents)}`}
                      </span>
                      {o.missing_cost_lines || !o.has_rule || o.captured_late ? (
                        <span className="font-body text-body-sm text-error">
                          {[o.missing_cost_lines ? "custo ausente" : null, !o.has_rule ? "sem regra de taxa" : null, o.captured_late ? "calculada depois" : null].filter(Boolean).join(" · ")}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </section>

          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Custos ausentes</h2>
            {report.missing_costs.length === 0 ? (
              <p className="font-body text-body-sm text-on-surface-variant" data-testid="margin-missing-empty">
                Todas as vendas do período têm custo.
              </p>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="margin-missing">
                {report.missing_costs.map((m) => (
                  <li className="flex min-w-0 flex-col gap-2 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4" key={m.line_id}>
                    <span className="min-w-0 break-words font-body text-body-md text-on-surface">
                      {m.label} · {m.quantity} un. · {CHANNEL_LABELS[m.channel]} {m.reference}
                    </span>
                    {canManage ? <MissingCostForm lineId={m.line_id} testId={`margin-cost-${m.reference}`} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {canManage && rules ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface">Taxas por canal</h2>
          <p className="font-body text-body-sm text-on-surface-variant">
            Cada alteração cria uma nova versão, válida a partir de agora. Marketplaces descontam comissão e frete do repasse; no site e no PDV, as taxas são pagas à parte.
          </p>
          <div className="grid gap-3 lg:grid-cols-2">
            {MARGIN_CHANNELS.map((c) => {
              const r = rules.current[c];
              return (
                <FeeRuleForm
                  channel={c}
                  initial={{
                    commission: r ? formatBps(r.commissionBps).replace("%", "") : "",
                    fixedFee: r ? reais(r.fixedFeeCents) : "",
                    shippingCost: r ? reais(r.shippingCostCents) : "",
                    withheld: r ? r.withheld : !["site", "pos"].includes(c),
                    refundOnReturn: r ? r.refundOnReturn : true,
                  }}
                  key={c}
                  label={`${CHANNEL_LABELS[c]}${r ? ` · desde ${formatBrasilia(r.validFrom, "date")}` : " · sem regra"}`}
                />
              );
            })}
          </div>
          {rules.history.length > 0 ? (
            <details className="rounded-lg border border-outline-variant/30 p-3">
              <summary className="cursor-pointer font-label text-label-md text-on-surface">Histórico de taxas</summary>
              <ul className="mt-2 flex flex-col gap-1 font-body text-body-sm text-on-surface-variant" data-testid="fee-history">
                {rules.history.map((h) => (
                  <li key={h.id}>
                    {formatBrasilia(h.validFrom, "dateTime")} · {CHANNEL_LABELS[h.channel]} · comissão {formatBps(h.commissionBps)} · taxa {cents(h.fixedFeeCents)} · frete{" "}
                    {cents(h.shippingCostCents)}
                    {h.createdByName ? ` · ${h.createdByName}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <BackfillButton from={period.from} />
        </section>
      ) : null}
    </div>
  );
}
