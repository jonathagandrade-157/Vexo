import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { QuoteBuilder } from "@/components/painel/sales-team/quote-forms";
import { formatCents } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getMyRegisters, listBranches, listQuotes, listTeamMembers } from "@/features/sales-team/sales-team-data";
import { QUOTE_STATUS_LABELS } from "@/features/sales-team/sales-team-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Orçamentos — Only Seller" };

const money = (v: number) => formatCents(Math.round(v * 100));

/** Orçamentos (JON-194): congelam o preço por alguns dias e viram venda uma vez só. */
export default async function OrcamentosPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const { data: canQuote } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "quotes.operate" });
  if (!canQuote) return <PanelEmptyState description="Sua função não cria orçamentos." icon="lock" title="Sem permissão" />;

  const params = await searchParams;
  const status = params.status && params.status in QUOTE_STATUS_LABELS ? params.status : null;
  const [quotes, branches, registers, team, { data: auth }] = await Promise.all([
    listQuotes(supabase, tenant.id, status),
    listBranches(supabase, tenant.id),
    getMyRegisters(supabase, tenant.id),
    listTeamMembers(supabase, tenant.id),
    supabase.auth.getUser(),
  ]);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  // Só as filiais em que a pessoa atua (as que têm caixa visível para ela).
  const myBranchIds = new Set(registers.map((r) => r.branchId));
  const quoteBranches = branches.filter((b) => b.isActive && (myBranchIds.size === 0 || myBranchIds.has(b.id))).map((b) => ({ id: b.id, name: b.name }));
  const sellers = team.filter((m) => m.canSell).map((m) => ({ id: m.userId, name: m.name }));
  const filter = (value: string | null, label: string) => (
    <Link className={`rounded-full px-3 py-1.5 font-label text-label-md ${status === value ? "bg-primary text-on-primary" : "border border-outline-variant/50 text-on-surface"}`} href={value ? `?status=${value}` : "?"}>
      {label}
    </Link>
  );

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/pdv">
          ← PDV de balcão
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Orçamentos</h1>
        <p className="font-body text-body-md text-on-surface-variant">O orçamento não reserva estoque. Na conversão, o preço é conferido: se mudou, faça um novo para o cliente aprovar.</p>
      </div>

      <section aria-labelledby="novo-orcamento" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
        <h2 className="font-headline text-headline-sm text-on-surface" id="novo-orcamento">
          Novo orçamento
        </h2>
        {quoteBranches.length === 0 ? (
          <p className="font-body text-body-md text-on-surface-variant">Você não atua em nenhuma filial ativa.</p>
        ) : (
          <QuoteBuilder branches={quoteBranches} defaultSalespersonId={sellers.some((s) => s.id === auth.user?.id) ? (auth.user?.id ?? null) : null} salespeople={sellers} />
        )}
      </section>

      <section aria-labelledby="lista-orcamentos" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-headline text-headline-sm text-on-surface" id="lista-orcamentos">
            Orçamentos recentes
          </h2>
          <div className="flex flex-wrap gap-2">
            {filter(null, "Todos")}
            {filter("open", "Abertos")}
            {filter("converted", "Convertidos")}
            {filter("cancelled", "Cancelados")}
          </div>
        </div>
        {quotes.length === 0 ? (
          <p className="font-body text-body-md text-on-surface-variant">Nenhum orçamento.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-outline-variant/20 rounded-xl border border-surface-container-highest" data-testid="quotes-list">
            {quotes.map((q) => (
              <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-3" key={q.id}>
                <div className="min-w-0">
                  <Link className="font-label text-label-md text-primary underline" data-testid="quote-link" href={`/painel/pdv/orcamentos/${q.id}`}>
                    {q.code}
                  </Link>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    {q.customerName ?? "Sem cliente"} · {branchName.get(q.branchId) ?? "Filial"} · {QUOTE_STATUS_LABELS[q.status] ?? q.status}
                    {q.status === "open" ? ` · válido até ${formatBrasilia(q.validUntil, "date")}` : ""}
                  </p>
                </div>
                <span className="font-label text-label-md text-on-surface">{money(q.total)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
