import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { SupplierForm } from "@/components/painel/purchases/purchase-forms";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listPurchaseOrders, listSuppliers } from "@/features/purchases/purchase-data";
import { formatCents, PURCHASE_STATUS_LABELS } from "@/features/purchases/purchase-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Compras — VEXO" };

/** Compras e fornecedores (JON-186). Ver: `purchases.view`; operar: `purchases.manage`. */
export default async function ComprasPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "purchases.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "purchases.manage" }),
  ]);
  if (!canView) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver as compras desta loja.</p>;
  }
  const [orders, suppliers] = await Promise.all([listPurchaseOrders(tenant.id), listSuppliers(tenant.id)]);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Compras</h1>
          <p className="mt-2 font-body text-body-sm text-on-surface-variant">Pedidos aos fornecedores, recebimento parcial e o que ainda falta chegar.</p>
        </div>
        {canManage && suppliers.some((s) => s.isActive) ? (
          <Link className="w-fit rounded-lg bg-primary-container px-4 py-2.5 font-label text-label-md text-on-primary-container" data-testid="purchase-new" href="/painel/compras/novo">
            Novo pedido de compra
          </Link>
        ) : null}
      </div>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Pedidos</h2>
        {orders.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum pedido de compra ainda.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest" data-testid="purchase-orders">
            {orders.map((o) => (
              <li key={o.id}>
                <Link className="flex flex-col gap-1 p-3 hover:bg-surface-container-low sm:flex-row sm:items-center sm:justify-between" href={`/painel/compras/${o.id}`}>
                  <span className="flex flex-col">
                    <span className="font-label text-label-md text-on-surface">
                      Pedido #{o.number} · {o.supplierName}
                    </span>
                    <span className="font-body text-body-sm text-on-surface-variant">
                      {PURCHASE_STATUS_LABELS[o.status]} · {o.ordered} peça(s){o.pending > 0 && !["closed", "cancelled"].includes(o.status) ? ` · faltam ${o.pending}` : ""}
                      {o.expectedAt ? ` · previsão ${formatBrasilia(o.expectedAt, "date")}` : ""}
                    </span>
                  </span>
                  <span className="font-label text-label-md text-on-surface">{formatCents(o.totalCents)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Fornecedores</h2>
        {suppliers.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Cadastre um fornecedor para criar o primeiro pedido.</p>
        ) : (
          <ul className="flex flex-wrap gap-2" data-testid="suppliers">
            {suppliers.map((s) => (
              <li className="rounded-full border border-surface-container-highest px-3 py-1 font-body text-body-sm text-on-surface" key={s.id}>
                {s.name}
              </li>
            ))}
          </ul>
        )}
        {canManage ? <SupplierForm /> : null}
      </section>
    </div>
  );
}
