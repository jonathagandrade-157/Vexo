import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { findSaleForAfterSales, listAfterSalesCases } from "@/features/after-sales/after-sales-data";
import { CASE_KIND_LABELS, CASE_STATUS_LABELS, describeDifference } from "@/features/after-sales/after-sales-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatCents } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Trocas e devoluções — VEXO" };

/** Pós-venda do balcão (JON-188): localizar a venda e acompanhar os atendimentos. */
export default async function AtendimentoPage({ searchParams }: { searchParams: Promise<{ venda?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { venda = "" } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "after_sales.operate" });
  if (!canOperate) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para atender trocas e devoluções.</p>;
  }
  const query = venda.trim();
  const sale = query.length >= 3 ? await findSaleForAfterSales(tenant.id, query) : null;
  if (sale) redirect(`/painel/pdv/atendimento/novo?venda=${encodeURIComponent(sale.saleNumber)}`);
  const cases = await listAfterSalesCases(tenant.id);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="font-label text-label-md text-primary" href="/painel/pdv">
          ← PDV
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Trocas e devoluções</h1>
        <p className="font-body text-body-sm text-on-surface-variant">Localize a venda pelo número do comprovante para abrir um atendimento com protocolo.</p>
      </div>

      <form className="flex flex-col gap-2 sm:flex-row" role="search">
        <input
          className="w-full rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md"
          data-testid="after-sales-sale-search"
          defaultValue={venda}
          name="venda"
          placeholder="Número da venda (ou os últimos dígitos)"
        />
        <button className="w-fit rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container" data-testid="after-sales-sale-find" type="submit">
          Localizar venda
        </button>
      </form>
      {query.length > 0 && !sale ? (
        <p className="font-body text-body-sm text-error" role="alert">
          Nenhuma venda encontrada com esse número.
        </p>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Atendimentos</h2>
        {cases.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum atendimento ainda.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="after-sales-cases">
            {cases.map((c) => (
              <li key={c.id}>
                <Link className="flex flex-col gap-1 p-3 hover:bg-surface-container-low sm:flex-row sm:justify-between" href={`/painel/pdv/atendimento/${c.id}`}>
                  <span className="font-label text-label-md text-on-surface">
                    {c.protocol} · {CASE_KIND_LABELS[c.kind]} · venda {c.saleNumber}
                  </span>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {CASE_STATUS_LABELS[c.status]} · {describeDifference(c.differenceCents, formatCents)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
