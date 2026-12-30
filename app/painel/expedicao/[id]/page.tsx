import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { NewPackageButtons, PackageCard } from "@/components/painel/fulfillment/fulfillment-forms";
import { getFulfillment } from "@/features/fulfillment/fulfillment-data";
import { EVENT_LABELS, FULFILLMENT_STATUS_LABELS } from "@/features/fulfillment/fulfillment-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Expedição do pedido — Only Seller" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FulfillmentPage({ params }: { params: Promise<{ id: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const supabase = await createSupabaseServerClient();
  const { data: canOperate } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fulfillment.operate" });
  if (!canOperate) return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para a expedição desta loja.</p>;
  const f = await getFulfillment(tenant.id, id);
  if (!f) notFound();
  const open = f.status === "open" || f.status === "partial";
  const missing = f.lines.reduce((s, l) => s + (l.quantity - l.allocated), 0);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className="font-label text-label-md text-primary" href="/painel/expedicao">
          ← Expedição
        </Link>
        <h1 className="break-words font-headline text-headline-md text-on-surface" data-testid="fulfillment-title">
          {f.channel} · {f.sourceRef}
        </h1>
        <p className="font-body text-body-sm text-on-surface-variant">
          <span data-testid="fulfillment-status">{FULFILLMENT_STATUS_LABELS[f.status]}</span>
          {f.customerName ? ` · ${f.customerName}` : ""}
          {f.sourceType === "site_order" ? (
            <>
              {" · "}
              <Link className="text-primary hover:underline" href={`/painel/pedidos/${f.sourceId}`}>
                ver pedido
              </Link>
            </>
          ) : null}
        </p>
      </div>

      <section className="flex flex-col gap-3 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
        <h2 className="font-headline text-headline-sm text-on-surface">Separação por variação</h2>
        <ul className="flex flex-col gap-2" data-testid="fulfillment-lines">
          {f.lines.map((l) => (
            <li className="flex min-w-0 flex-wrap items-center justify-between gap-2" key={l.id}>
              <span className="min-w-0 break-words font-body text-body-md text-on-surface">
                {l.label}
                <span className="block font-body text-body-sm text-on-surface-variant">
                  {[l.sku ? `SKU ${l.sku}` : null, l.barcode ? `EAN ${l.barcode}` : null].filter(Boolean).join(" · ") || "sem código cadastrado"}
                </span>
              </span>
              <span className={`font-label text-label-md ${l.allocated >= l.quantity ? "text-primary" : "text-on-surface"}`}>
                {l.allocated}/{l.quantity} separados · {l.out} saíram
              </span>
            </li>
          ))}
        </ul>
        {open && missing > 0 ? <p className="font-body text-body-sm text-on-surface-variant">Faltam {missing} unidade(s) para separar.</p> : null}
      </section>

      <div className="flex flex-col gap-3">
        <h2 className="font-headline text-headline-sm text-on-surface">Volumes</h2>
        {f.packages.length === 0 ? <p className="font-body text-body-sm text-on-surface-variant">Crie um volume para começar a separar.</p> : null}
        <div className="grid gap-3 md:grid-cols-2">
          {f.packages.map((p) => (
            <PackageCard buyerSeesPickupCode={f.sourceType === "site_order"} fulfillmentId={f.id} key={`${p.id}:${p.status}`} pkg={p} />
          ))}
        </div>
        {open && missing > 0 ? <NewPackageButtons allowPickup={f.sourceType === "site_order"} fulfillmentId={f.id} /> : null}
      </div>

      <section className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
        <h2 className="mb-3 font-headline text-headline-sm text-on-surface">Eventos</h2>
        <ol className="flex flex-col gap-2" data-testid="fulfillment-events">
          {f.events.map((e, i) => (
            <li className={`border-l-2 pl-3 ${e.kind === "scan_error" ? "border-error" : "border-outline-variant/30"}`} key={i}>
              <span className={`font-label text-label-sm ${e.kind === "scan_error" ? "text-error" : "text-on-surface"}`}>
                {EVENT_LABELS[e.kind] ?? e.kind}
                {e.packageNumber ? ` · volume ${e.packageNumber}` : ""}
                {e.code ? ` · ${e.code}` : ""}
              </span>
              <span className="block font-body text-body-sm text-on-surface-variant">
                {formatBrasilia(e.createdAt, "dateTime")}
                {e.actorName ? ` · ${e.actorName}` : ""}
              </span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
