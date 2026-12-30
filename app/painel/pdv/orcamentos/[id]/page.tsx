import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PrintButton } from "@/components/painel/pdv/print-button";
import { CancelQuoteButton, ConvertQuoteForm } from "@/components/painel/sales-team/quote-forms";
import { formatCents } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getMyRegisters, getQuote, listBranches } from "@/features/sales-team/sales-team-data";
import { isUuid, QUOTE_STATUS_LABELS } from "@/features/sales-team/sales-team-schema";
import { customerFacingStaffName } from "@/features/pos/staff-name";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { brasiliaDateISO, formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Orçamento — Only Seller" };

const money = (v: number) => formatCents(Math.round(v * 100));

export default async function OrcamentoPage({ params }: { params: Promise<{ id: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const supabase = await createSupabaseServerClient();
  const { data: canQuote } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "quotes.operate" });
  if (!canQuote) return <PanelEmptyState description="Sua função não cria orçamentos." icon="lock" title="Sem permissão" />;
  const [quote, branches, registers] = await Promise.all([getQuote(supabase, tenant.id, id), listBranches(supabase, tenant.id), getMyRegisters(supabase, tenant.id)]);
  if (!quote) notFound();
  const branchName = branches.find((b) => b.id === quote.branchId)?.name ?? "Filial";
  const today = brasiliaDateISO();
  const expired = quote.status === "open" && quote.validUntil < today;
  const sessions = registers.filter((r) => r.sessionId).map((r) => ({ id: r.sessionId!, label: `${r.branchName} · ${r.registerName}`, branchId: r.branchId }));
  // Depois da conversão a página deixa de mostrar o formulário (e o aviso de sucesso que vivia nele).
  // O número da venda e o código de retirada vêm do servidor para não se perderem no recarregamento.
  const converted = quote.convertedSaleId
    ? await Promise.all([
        supabase.from("pos_sales").select("sale_number").eq("tenant_id", tenant.id).eq("id", quote.convertedSaleId).maybeSingle(),
        supabase.from("branch_pickups").select("pickup_code").eq("tenant_id", tenant.id).eq("pos_sale_id", quote.convertedSaleId).maybeSingle(),
      ]).then(([sale, pickup]) => ({
        saleNumber: (sale.data as { sale_number?: string } | null)?.sale_number ?? null,
        pickupCode: (pickup.data as { pickup_code?: string } | null)?.pickup_code ?? null,
      }))
    : null;

  return (
    <div className="mx-auto flex max-w-[900px] flex-col gap-6">
      <div className="flex flex-col gap-2 print:hidden">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/pdv/orcamentos">
          ← Orçamentos
        </Link>
      </div>
      <article className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6" data-testid="quote-detail">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-headline text-headline-md text-on-surface">Orçamento {quote.code}</h1>
            <p className="font-body text-body-md text-on-surface-variant">
              {tenant.name} · {branchName} · emitido em {formatBrasilia(quote.createdAt, "date")}
            </p>
          </div>
          <span className="rounded-full border border-outline-variant/50 px-3 py-1 font-label text-label-md text-on-surface" data-testid="quote-status">
            {expired ? "Vencido" : (QUOTE_STATUS_LABELS[quote.status] ?? quote.status)}
          </span>
        </div>
        <dl className="grid gap-2 font-body text-body-md sm:grid-cols-3">
          <div>
            <dt className="font-label text-label-md text-on-surface-variant">Cliente</dt>
            <dd className="text-on-surface">{quote.customerName ?? "—"}</dd>
          </div>
          <div>
            <dt className="font-label text-label-md text-on-surface-variant">Vendedor</dt>
            <dd className="text-on-surface" data-testid="quote-salesperson">{quote.salespersonName ? customerFacingStaffName(quote.salespersonName) : "—"}</dd>
          </div>
          <div>
            <dt className="font-label text-label-md text-on-surface-variant">Válido até</dt>
            <dd className="text-on-surface">{formatBrasilia(quote.validUntil, "date")}</dd>
          </div>
        </dl>
        <table className="w-full text-left font-body text-body-md">
          <thead className="font-label text-label-md text-on-surface-variant">
            <tr>
              <th className="py-2">Item</th>
              <th className="py-2 text-right">Qtd.</th>
              <th className="py-2 text-right">Unitário</th>
              <th className="py-2 text-right">Subtotal</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-outline-variant/20 text-on-surface">
            {quote.items.map((i, index) => (
              <tr key={index}>
                <td className="py-2 pr-2">{i.label}</td>
                <td className="py-2 text-right">{i.quantity}</td>
                <td className="py-2 text-right">{money(i.unitPrice)}</td>
                <td className="py-2 text-right">{money(i.unitPrice * i.quantity)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="text-right font-headline text-headline-sm text-on-surface" data-testid="quote-detail-total">
          Total {money(quote.total)}
        </p>
        {quote.note ? <p className="font-body text-body-sm text-on-surface-variant">{quote.note}</p> : null}
        <p className="font-body text-body-sm text-on-surface-variant">Orçamento sem valor fiscal. Preços válidos até a data indicada, sujeitos à disponibilidade de estoque.</p>
        <div className="flex flex-wrap gap-3 print:hidden">
          <PrintButton label="Imprimir orçamento" />
          {quote.convertedSaleId ? (
            <Link className="rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md text-primary" data-testid="quote-sale-link" href={`/painel/pdv/vendas/${quote.convertedSaleId}`}>
              Ver venda
            </Link>
          ) : null}
        </div>
      </article>

      {converted?.saleNumber ? (
        <section className="flex flex-col gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 print:hidden" data-testid="quote-converted" role="status">
          <p className="font-label text-label-md text-on-surface">Venda {converted.saleNumber} registrada a partir do orçamento.</p>
          {converted.pickupCode ? (
            <p className="font-body text-body-sm text-on-surface">
              Código de retirada para o cliente: <strong className="tracking-widest">{converted.pickupCode}</strong>
            </p>
          ) : null}
        </section>
      ) : null}

      {quote.status === "open" && !expired ? (
        <section aria-labelledby="converter" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6 print:hidden">
          <h2 className="font-headline text-headline-sm text-on-surface" id="converter">
            Converter em venda
          </h2>
          <ConvertQuoteForm
            branches={branches.filter((b) => b.isActive).map((b) => ({ id: b.id, name: b.name }))}
            quoteBranchId={quote.branchId}
            quoteId={quote.id}
            sessions={sessions}
            totalCents={Math.round(quote.total * 100)}
          />
          <CancelQuoteButton quoteId={quote.id} />
        </section>
      ) : null}
    </div>
  );
}
