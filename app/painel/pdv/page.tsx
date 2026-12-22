import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { CashSessionSummaryList, CloseCashSessionForm, OpenCashSessionForm } from "@/components/painel/pdv/cash-session-forms";
import { PdvTerminal } from "@/components/painel/pdv/pdv-terminal";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getOpenCashSession, listPosSales } from "@/features/pos/data";
import { formatCents, POS_PAYMENT_LABELS } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "PDV de balcão — VEXO" };

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

export default async function PdvPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "pos.operate" });

  const header = (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">PDV de balcão</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">
          Venda presencial com o catálogo e o estoque da loja. O comprovante emitido aqui não tem valor fiscal.
        </p>
      </div>
      {canOperate ? (
        <div className="flex flex-wrap gap-2">
          <Link
            className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
            data-testid="pdv-after-sales"
            href="/painel/pdv/atendimento"
          >
            Trocas e devoluções
          </Link>
          <Link
            className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
            href="/painel/pdv/vendas"
          >
            Histórico de vendas e caixas
          </Link>
        </div>
      ) : null}
    </div>
  );

  if (!canOperate) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <PanelEmptyState description="Sua função não tem acesso ao PDV de balcão." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  const session = await getOpenCashSession(supabase, tenant.id);
  if (!session) {
    return (
      <div className="flex flex-col gap-8">
        {header}
        <p className="font-body text-body-md text-on-surface-variant">O caixa está fechado. Abra o caixa para começar a vender.</p>
        <OpenCashSessionForm />
      </div>
    );
  }

  const { sales } = await listPosSales(supabase, tenant.id, { cashSessionId: session.id, limit: 10 });

  return (
    <div className="flex flex-col gap-8">
      {header}

      <p className="font-body text-body-sm text-on-surface-variant">
        Caixa aberto em {formatDateTime(session.openedAt)}
        {session.openedByName ? ` por ${session.openedByName}` : ""}.
      </p>

      <PdvTerminal cashSessionId={session.id} />

      <div className="grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="pdv-caixa" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="pdv-caixa">
            Caixa
          </h2>
          <CashSessionSummaryList summary={session} />
          <details className="rounded-lg border border-outline-variant/30 p-3">
            <summary className="cursor-pointer font-label text-label-md text-on-surface">Fechar caixa</summary>
            <div className="mt-3">
              <CloseCashSessionForm summary={session} />
            </div>
          </details>
        </section>

        <section aria-labelledby="pdv-ultimas" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="pdv-ultimas">
            Vendas deste caixa
          </h2>
          {sales.length === 0 ? (
            <p className="font-body text-body-md text-on-surface-variant">Nenhuma venda neste caixa ainda.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-outline-variant/20">
              {sales.map((sale) => (
                <li className="flex items-center justify-between gap-3 py-2" key={sale.id}>
                  <div>
                    <Link className="font-label text-label-md text-primary underline" href={`/painel/pdv/vendas/${sale.id}`}>
                      {sale.saleNumber}
                    </Link>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {formatDateTime(sale.createdAt)} · {sale.paymentMethod ? POS_PAYMENT_LABELS[sale.paymentMethod] : "—"}
                    </p>
                  </div>
                  <span className="font-label text-label-md text-on-surface">{formatCents(sale.totalCents)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
