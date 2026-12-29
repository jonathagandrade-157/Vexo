import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { PrintButton } from "@/components/painel/fulfillment/print-button";
import { getPackageLabel } from "@/features/fulfillment/fulfillment-data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Etiqueta — Only Seller" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Etiqueta de conferência do volume (transportadora, rastreio, conteúdo). */
export default async function PackageLabelPage({ params }: { params: Promise<{ packageId: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { packageId } = await params;
  if (!UUID.test(packageId)) notFound();
  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fulfillment.operate" });
  if (!canOperate) notFound();
  const label = await getPackageLabel(tenant.id, packageId);
  if (!label || label.method !== "shipping" || !label.tracking_code) notFound();
  const a = label.address;

  return (
    <div className="mx-auto flex max-w-[420px] flex-col gap-4 rounded-xl border-2 border-on-surface bg-surface p-5 text-on-surface" data-testid="package-label">
      <div className="flex items-center justify-between gap-2">
        <strong className="font-headline text-title-lg">{tenant.name}</strong>
        <span className="font-label text-label-md">
          Volume {label.number}/{label.totalPackages}
        </span>
      </div>
      <div>
        <p className="font-label text-label-md">{label.carrier}</p>
        <p className="break-all font-headline text-headline-sm tracking-widest" data-testid="label-tracking">
          {label.tracking_code}
        </p>
      </div>
      <div className="font-body text-body-md">
        <p className="font-label text-label-md">Destinatário</p>
        <p>{label.fulfillments.customer_name ?? "Ver pedido no canal"}</p>
        {a ? (
          <p>
            {a.street}, {a.number}
            {a.complement ? ` — ${a.complement}` : ""} · {a.neighborhood} · {a.city}/{a.state} · CEP {a.zip}
          </p>
        ) : null}
      </div>
      <div className="font-body text-body-sm">
        <p className="font-label text-label-md">
          Pedido {label.fulfillments.source_ref} · {label.fulfillments.channel}
        </p>
        <ul>
          {label.fulfillment_package_items.map((i, n) => (
            <li key={n}>
              {i.quantity}× {i.fulfillment_lines.label}
              {i.fulfillment_lines.sku ? ` (${i.fulfillment_lines.sku})` : ""}
            </li>
          ))}
        </ul>
      </div>
      <PrintButton />
    </div>
  );
}
