import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PrintButton } from "@/components/painel/pdv/print-button";
import { SaleProfitBlock } from "@/components/painel/sale-profit";
import { listAfterSalesCases } from "@/features/after-sales/after-sales-data";
import { CASE_KIND_LABELS, CASE_STATUS_LABELS } from "@/features/after-sales/after-sales-schema";
import { getSaleProfit } from "@/features/margin/sale-profit";
import { customerFacingStaffName } from "@/features/pos/staff-name";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getPosSale } from "@/features/pos/data";
import { formatCents, POS_PAYMENT_LABELS } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Comprovante do PDV — Only Seller" };

interface PageProps {
  params: Promise<{ id: string }>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PdvReceiptPage({ params }: PageProps) {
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

  const sale = await getPosSale(supabase, tenant.id, id);
  if (!sale) notFound();
  const [{ data: canAfterSales }, { data: canViewMargin }, { data: canManageMargin }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "after_sales.operate" }),
    // JON-259: o caixa que só opera o balcão não vê custo nem lucro.
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "margin.manage" }),
  ]);
  const [cases, saleProfit] = await Promise.all([
    canAfterSales ? listAfterSalesCases(tenant.id, sale.id) : Promise.resolve([]),
    canViewMargin ? getSaleProfit(tenant.id, { type: "pos_sale", id: sale.id }) : Promise.resolve(null),
  ]);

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
            Voltar ao PDV
          </Link>
          <PrintButton label="Imprimir comprovante" />
        </div>
      </div>

      {/* JON-259: o lucro vem antes do recibo para aparecer sem rolar no celular; é conta da loja e não sai na impressão. */}
      {saleProfit ? (
        <div className="mx-auto w-full max-w-md print:hidden">
          <SaleProfitBlock
            canManage={Boolean(canManageMargin)}
            pendingHint="Esta venda ainda não tem o lucro calculado."
            retryHref={`/painel/pdv/vendas/${sale.id}`}
            view={saleProfit}
          />
        </div>
      ) : null}

      <article
        aria-label={`Comprovante da venda ${sale.saleNumber}`}
        className="mx-auto w-full max-w-md rounded-xl border border-surface-container-highest bg-surface-container-lowest p-6 font-body text-body-sm text-on-surface print:max-w-none print:border-0 print:p-0"
      >
        <header className="flex flex-col items-center gap-1 border-b border-dashed border-outline-variant pb-4 text-center">
          <p className="font-headline text-headline-sm">{tenant.name}</p>
          <p className="font-label text-label-md uppercase tracking-wide">Comprovante não fiscal</p>
          <p className="text-on-surface-variant">Venda de balcão {sale.saleNumber}</p>
          <p className="text-on-surface-variant">{formatBrasilia(sale.createdAt, "dateTimeSeconds")}</p>
          {/* JON-267: papel do cliente, nunca o e-mail da equipe. */}
          <p className="text-on-surface-variant" data-testid="receipt-operator">Atendimento: {customerFacingStaffName(sale.operatorName)}</p>
        </header>

        <table className="my-4 w-full">
          <thead>
            <tr className="text-left font-label text-label-sm uppercase text-on-surface-variant">
              <th className="pb-2">Item</th>
              <th className="pb-2 text-right">Qtd</th>
              <th className="pb-2 text-right">Valor</th>
            </tr>
          </thead>
          <tbody>
            {sale.items.map((item) => (
              <tr className="align-top" key={item.position}>
                <td className="py-1 pr-2">
                  {item.productName}
                  {item.variantLabel ? ` — ${item.variantLabel}` : ""}
                  <span className="block text-on-surface-variant">
                    {formatCents(item.unitPriceCents)} cada{item.sku ? ` · ${item.sku}` : ""}
                  </span>
                </td>
                <td className="py-1 text-right">{item.quantity}</td>
                <td className="py-1 text-right">{formatCents(item.subtotalCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <dl className="flex flex-col gap-1 border-t border-dashed border-outline-variant pt-4">
          <div className="flex justify-between font-label text-label-lg">
            <dt>Total</dt>
            <dd data-testid="receipt-total">{formatCents(sale.totalCents)}</dd>
          </div>
          {sale.payment ? (
            <>
              <div className="flex justify-between">
                <dt>Pagamento</dt>
                <dd>{POS_PAYMENT_LABELS[sale.payment.method]}</dd>
              </div>
              {sale.payment.method === "cash" ? (
                <>
                  <div className="flex justify-between">
                    <dt>Recebido</dt>
                    <dd>{formatCents(sale.payment.receivedCents)}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt>Troco</dt>
                    <dd data-testid="receipt-change">{formatCents(sale.payment.changeCents)}</dd>
                  </div>
                </>
              ) : null}
              {sale.payment.confirmation === "manual" ? (
                <p className="mt-1 text-on-surface-variant">Recebimento registrado manualmente pelo operador.</p>
              ) : null}
            </>
          ) : null}
        </dl>

        <footer className="mt-6 border-t border-dashed border-outline-variant pt-4 text-center text-on-surface-variant">
          Este comprovante não tem valor fiscal.
        </footer>
      </article>

      {canAfterSales ? (
        <section className="flex flex-col gap-3 print:hidden" data-testid="sale-after-sales">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-headline text-title-lg text-on-surface">Trocas e devoluções desta venda</h2>
            <Link
              className="rounded-lg bg-primary px-4 py-2.5 font-label text-label-md text-on-primary"
              data-testid="sale-open-case"
              href={`/painel/pdv/atendimento/novo?venda=${encodeURIComponent(sale.saleNumber)}`}
            >
              Abrir troca ou devolução
            </Link>
          </div>
          {cases.length === 0 ? (
            <p className="font-body text-body-sm text-on-surface-variant">Nenhum atendimento para esta venda.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest">
              {cases.map((c) => (
                <li key={c.id}>
                  <Link className="flex justify-between gap-2 p-3 font-body text-body-sm hover:bg-surface-container-low" href={`/painel/pdv/atendimento/${c.id}`}>
                    <span className="font-label text-label-md">
                      {c.protocol} · {CASE_KIND_LABELS[c.kind]}
                    </span>
                    <span className="text-on-surface-variant">
                      {CASE_STATUS_LABELS[c.status]}
                      {c.openedByName ? ` · ${c.openedByName}` : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
