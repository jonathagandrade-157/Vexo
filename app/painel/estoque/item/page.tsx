import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { ReservationActions, ReserveForm, TransferForm, WriteOffForm } from "@/components/painel/inventory/inventory-forms";
import { getInventoryItem, listStockLocations } from "@/features/inventory/inventory-data";
import { MOVEMENT_EXPLANATIONS } from "@/features/inventory/inventory-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Estoque do item — VEXO" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function signed(n: number) {
  return n > 0 ? `+${n}` : String(n);
}

export default async function EstoqueItemPage({ searchParams }: { searchParams: Promise<{ produto?: string; variacao?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { produto, variacao } = await searchParams;
  if (!produto || !UUID.test(produto) || (variacao && !UUID.test(variacao))) notFound();
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.manage" }),
  ]);
  if (!canView) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o estoque desta loja.</p>;
  }
  const item = await getInventoryItem(tenant.id, produto, variacao ?? null);
  if (!item) notFound();
  const locations = await listStockLocations(tenant.id);
  const { state, label } = item;
  const variantId = variacao ?? null;

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div>
        <Link className="font-label text-label-md text-primary" href="/painel/estoque">
          ← Estoque
        </Link>
        <h1 className="mt-2 font-headline text-headline-md text-on-surface" data-testid="inventory-item-title">
          {label}
        </h1>
      </div>

      <section className="grid grid-cols-3 gap-3" data-testid="inventory-numbers">
        {(
          [
            ["physical", "Físico", state.physical, "nos depósitos"],
            ["reserved", "Reservado", state.reserved, "separado, fora da venda"],
            ["available", "Disponível", state.available, "à venda no site, PDV e canais"],
          ] as const
        ).map(([key, title, value, hint]) => (
          <div className="rounded-lg border border-surface-container-highest p-3" key={key}>
            <p className="font-label text-label-md text-on-surface-variant">{title}</p>
            <p className="font-headline text-headline-md text-on-surface" data-testid={`inventory-${key}`}>
              {value}
            </p>
            <p className="font-body text-body-sm text-on-surface-variant">{hint}</p>
          </div>
        ))}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Por depósito</h2>
        <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="inventory-locations">
          {state.locations.map((l) => (
            <li className="flex justify-between p-3 font-body text-body-sm" key={l.location_id}>
              <span>
                {l.name}
                {l.is_default ? " (padrão)" : ""}
              </span>
              <span className="font-label text-label-md" data-testid={`location-qty-${l.name}`}>
                {l.quantity}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Reservas</h2>
        {state.reservations.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhuma reserva ativa.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="reservation-list">
            {state.reservations.map((r) => (
              <li className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between" key={r.id}>
                <span className="font-body text-body-sm">
                  {r.quantity} · {r.reason}
                  {r.reference ? ` · ${r.reference}` : ""}
                </span>
                {canManage ? <ReservationActions reservationId={r.id} /> : null}
              </li>
            ))}
          </ul>
        )}
        {canManage ? <ReserveForm productId={produto} state={state} variantId={variantId} /> : null}
      </section>

      {canManage ? (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Perda ou avaria</h2>
            <WriteOffForm productId={produto} state={state} variantId={variantId} />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Transferir entre depósitos</h2>
            <TransferForm locations={locations} productId={produto} state={state} variantId={variantId} />
          </section>
        </>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">O que mudou e por quê</h2>
        <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="movement-list">
          {state.movements.map((m, i) => (
            <li className="flex flex-col gap-1 p-3" data-reason={m.reason} key={`${m.created_at}-${i}`}>
              <span className="flex flex-wrap justify-between gap-2 font-label text-label-md text-on-surface">
                <span>
                  {m.location ?? "Disponível"}
                  {m.delta !== 0 ? ` · físico ${signed(m.delta)}` : ""}
                  {m.available_delta !== 0 ? ` · disponível ${signed(m.available_delta)}` : ""}
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  {new Date(m.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}
                </span>
              </span>
              <span className="font-body text-body-sm text-on-surface-variant">
                {MOVEMENT_EXPLANATIONS[m.reason] ?? m.reason}
                {m.note ? ` — ${m.note}` : ""}
              </span>
              {m.document ? <span className="font-label text-label-md text-on-surface">Origem: {m.document}</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
