import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { CustomerForm } from "@/components/painel/sales-team/customer-form";
import { formatCents } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getCustomerHistory } from "@/features/sales-team/sales-team-data";
import { formatDocument, formatPhone, HISTORY_KIND_LABELS, isUuid, QUOTE_STATUS_LABELS } from "@/features/sales-team/sales-team-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Cliente — Only Seller" };

const money = (v: number) => formatCents(Math.round(v * 100));
const date = (v: string) => formatBrasilia(v, "dateTime");

export default async function ClientePage({ params }: { params: Promise<{ id: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canUpdate }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "customers.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "customers.update" }),
  ]);
  if (!canView) return <PanelEmptyState description="Sua função não tem acesso aos clientes da loja." icon="lock" title="Sem permissão" />;
  const history = await getCustomerHistory(supabase, tenant.id, id);
  if (!history) notFound();
  const { customer, events, totals } = history;

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/clientes">
          ← Clientes
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface" data-testid="customer-title">
          {customer.name}
        </h1>
        <p className="font-body text-body-md text-on-surface-variant">
          {[formatPhone(customer.phone), customer.email, formatDocument(customer.document)].filter(Boolean).join(" · ") || "Sem contato cadastrado"}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="customer-totals">
        {[
          ["Compras no balcão", String(totals.posSales)],
          ["Total no balcão", money(totals.posTotal)],
          ["Pedidos pagos no site", String(totals.siteOrders)],
          ["Orçamentos abertos", String(totals.openQuotes)],
        ].map(([label, value]) => (
          <div className="rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" key={label}>
            <dt className="font-label text-label-md text-on-surface-variant">{label}</dt>
            <dd className="mt-1 font-headline text-headline-sm text-on-surface">{value}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="historico" className="flex flex-col gap-3">
        <h2 className="font-headline text-headline-sm text-on-surface" id="historico">
          Histórico
        </h2>
        {events.length === 0 ? (
          <p className="font-body text-body-md text-on-surface-variant">Nenhuma compra ou orçamento ainda.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-outline-variant/20 rounded-xl border border-surface-container-highest" data-testid="customer-history">
            {events.map((e) => (
              <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-3" key={`${e.kind}-${e.reference}`}>
                <div className="min-w-0">
                  <p className="font-label text-label-md text-on-surface">
                    {HISTORY_KIND_LABELS[e.kind] ?? e.kind}{" "}
                    {e.kind === "site_order" || e.kind === "pos_sale" ? (
                      // JON-266 F: abre a lista de Pedidos já filtrada por este número.
                      <Link className="underline underline-offset-4 hover:text-primary" href={`/painel/pedidos?canal=${e.kind === "pos_sale" ? "balcao" : "site"}&q=${encodeURIComponent(e.reference)}`}>
                        {e.reference}
                      </Link>
                    ) : (
                      e.reference
                    )}
                  </p>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    {date(e.at)}
                    {e.branch ? ` · ${e.branch}` : ""}
                    {e.kind === "quote" ? ` · ${QUOTE_STATUS_LABELS[e.status] ?? e.status}` : ""}
                  </p>
                </div>
                <span className="font-label text-label-md text-on-surface">{money(e.total)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {canUpdate ? (
        <section aria-labelledby="editar" className="flex flex-col gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 md:p-6">
          <h2 className="font-headline text-headline-sm text-on-surface" id="editar">
            Dados do cliente
          </h2>
          <CustomerForm
            customerId={customer.id}
            initial={{ name: customer.name, email: customer.email ?? "", phone: formatPhone(customer.phone), document: customer.document ?? "", notes: customer.notes ?? "" }}
          />
        </section>
      ) : null}
    </div>
  );
}
