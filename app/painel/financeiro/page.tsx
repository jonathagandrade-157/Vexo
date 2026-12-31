import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { NewTitleForm } from "@/components/painel/finance/finance-forms";
import { getCashFlow, listFinanceTitles } from "@/features/finance/finance-data";
import { DIRECTION_LABELS, formatCents, SOURCE_LABELS, TITLE_STATUS_LABELS } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { brasiliaDateISO, formatBrasilia } from "@/lib/date/brasilia";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Financeiro — Only Seller" };

function isoDay(offset: number) {
  const d = new Date(Date.now() + offset * 86_400_000);
  return brasiliaDateISO(d);
}

function br(day: string) {
  return formatBrasilia(day, "date");
}

/** Financeiro da loja (JON-189): a pagar, a receber, previsão x realizado. A assinatura do VEXO fica em Configurações → Plano. */
export default async function FinanceiroPage({ searchParams }: { searchParams: Promise<{ tipo?: string; todos?: string; busca?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const params = await searchParams;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "finance.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "finance.manage" }),
  ]);
  if (!canView) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o financeiro desta loja.</p>;
  }
  const direction = params.tipo === "pagar" ? "payable" : params.tipo === "receber" ? "receivable" : undefined;
  const onlyOpen = params.todos !== "1";
  const [titles, flow] = await Promise.all([
    listFinanceTitles(tenant.id, { direction, open: onlyOpen, query: params.busca }),
    getCashFlow(tenant.id, isoDay(-7), isoDay(30)),
  ]);
  const totals = flow.reduce(
    (s, d) => ({ fin: s.fin + d.forecastIn, fout: s.fout + d.forecastOut, rin: s.rin + d.realizedIn, rout: s.rout + d.realizedOut }),
    { fin: 0, fout: 0, rin: 0, rout: 0 },
  );
  const tabHref = (tipo?: string) => `/painel/financeiro?${new URLSearchParams({ ...(tipo ? { tipo } : {}), ...(onlyOpen ? {} : { todos: "1" }) })}`;
  const activeDays = flow.filter((d) => d.forecastIn || d.forecastOut || d.realizedIn || d.realizedOut);

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Financeiro</h1>
          <p className="mt-1 max-w-2xl font-body text-body-sm text-on-surface-variant">
            Contas a pagar e a receber da loja, nascidas das compras, vendas no balcão, site, marketplaces e trocas. A assinatura da Only Seller não entra aqui.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link className="w-fit rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface" data-testid="finance-margin-link" href="/painel/financeiro/margem">
            Margem
          </Link>
          <Link className="w-fit rounded-lg border border-outline-variant/50 px-4 py-2.5 font-label text-label-md text-on-surface" data-testid="finance-reconcile-link" href="/painel/financeiro/conciliacao">
            Conciliação
          </Link>
        </div>
      </div>
      <ModuleTabs active="geral" set="financeiro" />

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="finance-summary">
        {(
          [
            ["A receber previsto", totals.fin, "finance-forecast-in"],
            ["A pagar previsto", totals.fout, "finance-forecast-out"],
            ["Recebido", totals.rin, "finance-realized-in"],
            ["Pago", totals.rout, "finance-realized-out"],
          ] as const
        ).map(([label, value, id]) => (
          <div className="rounded-lg border border-surface-container-highest p-3" key={id}>
            <p className="font-label text-label-md text-on-surface-variant">{label}</p>
            <p className="font-headline text-title-lg text-on-surface" data-testid={id}>
              {formatCents(value)}
            </p>
            <p className="font-body text-body-sm text-on-surface-variant">últimos 7 e próximos 30 dias</p>
          </div>
        ))}
      </section>

      {activeDays.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-headline text-title-lg text-on-surface">Fluxo de caixa: previsto x realizado</h2>
          <div aria-label="Fluxo de caixa" role="region" tabIndex={0} className="overflow-x-auto rounded-lg border border-surface-container-highest">
            <table className="w-full min-w-[560px] font-body text-body-sm" data-testid="cash-flow">
              <thead className="bg-surface-container-low text-left text-on-surface-variant">
                <tr>
                  <th className="p-2">Dia</th>
                  <th className="p-2 text-right">Entra (previsto)</th>
                  <th className="p-2 text-right">Sai (previsto)</th>
                  <th className="p-2 text-right">Entrou</th>
                  <th className="p-2 text-right">Saiu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {activeDays.map((d) => (
                  <tr key={d.day}>
                    <td className="p-2">{br(d.day)}</td>
                    <td className="p-2 text-right">{d.forecastIn ? formatCents(d.forecastIn) : "—"}</td>
                    <td className="p-2 text-right">{d.forecastOut ? formatCents(d.forecastOut) : "—"}</td>
                    <td className="p-2 text-right">{d.realizedIn ? formatCents(d.realizedIn) : "—"}</td>
                    <td className="p-2 text-right">{d.realizedOut ? formatCents(d.realizedOut) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              [undefined, "Todos"],
              ["receber", "A receber"],
              ["pagar", "A pagar"],
            ] as const
          ).map(([tipo, label]) => (
            <Link
              className={`rounded-full border px-3 py-1 font-label text-label-md ${params.tipo === tipo || (!params.tipo && !tipo) ? "border-primary text-primary" : "border-outline-variant/50 text-on-surface"}`}
              href={tabHref(tipo)}
              key={label}
            >
              {label}
            </Link>
          ))}
          <Link className="ml-auto font-label text-label-md text-primary" href={`/painel/financeiro?${new URLSearchParams({ ...(params.tipo ? { tipo: params.tipo } : {}), ...(onlyOpen ? { todos: "1" } : {}) })}`}>
            {onlyOpen ? "Mostrar quitados e cancelados" : "Só em aberto"}
          </Link>
        </div>
        <form className="flex gap-2" role="search">
          {params.tipo ? <input name="tipo" type="hidden" value={params.tipo} /> : null}
          {!onlyOpen ? <input name="todos" type="hidden" value="1" /> : null}
          <input className="w-full rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md" data-testid="finance-search" defaultValue={params.busca ?? ""} name="busca" placeholder="Código, pedido, venda ou nome" />
          <button className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md" type="submit">
            Buscar
          </button>
        </form>
        {titles.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum título por aqui.</p>
        ) : (
          <div aria-label="Títulos" role="region" tabIndex={0} className="overflow-x-auto rounded-lg border border-surface-container-highest">
            <table className="w-full min-w-[720px] font-body text-body-sm" data-testid="finance-titles">
              <thead className="bg-surface-container-low text-left text-on-surface-variant">
                <tr>
                  <th className="p-2">Título</th>
                  <th className="p-2">Origem</th>
                  <th className="p-2">Vencimento</th>
                  <th className="p-2 text-right">Valor</th>
                  <th className="p-2 text-right">Em aberto</th>
                  <th className="p-2">Situação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {titles.map((t) => (
                  <tr data-code={t.code} key={t.id}>
                    <td className="p-2">
                      <Link className="text-primary hover:underline" href={`/painel/financeiro/${t.id}`}>
                        {t.code}
                      </Link>
                      <span className="block text-on-surface-variant">
                        {DIRECTION_LABELS[t.direction]} · {t.description}
                      </span>
                    </td>
                    <td className="p-2">
                      {SOURCE_LABELS[t.sourceType]}
                      {t.counterparty ? <span className="block text-on-surface-variant">{t.counterparty}</span> : null}
                    </td>
                    <td className="p-2">{br(t.dueDate)}</td>
                    <td className="p-2 text-right">{formatCents(t.amountCents)}</td>
                    <td className="p-2 text-right font-label text-label-md">{formatCents(t.amountCents - t.paidCents - t.adjustedCents)}</td>
                    <td className="p-2">{TITLE_STATUS_LABELS[t.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canManage ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface">Novo lançamento</h2>
          <NewTitleForm />
        </section>
      ) : null}
    </div>
  );
}
