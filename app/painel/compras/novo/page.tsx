import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PurchaseOrderForm } from "@/components/painel/purchases/purchase-forms";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listSuppliers } from "@/features/purchases/purchase-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Novo pedido de compra — Only Seller" };

export default async function NovoPedidoCompraPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const supabase = await createSupabaseServerClient();
  const { data: canManage } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "purchases.manage" });
  if (!canManage) redirect("/painel/compras");
  const suppliers = await listSuppliers(membership.tenant.id);
  if (!suppliers.some((s) => s.isActive)) redirect("/painel/compras");

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/compras">
          ← Compras
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Novo pedido de compra</h1>
      </div>
      <PurchaseOrderForm suppliers={suppliers} />
    </div>
  );
}
