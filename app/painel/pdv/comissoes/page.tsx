import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { CommissionRuleForm } from "@/components/painel/sales-team/team-forms";
import { formatCents } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getCommissionStatement, getDefaultCommissionBps, listTeamMembers } from "@/features/sales-team/sales-team-data";
import { formatPercentBps, validPeriod } from "@/features/sales-team/sales-team-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { brasiliaDateISO } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Comissões — Only Seller" };

const bpsInput = (bps: number | null) => (bps === null ? "" : (bps / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 }));

/**
 * Comissões (JON-194): a taxa vigente na venda vale para sempre naquela
 * venda; devolução e troca resolvidas geram ajuste com a mesma taxa.
 * Quem só vende vê o próprio extrato; gestão vê a equipe.
 */
export default async function ComissoesPage({ searchParams }: { searchParams: Promise<{ de?: string; ate?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }, { data: canSell }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "commissions.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "commissions.manage" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "pos.operate" }),
  ]);
  if (!canView && !canSell) return <PanelEmptyState description="Sua função não tem comissões." icon="lock" title="Sem permissão" />;

  const params = await searchParams;
  const today = brasiliaDateISO();
  const period = validPeriod(params.de, params.ate, today);
  const [statement, team, defaultBps] = await Promise.all([
    getCommissionStatement(supabase, tenant.id, period.from, period.to),
    canManage ? listTeamMembers(supabase, tenant.id) : Promise.resolve([]),
    canManage ? getDefaultCommissionBps(supabase, tenant.id) : Promise.resolve(null),
  ]);

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/pdv">
          ← PDV de balcão
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Comissões</h1>
        <p className="font-body text-body-md text-on-surface-variant">
          {statement?.scope === "own" ? "Seu extrato de comissões no período." : "Comissão por vendedor no período, já com os ajustes de trocas e devoluções."}
        </p>
      </div>

      <form className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">De</span>
          <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface" defaultValue={period.from} name="de" type="date" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-md text-on-surface">Até</span>
          <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md text-on-surface" defaultValue={period.to} name="ate" type="date" />
        </label>
        <button className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md text-on-surface hover:border-primary/50" type="submit">
          Filtrar
        </button>
      </form>

      {!statement || statement.bySalesperson.length === 0 ? (
        <PanelEmptyState description="Vendas com vendedor escolhido no balcão ou no orçamento geram comissão aqui." icon="payments" title="Sem comissões no período" />
      ) : (
        <>
          <div aria-label="Comissões" role="region" tabIndex={0} className="overflow-x-auto rounded-xl border border-surface-container-highest">
            <table className="w-full min-w-[560px] text-left" data-testid="commission-summary">
              <thead className="bg-surface-container-low font-label text-label-md text-on-surface-variant">
                <tr>
                  <th className="px-4 py-3">Vendedor</th>
                  <th className="px-4 py-3 text-right">Vendas</th>
                  <th className="px-4 py-3 text-right">Vendido</th>
                  <th className="px-4 py-3 text-right">Ajustes</th>
                  <th className="px-4 py-3 text-right">Comissão</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/20 font-body text-body-md text-on-surface">
                {statement.bySalesperson.map((s) => (
                  <tr key={s.salespersonId ?? "none"}>
                    <td className="px-4 py-3">{s.name}</td>
                    <td className="px-4 py-3 text-right">{s.sales}</td>
                    <td className="px-4 py-3 text-right">{formatCents(s.soldCents)}</td>
                    <td className="px-4 py-3 text-right">{formatCents(s.adjustmentsCents)}</td>
                    <td className="px-4 py-3 text-right font-label">{formatCents(s.amountCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="rounded-xl border border-surface-container-highest p-4">
            <summary className="cursor-pointer font-label text-label-lg text-on-surface">Lançamentos ({statement.entries.length})</summary>
            <ul className="mt-3 flex flex-col divide-y divide-outline-variant/20" data-testid="commission-entries">
              {statement.entries.map((e) => (
                <li className="flex flex-wrap items-center justify-between gap-2 py-2 font-body text-body-sm text-on-surface" key={e.id}>
                  <span>
                    {e.kind === "sale" ? `Venda ${e.saleNumber}` : `Ajuste ${e.protocol ?? ""} (venda ${e.saleNumber})`}
                    {e.salespersonName ? ` · ${e.salespersonName}` : ""} · {formatPercentBps(e.rateBps)} de {formatCents(e.baseCents)}
                  </span>
                  <span className="font-label">{formatCents(e.amountCents)}</span>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}

      {canManage ? (
        <section aria-labelledby="taxas" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="taxas">
            Taxas de comissão
          </h2>
          <p className="font-body text-body-sm text-on-surface-variant">A taxa individual tem prioridade sobre a padrão. Mudanças valem só para as vendas seguintes.</p>
          <CommissionRuleForm current={bpsInput(defaultBps)} label="Taxa padrão da loja (%)" userId={null} />
          <div className="grid gap-4 md:grid-cols-2">
            {team
              .filter((m) => m.canSell)
              .map((m) => (
                <CommissionRuleForm current={bpsInput(m.commissionBps)} key={m.userId} label={`${m.name} (%)`} userId={m.userId} />
              ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
