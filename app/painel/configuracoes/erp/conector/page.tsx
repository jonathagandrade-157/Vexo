import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ConnectErpForm, ConnectionSettings, ReprocessButton, SyncButtons } from "@/components/painel/erp/erp-connector-forms";
import { getErpConnection, getErpReconciliation, listErpRecords } from "@/features/erp/erp-connector-data";
import { ERROR_LABELS, RECORD_KIND_LABELS, RECORD_STATUS_LABELS, SOURCE_LABELS } from "@/features/erp/erp-connector-schema";
import { getErpSettings } from "@/features/erp/erp-data";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getPublicEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Conector de ERP — Only Seller" };

const DOMAIN_LABELS: Record<string, string> = { catalog: "Catálogo", price: "Preço", stock: "Estoque", fiscal: "Fiscal", finance: "Financeiro" };

/**
 * Conector de ERP (JON-192): conexão, sincronização, falhas por registro e
 * reprocessamento, conciliação de estoque. Ver exige `erp.view`; agir exige
 * `erp.manage` (conferido de novo no banco).
 */
export default async function ErpConnectorPage({ searchParams }: { searchParams: Promise<{ filtro?: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "erp.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "erp.manage" }),
  ]);
  if (!canView) return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o conector de ERP.</p>;
  const { filtro } = await searchParams;
  const filter = filtro === "todos" ? "all" : "attention";
  const [connection, settings] = await Promise.all([getErpConnection(tenant.id), getErpSettings(tenant.id)]);
  const [{ records, counts }, reconciliation] = connection ? await Promise.all([listErpRecords(tenant.id, filter), getErpReconciliation(tenant.id)]) : [{ records: [], counts: {} as Record<string, number> }, []];
  const callbackBase = `${getPublicEnv().NEXT_PUBLIC_SITE_URL.replace(/\/$/, "")}/api/webhooks/erp`;
  const when = (v: string | null) => (v ? formatBrasilia(v, "dateTime") : "nunca");

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="w-fit font-label text-label-sm text-on-surface-variant hover:text-primary" href="/painel/configuracoes/erp">
          ← Sistema de gestão (ERP)
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Conector de ERP</h1>
        <p className="font-body text-body-sm text-on-surface-variant">
          Nesta versão o conector fala com um <strong>ERP simulado</strong>: serve para validar catálogo, vendas, saldo, falhas e reprocessamento antes do ERP real do piloto, que
          só será declarado compatível depois de testado em conta de teste.
        </p>
        {settings ? (
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="erp-authorities">
            {settings.mode === "connected" ? "Modo ERP conectado. " : "Only Seller como ERP principal. "}
            {Object.entries(settings.authorities)
              .map(([k, v]) => `${DOMAIN_LABELS[k] ?? k}: ${v === "erp" ? "ERP" : "Only Seller"}`)
              .join(" · ")}
          </p>
        ) : null}
      </div>

      {!connection ? (
        <section className="flex flex-col gap-3 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
          <h2 className="font-headline text-title-lg text-on-surface">Conectar</h2>
          {canManage ? <ConnectErpForm callbackBase={callbackBase} /> : <p className="font-body text-body-sm text-on-surface-variant">Peça ao dono da loja para conectar.</p>}
        </section>
      ) : (
        <>
          <section className="flex flex-col gap-3 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 md:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-headline text-title-lg text-on-surface">ERP simulado{connection.providerCandidate ? ` · piloto: ${connection.providerCandidate}` : ""}</h2>
              <span className="rounded-full border border-outline-variant/50 px-3 py-1 font-label text-label-md text-on-surface" data-testid="erp-connection-status">
                {connection.status === "active" ? "Ativa" : "Pausada"}
                {connection.simulateUnavailable ? " · simulando indisponibilidade" : ""}
              </span>
            </div>
            <p className="font-body text-body-sm text-on-surface-variant">
              Última sincronização: {when(connection.lastSyncAt)} · catálogo: {when(connection.lastCatalogAt)} · saldo oficial: {when(connection.lastBalanceAt)}
            </p>
            {canManage ? (
              <>
                <SyncButtons />
                <details className="rounded-lg border border-outline-variant/30 p-3">
                  <summary className="cursor-pointer font-label text-label-md text-on-surface">Configuração da conexão</summary>
                  <div className="mt-3">
                    <ConnectionSettings
                      callbackUrl={`${callbackBase}/${connection.id}`}
                      initial={{
                        status: connection.status,
                        simulateUnavailable: connection.simulateUnavailable,
                        simulateLostResponse: connection.simulateLostResponse,
                        candidate: connection.providerCandidate ?? "",
                        credentialRef: connection.credentialRef ?? "",
                      }}
                    />
                  </div>
                </details>
              </>
            ) : null}
          </section>

          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-headline text-title-lg text-on-surface">Registros</h2>
              <nav className="flex gap-2 font-label text-label-md">
                <Link className={filter === "attention" ? "text-primary underline" : "text-on-surface-variant"} href="?filtro=atencao">
                  Precisam de atenção ({(counts.failed ?? 0) + (counts.review ?? 0) + (counts.dead ?? 0)})
                </Link>
                <Link className={filter === "all" ? "text-primary underline" : "text-on-surface-variant"} data-testid="erp-filter-all" href="?filtro=todos">
                  Todos
                </Link>
              </nav>
            </div>
            <p className="font-body text-body-sm text-on-surface-variant" data-testid="erp-counts">
              {Object.entries(RECORD_STATUS_LABELS)
                .filter(([k]) => counts[k])
                .map(([k, label]) => `${label}: ${counts[k]}`)
                .join(" · ") || "Nenhum registro ainda."}
            </p>
            {records.length === 0 ? (
              <p className="rounded-xl border border-outline-variant/20 bg-surface-container-low p-4 font-body text-body-sm text-on-surface-variant" data-testid="erp-records-empty">
                {filter === "attention" ? "Nada precisa de atenção." : "Nenhum registro."}
              </p>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="erp-records">
                {records.map((r) => (
                  <li className="flex min-w-0 flex-col gap-2 rounded-xl border border-outline-variant/20 bg-surface-container-low p-4" data-testid={`erp-record-${r.reference ?? r.id}`} key={r.id}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 break-words font-label text-label-lg text-on-surface">
                        {RECORD_KIND_LABELS[r.kind]}
                        {r.reference ? ` · ${r.sourceType ? `${SOURCE_LABELS[r.sourceType]} ` : ""}${r.reference}` : ""}
                      </span>
                      <span className={`font-label text-label-md ${["failed", "review", "dead"].includes(r.status) ? "text-error" : "text-on-surface"}`} data-testid="erp-record-status">
                        {RECORD_STATUS_LABELS[r.status]}
                      </span>
                    </div>
                    <span className="font-body text-body-sm text-on-surface-variant">
                      {r.attempts} tentativa(s)
                      {r.externalId ? ` · id no ERP ${r.externalId}` : ""}
                      {r.status === "failed" ? ` · próxima ${formatBrasilia(r.nextAttemptAt, "time")}` : ""}
                    </span>
                    {r.errorCode ? (
                      <span className="font-body text-body-sm text-error" data-testid="erp-record-error">
                        {ERROR_LABELS[r.errorCode] ?? r.errorCode}
                        {r.errorMessage ? ` — ${r.errorMessage}` : ""}
                      </span>
                    ) : null}
                    {canManage && ["failed", "review", "dead"].includes(r.status) ? <ReprocessButton recordId={r.id} testId={`erp-reprocess-${r.reference ?? r.id}`} /> : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Conciliação de estoque</h2>
            {reconciliation.length === 0 ? (
              <p className="font-body text-body-sm text-on-surface-variant">Nenhum item vinculado ao ERP ainda. Importe o catálogo.</p>
            ) : (
              <ul className="flex flex-col gap-1" data-testid="erp-reconciliation">
                {reconciliation.map((row) => (
                  <li className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-outline-variant/20 py-2" key={row.external_id}>
                    <span className="min-w-0 break-words font-body text-body-md text-on-surface">
                      {row.label} <span className="text-on-surface-variant">({row.external_id})</span>
                    </span>
                    <span className={`font-label text-label-md ${row.difference ? "text-error" : "text-on-surface"}`}>
                      Only Seller {row.local} · ERP {row.erp_balance ?? "—"}
                      {row.pending ? ` · ${row.pending > 0 ? "+" : ""}${row.pending} a confirmar` : ""}
                      {row.difference === null ? " · aguardando saldo do ERP" : row.difference === 0 ? " · conciliado" : ` · diferença ${row.difference}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
