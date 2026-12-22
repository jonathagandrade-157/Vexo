import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { OpenCaseForm } from "@/components/painel/after-sales/after-sales-forms";
import { findSaleForAfterSales } from "@/features/after-sales/after-sales-data";
import { CASE_STATUS_LABELS } from "@/features/after-sales/after-sales-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatCents, POS_PAYMENT_LABELS, type PosPaymentMethod } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Novo atendimento — VEXO" };

export default async function NovoAtendimentoPage({ searchParams }: { searchParams: Promise<{ venda?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { venda = "" } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "after_sales.operate" });
  if (!canOperate) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para atender trocas e devoluções.</p>;
  }
  const sale = await findSaleForAfterSales(tenant.id, venda);
  if (!sale) notFound();

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className="font-label text-label-md text-primary" href="/painel/pdv/atendimento">
          ← Trocas e devoluções
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface" data-testid="case-sale-number">
          Venda {sale.saleNumber}
        </h1>
        <p className="font-body text-body-sm text-on-surface-variant">
          {new Date(sale.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })} · {formatCents(sale.totalCents)}
          {sale.paymentMethod ? ` · ${POS_PAYMENT_LABELS[sale.paymentMethod as PosPaymentMethod] ?? sale.paymentMethod}` : ""}
          {sale.operatorName ? ` · vendida por ${sale.operatorName}` : ""}
        </p>
        {sale.cases.length > 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">
            Atendimentos desta venda:{" "}
            {sale.cases.map((c, i) => (
              <span key={c.caseId}>
                {i > 0 ? ", " : ""}
                <Link className="text-primary underline" href={`/painel/pdv/atendimento/${c.caseId}`}>
                  {c.protocol}
                </Link>{" "}
                ({CASE_STATUS_LABELS[c.status]})
              </span>
            ))}
          </p>
        ) : null}
      </div>
      <OpenCaseForm sale={sale} />
    </div>
  );
}
