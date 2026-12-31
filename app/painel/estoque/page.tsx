import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { LocationForm, StartCountForm } from "@/components/painel/inventory/inventory-forms";
import { listInventoryOverview, listStockCounts, listStockLocations } from "@/features/inventory/inventory-data";
import { COUNT_STATUS_LABELS } from "@/features/inventory/inventory-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Estoque — Only Seller" };

function itemHref(productId: string, variantId: string | null) {
  return `/painel/estoque/item?produto=${productId}${variantId ? `&variacao=${variantId}` : ""}`;
}

/** JON-266 F — "Comprar" abre a nova compra já com o item. */
function buyHref(productId: string, variantId: string | null) {
  return `/painel/compras/novo?produto=${productId}${variantId ? `&variacao=${variantId}` : ""}`;
}

/** Inventário (JON-187): físico, reservado e disponível; depósitos e contagens. */
export default async function EstoquePage({ searchParams }: { searchParams: Promise<{ busca?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { busca = "" } = await searchParams;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canCount }, { data: canManage }, { data: canBuy }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.count" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.manage" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "purchases.manage" }),
  ]);
  if (!canView) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o estoque desta loja.</p>;
  }
  const [rows, locations, counts] = await Promise.all([listInventoryOverview(tenant.id, busca), listStockLocations(tenant.id), listStockCounts(tenant.id)]);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Estoque</h1>
        <p className="mt-2 max-w-2xl font-body text-body-sm text-on-surface-variant">
          <strong>Físico</strong> é o que está nos depósitos. <strong>Reservado</strong> está separado e fora da venda. <strong>Disponível</strong> = físico − reservado: é o número que o site, o
          PDV e os canais de venda mostram.
        </p>
        <Link className="mt-3 inline-flex w-fit font-label text-label-md text-primary underline" data-testid="inventory-serials-link" href="/painel/estoque/series">
          Números de série e garantia
        </Link>
      </div>
      <ModuleTabs active="posicao" set="estoque" />

      <section className="flex flex-col gap-3">
        <form className="flex gap-2" role="search">
          <input className="w-full rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md" data-testid="inventory-search" defaultValue={busca} name="busca" placeholder="Buscar por nome ou SKU" />
          <button className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md" type="submit">
            Buscar
          </button>
        </form>
        {rows.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum item encontrado.</p>
        ) : (
          <div aria-label="Estoque" role="region" tabIndex={0} className="relative overflow-x-auto rounded-lg border border-surface-container-highest">
            <table className="w-full min-w-[520px] font-body text-body-sm" data-testid="inventory-table">
              <thead className="bg-surface-container-low text-left text-on-surface-variant">
                <tr>
                  <th className="p-3">Item</th>
                  <th className="p-3 text-right">Físico</th>
                  <th className="p-3 text-right">Reservado</th>
                  <th className="p-3 text-right">Disponível</th>
                  {canBuy ? <th className="p-3 text-right">Ação</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {rows.map((r) => (
                  <tr key={`${r.productId}:${r.variantId ?? ""}`}>
                    <td className="p-3">
                      <Link className="text-primary hover:underline" href={itemHref(r.productId, r.variantId)}>
                        {r.label}
                      </Link>
                      {r.sku ? <span className="block text-on-surface-variant">{r.sku}</span> : null}
                    </td>
                    <td className="p-3 text-right">{r.physical}</td>
                    <td className="p-3 text-right">{r.reserved}</td>
                    <td className="p-3 text-right font-label text-label-md">{r.available}</td>
                    {canBuy ? (
                      <td className="p-3 text-right">
                        <Link className="whitespace-nowrap text-primary hover:underline" data-testid="inventory-buy-link" href={buyHref(r.productId, r.variantId)}>
                          Comprar
                          <span className="sr-only"> {r.label}</span>
                        </Link>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Contagens</h2>
        {canCount && locations.length > 0 ? <StartCountForm locations={locations} /> : null}
        {counts.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhuma contagem ainda. Conte com o celular ou um leitor de código de barras.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="count-list">
            {counts.map((c) => (
              <li key={c.id}>
                <Link className="flex flex-col gap-1 p-3 hover:bg-surface-container-low sm:flex-row sm:justify-between" href={`/painel/estoque/contagem/${c.id}`}>
                  <span className="font-label text-label-md text-on-surface">
                    {c.locationName} · {formatBrasilia(c.createdAt, "dateTime")}
                  </span>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {COUNT_STATUS_LABELS[c.status] ?? c.status} · {c.lines} item(ns)
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Depósitos</h2>
        {locations.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">O depósito &quot;Estoque central&quot; é criado no primeiro movimento.</p>
        ) : (
          <ul className="flex flex-wrap gap-2" data-testid="location-list">
            {locations.map((l) => (
              <li className="rounded-full border border-surface-container-highest px-3 py-1 font-body text-body-sm text-on-surface" key={l.id}>
                {l.name}
                {l.isDefault ? " (padrão)" : ""}
                {!l.isActive ? " (inativo)" : ""}
              </li>
            ))}
          </ul>
        )}
        {canManage ? <LocationForm /> : null}
      </section>
    </div>
  );
}
