import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { InspectItemsForm, ReceiveItemsForm, SettleForm } from "@/components/painel/after-sales/after-sales-forms";
import { getAfterSalesCase } from "@/features/after-sales/after-sales-data";
import { CASE_KIND_LABELS, CASE_STATUS_LABELS, describeDifference, EVENT_LABELS, METHOD_LABELS, SETTLEMENT_LABELS } from "@/features/after-sales/after-sales-schema";
import { listStockLocations } from "@/features/inventory/inventory-data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { formatCents } from "@/features/pos/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Atendimento — VEXO" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function when(value: string) {
  return new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
}

export default async function AtendimentoDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const supabase = await createSupabaseServerClient();
  const [{ data: canOperate }, { data: canRefund }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "after_sales.operate" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "after_sales.refund" }),
  ]);
  if (!canOperate) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para atender trocas e devoluções.</p>;
  }
  const detail = await getAfterSalesCase(tenant.id, id);
  if (!detail) notFound();
  const [{ data: openSession }, locations] = await Promise.all([
    supabase.from("pos_cash_sessions").select("id").eq("tenant_id", tenant.id).eq("status", "open").maybeSingle(),
    listStockLocations(tenant.id),
  ]);
  const isOpen = detail.status === "open";

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="font-label text-label-md text-primary" href="/painel/pdv/atendimento">
          ← Trocas e devoluções
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface" data-testid="case-protocol">
          {detail.protocol} · {CASE_KIND_LABELS[detail.kind]}
        </h1>
        <p className="font-body text-body-sm text-on-surface-variant">
          Venda{" "}
          <Link className="text-primary underline" href={`/painel/pdv/vendas/${detail.saleId}`}>
            {detail.saleNumber}
          </Link>{" "}
          · {detail.reason}
          {detail.customerName ? ` · ${detail.customerName}` : ""}
        </p>
        <p className="font-label text-label-md text-on-surface" data-testid="case-status">
          {CASE_STATUS_LABELS[detail.status]} · financeiro {SETTLEMENT_LABELS[detail.settlementStatus]?.toLowerCase()}
        </p>
      </div>

      <section className="grid gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <h2 className="font-headline text-title-lg text-on-surface">Peças que voltam</h2>
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="case-items">
            {detail.items.map((i) => (
              <li className="flex flex-col gap-1 p-3 font-body text-body-sm" key={i.id}>
                <span className="font-label text-label-md">
                  {i.quantity} × {i.label} · {formatCents(i.unitPriceCents)}
                </span>
                <span className="text-on-surface-variant" data-testid="case-item-progress">
                  recebidas {i.received} · aptas {i.apt}
                  {i.location && i.apt > 0 ? ` (voltaram para ${i.location})` : ""} · avariadas {i.damaged}
                  {i.note ? ` — ${i.note}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
        {detail.newItems.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h2 className="font-headline text-title-lg text-on-surface">Peças que o cliente levou</h2>
            <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="case-new-items">
              {detail.newItems.map((i, index) => (
                <li className="p-3 font-body text-body-sm" key={index}>
                  {i.quantity} × {i.label} · {formatCents(i.unitPriceCents)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">1. Financeiro</h2>
        <p className="font-body text-body-sm text-on-surface-variant">
          Volta {formatCents(detail.returnedCents)}
          {detail.newItemsCents > 0 ? ` · leva ${formatCents(detail.newItemsCents)}` : ""} ·{" "}
          <strong data-testid="case-difference">{describeDifference(detail.differenceCents, formatCents)}</strong>
        </p>
        {detail.settlement ? (
          <p className="font-body text-body-sm text-on-surface" data-testid="case-settlement">
            {detail.settlement.kind === "charge" ? "Recebido" : detail.settlement.kind === "refund" ? "Reembolsado" : "Vale emitido"}: {formatCents(detail.settlement.amountCents)} em{" "}
            {METHOD_LABELS[detail.settlement.method]}
            {detail.settlement.storeCreditCode ? ` · código ${detail.settlement.storeCreditCode}` : ""}
            {detail.settlement.byName ? ` · por ${detail.settlement.byName}` : ""}
          </p>
        ) : detail.settlementStatus === "pending" && isOpen ? (
          <SettleForm canRefund={Boolean(canRefund)} cashOpen={Boolean(openSession)} detail={detail} />
        ) : null}
      </section>

      {isOpen ? (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">2. Recebimento das peças</h2>
            {detail.items.every((i) => i.received === i.quantity) ? (
              <p className="font-body text-body-sm text-on-surface-variant">Todas as peças foram recebidas.</p>
            ) : (
              <ReceiveItemsForm detail={detail} key={detail.items.map((i) => i.received).join(":")} />
            )}
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">3. Inspeção</h2>
            <p className="font-body text-body-sm text-on-surface-variant">Só as peças aptas voltam ao estoque, no depósito escolhido. Avariadas ficam fora da venda.</p>
            {detail.items.some((i) => i.received - i.apt - i.damaged > 0) ? (
              <InspectItemsForm
                detail={detail}
                key={detail.items.map((i) => `${i.received}:${i.apt}:${i.damaged}`).join("|")}
                locations={locations.filter((l) => l.isActive).map((l) => ({ id: l.id, name: l.name, isDefault: l.isDefault }))}
              />
            ) : (
              <p className="font-body text-body-sm text-on-surface-variant">Nada aguardando inspeção.</p>
            )}
          </section>
        </>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Histórico</h2>
        <ol className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="case-events">
          {detail.events.map((e, i) => (
            <li className="flex flex-col gap-1 p-3 sm:flex-row sm:justify-between" data-kind={e.kind} key={i}>
              <span className="font-label text-label-md text-on-surface">{EVENT_LABELS[e.kind] ?? e.kind}</span>
              <span className="font-body text-body-sm text-on-surface-variant">
                {e.actorName ?? "—"} · {when(e.createdAt)}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
