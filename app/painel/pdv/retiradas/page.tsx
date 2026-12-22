import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PickupConfirmForm, PickupTransferButton } from "@/components/painel/sales-team/team-forms";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getMyRegisters, listBranches, listPickups } from "@/features/sales-team/sales-team-data";
import { PICKUP_STATUS_LABELS } from "@/features/sales-team/sales-team-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Retiradas em outra filial — VEXO" };

/**
 * Venda numa filial com retirada em outra (JON-194): a peça fica reservada,
 * a origem registra o envio e a filial de retirada entrega com o código.
 */
export default async function RetiradasPage({ searchParams }: { searchParams: Promise<{ todas?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "pos.operate" });
  if (!canOperate) return <PanelEmptyState description="Sua função não opera o balcão." icon="lock" title="Sem permissão" />;
  const params = await searchParams;
  const showAll = params.todas === "1";
  const [pickups, branches, registers] = await Promise.all([listPickups(supabase, tenant.id, !showAll), listBranches(supabase, tenant.id), getMyRegisters(supabase, tenant.id)]);
  const name = new Map(branches.map((b) => [b.id, b.name]));
  const mine = new Set(registers.map((r) => r.branchId));

  return (
    <div className="mx-auto flex max-w-[1000px] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/pdv">
          ← PDV de balcão
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Retiradas em outra filial</h1>
        <p className="font-body text-body-md text-on-surface-variant">Peças vendidas numa filial para o cliente buscar em outra. Elas ficam reservadas até a entrega e não aparecem como disponíveis.</p>
        <Link className="w-fit font-label text-label-md text-primary underline" href={showAll ? "?" : "?todas=1"}>
          {showAll ? "Só as pendentes" : "Ver também as já retiradas"}
        </Link>
      </div>
      {pickups.length === 0 ? (
        <PanelEmptyState description="Quando uma venda for marcada para retirada em outra filial, ela aparece aqui." icon="local_shipping" title="Nenhuma retirada pendente" />
      ) : (
        <ul className="flex flex-col gap-4" data-testid="pickups-list">
          {pickups.map((p) => (
            <li className="flex flex-col gap-3 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4" data-testid="pickup-card" key={p.id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-label text-label-lg text-on-surface">
                    {p.code} · <Link className="text-primary underline" href={`/painel/pdv/vendas/${p.saleId}`}>ver venda</Link>
                  </p>
                  <p className="font-body text-body-sm text-on-surface-variant">
                    {name.get(p.originBranchId) ?? "Origem"} → {name.get(p.pickupBranchId) ?? "Retirada"}
                    {p.customerName ? ` · ${p.customerName}` : ""}
                  </p>
                </div>
                <span className="rounded-full border border-outline-variant/50 px-3 py-1 font-label text-label-md text-on-surface" data-testid="pickup-status">
                  {PICKUP_STATUS_LABELS[p.status] ?? p.status}
                </span>
              </div>
              <ul className="font-body text-body-sm text-on-surface">
                {p.items.map((i, index) => (
                  <li key={index}>
                    {i.quantity} × {i.label}
                  </li>
                ))}
              </ul>
              {p.status === "awaiting_transfer" ? (
                mine.has(p.originBranchId) ? <PickupTransferButton pickupId={p.id} /> : <p className="font-body text-body-sm text-on-surface-variant">Aguardando a filial de origem enviar.</p>
              ) : null}
              {p.status === "ready" ? (
                mine.has(p.pickupBranchId) ? <PickupConfirmForm pickupId={p.id} /> : <p className="font-body text-body-sm text-on-surface-variant">Pronto na filial de retirada.</p>
              ) : null}
              {p.status === "picked_up" ? (
                <p className="font-body text-body-sm text-on-surface-variant">
                  Retirado {p.pickedUpAt ? `em ${new Date(p.pickedUpAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}` : ""}
                  {p.pickedUpByName ? ` por ${p.pickedUpByName}` : ""}.
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
