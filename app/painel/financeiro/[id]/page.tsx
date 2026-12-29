import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ReverseSettlement, SettleTitleForm } from "@/components/painel/finance/finance-forms";
import { getFinanceTitle } from "@/features/finance/finance-data";
import { DIRECTION_LABELS, formatCents, METHOD_LABELS, RESOLUTION_LABELS, SOURCE_LABELS, TITLE_STATUS_LABELS } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Título financeiro — Only Seller" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function br(day: string) {
  return formatBrasilia(day, "date");
}

export default async function FinanceTitlePage({ params }: { params: Promise<{ id: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "finance.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "finance.manage" }),
  ]);
  if (!canView) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o financeiro desta loja.</p>;
  }
  const t = await getFinanceTitle(tenant.id, id);
  if (!t) notFound();
  const openCents = t.amountCents - t.paidCents - t.adjustedCents;

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="font-label text-label-md text-primary" href="/painel/financeiro">
          ← Financeiro
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface" data-testid="title-code">
          {t.code} · {DIRECTION_LABELS[t.direction]}
        </h1>
        <p className="font-body text-body-sm text-on-surface-variant">
          {t.description} · {SOURCE_LABELS[t.sourceType]}
          {t.sourceRef ? ` ${t.sourceRef}` : ""}
          {t.counterparty ? ` · ${t.counterparty}` : ""}
          {t.installments > 1 ? ` · parcela ${t.installment}/${t.installments}` : ""}
        </p>
      </div>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {(
          [
            ["Valor", formatCents(t.amountCents), "title-amount-view"],
            [t.direction === "payable" ? "Pago" : "Recebido", formatCents(t.paidCents), "title-paid"],
            ["Em aberto", formatCents(openCents), "title-open"],
            ["Situação", `${TITLE_STATUS_LABELS[t.status]} · vence ${br(t.dueDate)}`, "title-status"],
          ] as const
        ).map(([label, value, testId]) => (
          <div className="rounded-lg border border-surface-container-highest p-3" key={testId}>
            <p className="font-label text-label-md text-on-surface-variant">{label}</p>
            <p className="font-headline text-title-lg text-on-surface" data-testid={testId}>
              {value}
            </p>
          </div>
        ))}
      </section>

      {canManage && openCents > 0 && t.status !== "cancelled" ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface">{t.direction === "payable" ? "Registrar pagamento" : "Registrar recebimento"}</h2>
          <p className="font-body text-body-sm text-on-surface-variant">Pode ser parcial: o saldo continua em aberto.</p>
          <SettleTitleForm direction={t.direction} openCents={openCents} titleId={t.id} />
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Movimentos</h2>
        {t.settlements.length === 0 && t.adjustments.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nada liquidado ainda.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="title-settlements">
            {t.settlements.map((s) => (
              <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" data-amount={s.amountCents} key={s.id}>
                <span className="font-body text-body-sm">
                  <strong>{s.reversalOf ? "Estorno" : t.direction === "payable" ? "Pagamento" : "Recebimento"}</strong> {formatCents(s.amountCents)} · {br(s.settledOn)} · {METHOD_LABELS[s.method]}
                  {s.note ? ` — ${s.note}` : ""}
                  {s.reversed ? " · estornado" : ""}
                </span>
                {canManage && !s.reversalOf && !s.reversed ? <ReverseSettlement settlementId={s.id} /> : null}
              </li>
            ))}
            {t.adjustments.map((a, i) => (
              <li className="p-3 font-body text-body-sm" key={`adj-${i}`}>
                <strong>Ajuste ({RESOLUTION_LABELS[a.kind]})</strong> {formatCents(a.amountCents)}
                {a.note ? ` — ${a.note}` : ""}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
