import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listCashSessions, listPosSales } from "@/features/pos/data";
import { describeCashDifference, formatCents, POS_PAYMENT_LABELS } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Histórico do PDV — Only Seller" };

const PAGE_SIZE = 20;

interface PageProps {
  searchParams: Promise<{ page?: string; caixa?: string }>;
}

function formatDateTime(value: string) {
  return formatBrasilia(value, "dateTime");
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PdvHistoryPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "pos.operate" });
  if (!canOperate) {
    return (
      <div className="flex flex-col gap-8">
        <h1 className="font-headline text-headline-md text-on-surface">Histórico do PDV</h1>
        <PanelEmptyState description="Sua função não tem acesso ao PDV de balcão." icon="lock" title="Sem permissão" />
      </div>
    );
  }

  const page = Math.max(1, Number.parseInt(params.page ?? "1", 10) || 1);
  const cashSessionId = params.caixa && UUID_PATTERN.test(params.caixa) ? params.caixa : undefined;
  const [{ sales, total }, sessions] = await Promise.all([
    listPosSales(supabase, tenant.id, { cashSessionId, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
    listCashSessions(supabase, tenant.id, 10),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHref = (n: number) => `/painel/pdv/vendas?${new URLSearchParams({ ...(cashSessionId ? { caixa: cashSessionId } : {}), page: String(n) })}`;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Histórico do PDV</h1>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">Vendas de balcão e fechamentos de caixa desta loja.</p>
        </div>
        <Link
          className="w-fit rounded-lg border border-outline-variant/50 px-5 py-2.5 font-label text-label-md text-on-surface transition-colors hover:border-primary/50"
          href="/painel/pdv"
        >
          Voltar ao PDV
        </Link>
      </div>

      <section aria-labelledby="historico-vendas" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-headline text-headline-sm text-on-surface" id="historico-vendas">
            Vendas
          </h2>
          {cashSessionId ? (
            <Link className="font-label text-label-md text-primary underline" href="/painel/pdv/vendas">
              Mostrar vendas de todos os caixas
            </Link>
          ) : null}
        </div>
        {sales.length === 0 ? (
          <PanelEmptyState description="As vendas finalizadas no PDV aparecem aqui." icon="point_of_sale" title="Nenhuma venda" />
        ) : (
          <div aria-label="Vendas do PDV" role="region" tabIndex={0} className="overflow-x-auto rounded-xl border border-surface-container-highest bg-surface-container-lowest">
            <table className="w-full min-w-[640px] text-left">
              <thead>
                <tr className="border-b border-outline-variant/30 font-label text-label-sm text-on-surface-variant">
                  <th className="p-3">Venda</th>
                  <th className="p-3">Data</th>
                  <th className="p-3">Operador</th>
                  <th className="p-3">Itens</th>
                  <th className="p-3">Pagamento</th>
                  <th className="p-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/20 font-body text-body-sm text-on-surface">
                {sales.map((sale) => (
                  <tr key={sale.id}>
                    <td className="p-3">
                      <Link className="font-label text-label-md text-primary underline" href={`/painel/pdv/vendas/${sale.id}`}>
                        {sale.saleNumber}
                      </Link>
                    </td>
                    <td className="p-3">{formatDateTime(sale.createdAt)}</td>
                    <td className="p-3">{sale.operatorName ?? "—"}</td>
                    <td className="p-3">{sale.itemCount}</td>
                    <td className="p-3">
                      {sale.paymentMethod ? POS_PAYMENT_LABELS[sale.paymentMethod] : "—"}
                      {sale.confirmation === "manual" ? <span className="ml-1 text-on-surface-variant">(manual)</span> : null}
                    </td>
                    <td className="p-3 text-right font-label text-label-md">{formatCents(sale.totalCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pageCount > 1 ? (
          <nav aria-label="Paginação das vendas" className="flex items-center gap-3 font-body text-body-sm text-on-surface-variant">
            {page > 1 ? (
              <Link className="text-primary underline" href={pageHref(page - 1)}>
                Anterior
              </Link>
            ) : null}
            <span>
              Página {page} de {pageCount}
            </span>
            {page < pageCount ? (
              <Link className="text-primary underline" href={pageHref(page + 1)}>
                Próxima
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>

      <section aria-labelledby="historico-caixas" className="flex flex-col gap-4">
        <h2 className="font-headline text-headline-sm text-on-surface" id="historico-caixas">
          Caixas
        </h2>
        {sessions.length === 0 ? (
          <p className="font-body text-body-md text-on-surface-variant">Nenhum caixa aberto até agora.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {sessions.map((session) => (
              <li
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-surface-container-highest bg-surface-container-lowest p-3"
                key={session.id}
              >
                <div>
                  <p className="font-label text-label-md text-on-surface">
                    {session.status === "open" ? "Aberto" : "Fechado"} · {formatDateTime(session.openedAt)}
                    {session.closedAt ? ` → ${formatDateTime(session.closedAt)}` : ""}
                  </p>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    {session.openedByName ? `Aberto por ${session.openedByName}` : null}
                    {session.status === "closed" && session.differenceCents !== null
                      ? ` · Esperado ${formatCents(session.expectedCashCents ?? 0)} · Contado ${formatCents(session.countedCashCents ?? 0)} · ${describeCashDifference(session.differenceCents)}`
                      : null}
                  </p>
                </div>
                <div className="flex gap-3">
                  <Link className="font-label text-label-md text-primary underline" href={`/painel/pdv/vendas?caixa=${session.id}`}>
                    Vendas
                  </Link>
                  <Link className="font-label text-label-md text-primary underline" href={session.status === "open" ? "/painel/pdv" : `/painel/pdv/caixas/${session.id}`}>
                    {session.status === "open" ? "Ir ao caixa" : "Fechamento"}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
