import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AccountantAccess, FiscalSettingsForm, PrepareDocumentForm } from "@/components/painel/fiscal/fiscal-forms";
import { getFiscalSettings, listAccountantGrants, listFiscalDocuments } from "@/features/fiscal/fiscal-data";
import { ENVIRONMENT_LABELS, KIND_LABELS, maskTaxDocument, SOURCE_LABELS, STATUS_LABELS } from "@/features/fiscal/fiscal-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { brasiliaDateISO } from "@/lib/date/brasilia";

export const metadata: Metadata = { title: "Fiscal — Only Seller" };

function money(cents: number) {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Fiscal (JON-190). Hoje só o emissor SIMULADO, sem valor fiscal. */
export default async function FiscalPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fiscal.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "fiscal.manage" }),
  ]);
  if (!canView) return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o fiscal desta loja.</p>;
  const [settings, documents, grants] = await Promise.all([getFiscalSettings(tenant.id), listFiscalDocuments(tenant.id), canManage ? listAccountantGrants(tenant.id) : Promise.resolve([])]);
  const month = brasiliaDateISO().slice(0, 7);

  const levels = [
    { label: "Teste simulado", state: "Disponível", detail: "Simulador local: autoriza, rejeita, perde resposta e cancela. Sem valor fiscal.", tone: "ok", id: "level-simulated" },
    {
      label: "Homologação do emissor",
      state: settings.environment === "homologation" ? "Ativa" : "Bloqueada",
      detail: "Exige decisão fiscal confirmada, emissor escolhido integrado e credencial do lojista no cofre.",
      tone: "blocked",
      id: "level-homologation",
    },
    {
      label: "Decisão fiscal",
      state: settings.decisionStatus === "confirmed" ? "Confirmada" : "Pendente",
      detail: `UF ${settings.uf ?? "—"} · operação ${settings.operation ?? "—"} · emissor ${settings.providerCandidate ?? "—"}`,
      tone: settings.decisionStatus === "confirmed" ? "ok" : "pending",
      id: "level-decision",
    },
  ];

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div>
        <h1 className="font-headline text-headline-md text-on-surface">Fiscal</h1>
        <p className="mt-1 max-w-2xl font-body text-body-sm text-on-surface-variant">
          Documentos fiscais ligados às vendas do balcão, do site e às devoluções. Ambiente atual: <strong data-testid="fiscal-environment">{ENVIRONMENT_LABELS[settings.environment]}</strong>.
        </p>
      </div>

      <section className="grid gap-3 md:grid-cols-3" data-testid="fiscal-levels">
        {levels.map((l) => (
          <div className="rounded-lg border border-surface-container-highest p-3" data-testid={l.id} key={l.id}>
            <p className="font-label text-label-md text-on-surface-variant">{l.label}</p>
            <p className={`font-headline text-title-lg ${l.tone === "ok" ? "text-primary" : l.tone === "pending" ? "text-on-surface" : "text-on-surface-variant"}`}>{l.state}</p>
            <p className="font-body text-body-sm text-on-surface-variant">{l.detail}</p>
          </div>
        ))}
      </section>

      {canManage ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface">Novo documento</h2>
          <PrepareDocumentForm />
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 className="font-headline text-title-lg text-on-surface">Documentos</h2>
          <form action="/painel/fiscal/exportar" className="flex flex-wrap items-end gap-2" method="get">
            <label className="flex flex-col gap-1">
              <span className="font-label text-label-md text-on-surface">Competência</span>
              <input className="rounded-lg border border-outline-variant/50 bg-surface px-3 py-2 font-body text-body-md" defaultValue={month} name="competencia" type="month" />
            </label>
            <button className="rounded-lg border border-outline-variant/50 px-3 py-2 font-label text-label-md" data-testid="fiscal-export" type="submit">
              Exportar CSV
            </button>
          </form>
        </div>
        {documents.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum documento ainda.</p>
        ) : (
          <div aria-label="Notas fiscais" role="region" tabIndex={0} className="overflow-x-auto rounded-lg border border-surface-container-highest">
            <table className="w-full min-w-[720px] font-body text-body-sm" data-testid="fiscal-documents">
              <thead className="bg-surface-container-low text-left text-on-surface-variant">
                <tr>
                  <th className="p-2">Documento</th>
                  <th className="p-2">Origem</th>
                  <th className="p-2">Destinatário</th>
                  <th className="p-2 text-right">Valor</th>
                  <th className="p-2">Situação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {documents.map((d) => (
                  <tr data-ref={d.sourceRef} key={d.id}>
                    <td className="p-2">
                      <Link className="text-primary hover:underline" href={`/painel/fiscal/${d.id}`}>
                        {KIND_LABELS[d.kind]} nº {d.number}
                      </Link>
                      <span className="block text-on-surface-variant">
                        série {d.series} · {d.environment === "simulated" ? "SIMULADO" : "homologação"}
                      </span>
                    </td>
                    <td className="p-2">
                      {SOURCE_LABELS[d.sourceType]} {d.sourceRef}
                    </td>
                    <td className="p-2">{maskTaxDocument(d.recipientDocument)}</td>
                    <td className="p-2 text-right">{money(d.totalCents)}</td>
                    <td className="p-2">{STATUS_LABELS[d.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {canManage ? (
        <>
          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Acesso do contador</h2>
            <p className="max-w-2xl font-body text-body-sm text-on-surface-variant">
              O contador só exporta os documentos por competência desta loja, pelo tempo concedido. Não entra na equipe nem vê o restante do painel.
            </p>
            <AccountantAccess grants={grants} />
          </section>
          <section className="flex flex-col gap-3">
            <h2 className="font-headline text-title-lg text-on-surface">Configuração e decisão fiscal</h2>
            <FiscalSettingsForm
              initial={{
                uf: settings.uf ?? "",
                operation: settings.operation ?? "",
                providerCandidate: settings.providerCandidate ?? "",
                credentialRef: settings.credentialRef ?? "",
                decisionStatus: settings.decisionStatus,
                decisionNote: settings.decisionNote ?? "",
                simulateLostResponse: settings.simulateLostResponse,
              }}
            />
          </section>
        </>
      ) : null}
    </div>
  );
}
