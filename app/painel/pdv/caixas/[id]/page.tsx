import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { CashSessionSummaryList } from "@/components/painel/pdv/cash-session-forms";
import { PrintButton } from "@/components/painel/pdv/print-button";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getCashSessionSummary } from "@/features/pos/data";
import { describeCashDifference, formatCents } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Fechamento de caixa — Only Seller" };

interface PageProps {
  params: Promise<{ id: string }>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatDateTime(value: string) {
  return formatBrasilia(value, "dateTime");
}

export default async function CashSessionReportPage({ params }: PageProps) {
  const { id } = await params;
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "pos.operate" });
  if (!canOperate) {
    return <PanelEmptyState description="Sua função não tem acesso ao PDV de balcão." icon="lock" title="Sem permissão" />;
  }
  if (!UUID_PATTERN.test(id)) notFound();

  const summary = await getCashSessionSummary(supabase, tenant.id, id);
  if (!summary) notFound();
  if (summary.status === "open") redirect("/painel/pdv");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link className="font-label text-label-md text-primary underline" href="/painel/pdv/vendas">
          Voltar ao histórico
        </Link>
        <div className="flex gap-3">
          <Link
            className="rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-on-surface hover:bg-surface-container-high"
            href="/painel/pdv"
          >
            Ir ao PDV
          </Link>
          <PrintButton label="Imprimir fechamento" />
        </div>
      </div>

      <article className="mx-auto flex w-full max-w-lg flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 print:max-w-none print:border-0 print:p-0">
        <header className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-sm text-on-surface">Fechamento de caixa</h1>
          <p className="font-body text-body-sm text-on-surface-variant">
            {tenant.name} · aberto em {formatDateTime(summary.openedAt)}
            {summary.openedByName ? ` por ${summary.openedByName}` : ""}
          </p>
          {summary.closedAt ? (
            <p className="font-body text-body-sm text-on-surface-variant">
              Fechado em {formatDateTime(summary.closedAt)}
              {summary.closedByName ? ` por ${summary.closedByName}` : ""}
            </p>
          ) : null}
        </header>

        <CashSessionSummaryList summary={summary} />

        <dl className="flex flex-col gap-1 rounded-lg border border-outline-variant/30 p-3">
          <div className="flex justify-between font-body text-body-md text-on-surface">
            <dt>Dinheiro esperado</dt>
            <dd>{formatCents(summary.expectedCashCents)}</dd>
          </div>
          <div className="flex justify-between font-body text-body-md text-on-surface">
            <dt>Dinheiro contado</dt>
            <dd data-testid="report-counted">{formatCents(summary.countedCashCents ?? 0)}</dd>
          </div>
          <div className="flex justify-between font-label text-label-lg text-on-surface">
            <dt>Diferença</dt>
            <dd data-testid="report-difference">{describeCashDifference(summary.differenceCents ?? 0)}</dd>
          </div>
        </dl>

        {summary.closingNote ? <p className="font-body text-body-sm text-on-surface-variant">Observação: {summary.closingNote}</p> : null}

        <p className="font-body text-body-sm text-on-surface-variant">
          Total vendido no caixa: {formatCents(summary.salesCents)}. Pix e cartão foram registrados manualmente pelo operador e não entram na gaveta.
        </p>
        <Link className="font-label text-label-md text-primary underline print:hidden" href={`/painel/pdv/vendas?caixa=${summary.id}`}>
          Ver as vendas deste caixa
        </Link>
      </article>
    </div>
  );
}
