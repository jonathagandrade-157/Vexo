import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { DocumentActions } from "@/components/painel/fiscal/fiscal-forms";
import { getFiscalDocument } from "@/features/fiscal/fiscal-data";
import { ENVIRONMENT_LABELS, EVENT_LABELS, formatAccessKey, KIND_LABELS, maskTaxDocument, SOURCE_LABELS, STATUS_LABELS } from "@/features/fiscal/fiscal-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Documento fiscal — VEXO" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function money(cents: number) {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export default async function FiscalDocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fiscal.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fiscal.manage" }),
  ]);
  if (!canView) return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o fiscal desta loja.</p>;
  const d = await getFiscalDocument(tenant.id, id);
  if (!d) notFound();

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="font-label text-label-md text-primary" href="/painel/fiscal">
          ← Fiscal
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface" data-testid="fiscal-title">
          {KIND_LABELS[d.kind]} nº {d.number} · série {d.series}
        </h1>
        {d.environment === "simulated" ? (
          <p className="w-fit rounded-full border border-outline-variant/50 px-3 py-1 font-label text-label-md text-on-surface-variant" data-testid="fiscal-simulated-badge">
            {ENVIRONMENT_LABELS.simulated}
          </p>
        ) : null}
        <p className="font-body text-body-sm text-on-surface-variant">
          {SOURCE_LABELS[d.sourceType]} {d.sourceRef} · {maskTaxDocument(d.recipientDocument)}
          {d.recipientName ? ` · ${d.recipientName}` : ""}
          {d.related ? (
            <>
              {" · referencia "}
              <Link className="text-primary hover:underline" data-testid="fiscal-related" href={`/painel/fiscal/${d.related.id}`}>
                NFC-e nº {d.related.number}
              </Link>
            </>
          ) : null}
        </p>
      </div>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-lg border border-surface-container-highest p-3">
          <p className="font-label text-label-md text-on-surface-variant">Situação</p>
          <p className="font-headline text-title-lg text-on-surface" data-testid="fiscal-status">
            {STATUS_LABELS[d.status]}
          </p>
        </div>
        <div className="rounded-lg border border-surface-container-highest p-3">
          <p className="font-label text-label-md text-on-surface-variant">Valor</p>
          <p className="font-headline text-title-lg text-on-surface">{money(d.totalCents)}</p>
        </div>
        <div className="rounded-lg border border-surface-container-highest p-3">
          <p className="font-label text-label-md text-on-surface-variant">Envios</p>
          <p className="font-headline text-title-lg text-on-surface" data-testid="fiscal-attempts">
            {d.attempts}
          </p>
        </div>
        <div className="rounded-lg border border-surface-container-highest p-3">
          <p className="font-label text-label-md text-on-surface-variant">Protocolo</p>
          <p className="break-all font-headline text-title-lg text-on-surface" data-testid="fiscal-protocol">
            {d.protocol ?? "—"}
          </p>
        </div>
      </section>

      <p className="break-all font-mono text-body-sm text-on-surface-variant" data-testid="fiscal-access-key">
        Chave: {formatAccessKey(d.accessKey)}
      </p>
      {d.status === "rejected" ? (
        <p className="font-body text-body-md text-error" data-testid="fiscal-rejection" role="alert">
          {d.rejectionCode} — {d.rejectionMessage}
        </p>
      ) : null}
      {d.cancelReason ? <p className="font-body text-body-sm text-on-surface-variant">Cancelado: {d.cancelReason}</p> : null}

      {canManage ? <DocumentActions id={d.id} status={d.status} /> : null}

      <section className="flex flex-col gap-2">
        <h2 className="font-headline text-title-lg text-on-surface">Itens</h2>
        <ul className="flex flex-col divide-y divide-surface-container-highest rounded-lg border border-surface-container-highest">
          {d.items.map((item, i) => (
            <li className="flex justify-between p-3 font-body text-body-sm" key={i}>
              <span>
                {item.quantity} × {item.description}
              </span>
              <span>{money(item.quantity * item.unit_cents)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-headline text-title-lg text-on-surface">Histórico</h2>
        <ol className="flex flex-col gap-1" data-testid="fiscal-events">
          {d.events.map((e, i) => (
            <li className="font-body text-body-sm text-on-surface" key={i}>
              {new Date(e.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: "America/Sao_Paulo" })} · {EVENT_LABELS[e.kind]}
              {e.attempt ? ` (envio ${e.attempt})` : ""}
              {e.code ? ` · ${e.code}` : ""}
              {e.message ? ` — ${e.message}` : ""}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
