import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { AssignSerialsForm, OpenWarrantyForm, SerialUnitActions, WarrantyClaimForms } from "@/components/painel/serials/serial-forms";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { listPendingSerials, listWarrantyClaims, lookupSerial } from "@/features/serials/serials-data";
import { SERIAL_EVENT_LABELS, SERIAL_STATUS_LABELS, WARRANTY_RESOLUTION_LABELS, WARRANTY_STATUS_LABELS, warrantyLabel } from "@/features/serials/serials-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Números de série e garantia — Only Seller" };

const card = "flex flex-col gap-3 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4";
const when = (iso: string) => formatBrasilia(iso, "dateTime");

/**
 * Extensão eletrônicos (JON-196): consulta pela série (venda, cliente,
 * prazo e histórico), atendimentos de garantia e vendas sem série.
 */
export default async function SeriesPage({ searchParams }: { searchParams: Promise<{ q?: string; resolvidos?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [manage, warranty, pos] = await Promise.all(
    ["serials.manage", "warranty.operate", "pos.operate"].map((key) => supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: key }).then((r) => r.data === true)),
  );
  if (!manage && !warranty && !pos) return <PanelEmptyState description="Sua função não consulta números de série." icon="lock" title="Sem permissão" />;

  const params = await searchParams;
  const q = (params.q ?? "").slice(0, 80);
  const showResolved = params.resolvidos === "1";
  const [units, claims, pending] = await Promise.all([
    lookupSerial(supabase, tenant.id, q),
    listWarrantyClaims(supabase, tenant.id, !showResolved),
    manage || pos ? listPendingSerials(supabase, tenant.id) : Promise.resolve([]),
  ]);

  return (
    <div className="mx-auto flex max-w-[1000px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/estoque">
          ← Estoque
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Números de série e garantia</h1>
        <p className="max-w-2xl font-body text-body-md text-on-surface-variant">
          Cada unidade rastreada tem um número de série: entra com a compra, sai na venda com o cliente e o prazo de garantia, e qualquer atendimento fica no histórico dela.
        </p>
        {manage ? (
          <Link className="w-fit font-label text-label-md text-primary underline" data-testid="serials-configure-link" href="/painel/estoque/series/configurar">
            Configurar produtos e registrar séries
          </Link>
        ) : null}
      </div>
      <ModuleTabs active="series" set="estoque" />

      <section aria-labelledby="serie-busca" className="flex flex-col gap-3">
        <h2 className="font-headline text-headline-sm text-on-surface" id="serie-busca">
          Consultar unidade
        </h2>
        <form className="flex gap-2" role="search">
          <input
            aria-label="Número de série"
            autoComplete="off"
            className="w-full min-w-0 rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md"
            data-testid="serial-search"
            defaultValue={q}
            name="q"
            placeholder="Leia ou digite o número de série"
          />
          <button className="rounded-lg border border-outline-variant/50 px-4 py-2 font-label text-label-md" data-testid="serial-search-submit" type="submit">
            Consultar
          </button>
        </form>
        {q && units.length === 0 ? <p className="font-body text-body-sm text-on-surface-variant">Nenhuma unidade com este número de série.</p> : null}
        {units.map((u) => (
          <article className={card} data-testid="serial-result" key={u.id}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="break-all font-mono text-label-lg text-on-surface" data-testid="serial-value">
                  {u.serial}
                </p>
                <p className="font-body text-body-sm text-on-surface-variant">{u.label}</p>
              </div>
              <span className="rounded-full border border-outline-variant/50 px-3 py-1 font-label text-label-md text-on-surface" data-testid="serial-status">
                {SERIAL_STATUS_LABELS[u.status] ?? u.status}
              </span>
            </div>
            <dl className="grid gap-2 font-body text-body-sm sm:grid-cols-2">
              <div>
                <dt className="text-on-surface-variant">Entrada</dt>
                <dd className="text-on-surface">{u.receivedRef ?? "Registro manual"}</dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Venda</dt>
                <dd className="text-on-surface" data-testid="serial-sale">
                  {u.sourceRef ? (
                    u.sourceType === "pos_sale" && u.sourceId ? (
                      <Link className="text-primary underline" href={`/painel/pdv/vendas/${u.sourceId}`}>
                        {u.sourceRef}
                      </Link>
                    ) : (
                      u.sourceRef
                    )
                  ) : (
                    "—"
                  )}
                  {u.soldAt ? ` · ${when(u.soldAt)}` : ""}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Cliente</dt>
                <dd className="text-on-surface" data-testid="serial-customer">
                  {u.customerName ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="text-on-surface-variant">Garantia</dt>
                <dd className={u.inWarranty ? "text-primary" : "text-on-surface"} data-testid="serial-warranty">
                  {warrantyLabel(u.warrantyUntil)}
                </dd>
              </div>
              {u.replaces || u.replacedBy ? (
                <div className="sm:col-span-2">
                  <dt className="text-on-surface-variant">Troca</dt>
                  <dd className="text-on-surface" data-testid="serial-replacement">
                    {u.replacedBy ? `Substituída pela ${u.replacedBy}` : `Substitui a ${u.replaces}`}
                  </dd>
                </div>
              ) : null}
            </dl>
            <ol className="flex flex-col gap-1 border-l border-outline-variant/40 pl-3 font-body text-body-sm" data-testid="serial-events">
              {u.events.map((e, i) => (
                <li key={i}>
                  <span className="text-on-surface">{SERIAL_EVENT_LABELS[e.kind] ?? e.kind}</span>
                  {e.reference ? <span className="text-on-surface-variant"> · {e.reference}</span> : null}
                  {e.note ? <span className="text-on-surface-variant"> · {e.note}</span> : null}
                  <span className="text-on-surface-variant">
                    {" "}
                    · {when(e.at)}
                    {e.actor ? ` · ${e.actor}` : ""}
                  </span>
                </li>
              ))}
            </ol>
            {warranty && u.status === "sold" && !u.claims.some((c) => c.status !== "resolved") ? <OpenWarrantyForm serialId={u.id} /> : null}
            {/* Com atendimento aberto o formulário sai da tela; o aviso vem do servidor para não sumir no recarregamento. */}
            {u.claims
              .filter((c) => c.status !== "resolved")
              .slice(0, 1)
              .map((c) => (
                <p className="font-body text-body-sm text-primary" data-testid="warranty-open-message" key={c.id} role="status">
                  Atendimento {c.code} aberto {c.withinWarranty ? "dentro da garantia" : "fora da garantia"}.
                </p>
              ))}
            {manage ? <SerialUnitActions serialId={u.id} status={u.status} /> : null}
          </article>
        ))}
      </section>

      <section aria-labelledby="garantias" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-headline text-headline-sm text-on-surface" id="garantias">
            Atendimentos de garantia
          </h2>
          <Link className="font-label text-label-md text-primary underline" href={showResolved ? "?" : "?resolvidos=1"}>
            {showResolved ? "Só os abertos" : "Ver também os resolvidos"}
          </Link>
        </div>
        {claims.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum atendimento {showResolved ? "registrado" : "em aberto"}.</p>
        ) : (
          <ul className="flex flex-col gap-4" data-testid="warranty-claims">
            {claims.map((c) => (
              <li className={card} data-testid="warranty-claim" key={c.id}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-label text-label-lg text-on-surface">
                      {c.code} ·{" "}
                      <Link className="break-all text-primary underline" href={`?q=${encodeURIComponent(c.serial)}`}>
                        {c.serial}
                      </Link>
                    </p>
                    <p className="font-body text-body-sm text-on-surface-variant">
                      {c.label}
                      {c.customerName ? ` · ${c.customerName}` : ""} · {c.withinWarranty ? "dentro da garantia" : "fora da garantia"}
                    </p>
                  </div>
                  <span className="rounded-full border border-outline-variant/50 px-3 py-1 font-label text-label-md text-on-surface" data-testid="warranty-claim-status">
                    {c.status === "resolved" && c.resolution ? WARRANTY_RESOLUTION_LABELS[c.resolution] : WARRANTY_STATUS_LABELS[c.status]}
                  </span>
                </div>
                <p className="font-body text-body-sm text-on-surface">Relato: {c.complaint}</p>
                {c.diagnosis ? <p className="font-body text-body-sm text-on-surface">Diagnóstico: {c.diagnosis}</p> : null}
                {warranty ? <WarrantyClaimForms claimId={c.id} code={c.code} status={c.status} withinWarranty={c.withinWarranty} /> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {manage || pos ? (
        <section aria-labelledby="pendentes" className="flex flex-col gap-3">
          <h2 className="font-headline text-headline-sm text-on-surface" id="pendentes">
            Vendas sem número de série
          </h2>
          <p className="font-body text-body-sm text-on-surface-variant">Pedidos do site e vendas registradas sem a série de um produto rastreado. Vincule a unidade entregue para ter a garantia.</p>
          {pending.length === 0 ? (
            <p className="font-body text-body-sm text-on-surface-variant">Nenhuma pendência.</p>
          ) : (
            <ul className="flex flex-col gap-3" data-testid="serial-pending">
              {pending.map((p) => (
                <li className={card} data-testid="serial-pending-item" key={p.itemId}>
                  <p className="font-body text-body-md text-on-surface">
                    {p.reference} · {p.label} · {p.assigned} de {p.quantity} com série
                  </p>
                  <AssignSerialsForm itemId={p.itemId} missing={p.quantity - p.assigned} sourceId={p.sourceId} sourceType={p.sourceType} />
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
