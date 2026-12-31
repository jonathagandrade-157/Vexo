import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ImportStatementForm, ReprocessImport, ResolveDifference } from "@/components/painel/finance/finance-forms";
import { listStatementImports } from "@/features/finance/finance-data";
import { formatCents, LINE_STATUS_LABELS, RESOLUTION_LABELS } from "@/features/finance/finance-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { formatBrasilia } from "@/lib/date/brasilia";
import { ModuleTabs } from "@/components/painel/module-tabs";

export const metadata: Metadata = { title: "Conciliação — Only Seller" };

/** Conciliação (JON-189): importar extrato/repasse, revisar diferenças, reprocessar. */
export default async function ConciliacaoPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();
  const [{ data: canView }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "finance.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "finance.manage" }),
  ]);
  if (!canView) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o financeiro desta loja.</p>;
  }
  const imports = await listStatementImports(tenant.id);

  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Link className="font-label text-label-md text-primary" href="/painel/financeiro">
          ← Financeiro
        </Link>
        <h1 className="font-headline text-headline-md text-on-surface">Conciliação</h1>
        <p className="max-w-2xl font-body text-body-sm text-on-surface-variant">
          Importe o repasse do marketplace ou o extrato do banco. Cada linha casa com um título pela referência. Quando o valor que caiu é diferente do esperado, a
          diferença fica aqui até alguém classificá-la. O mesmo arquivo importado de novo não duplica nada.
        </p>
      </div>
      <ModuleTabs active="conciliacao" set="financeiro" />

      {canManage ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface">Importar arquivo</h2>
          <ImportStatementForm />
        </section>
      ) : null}

      <section className="flex flex-col gap-6" data-testid="imports">
        {imports.length === 0 ? <p className="font-body text-body-sm text-on-surface-variant">Nenhum arquivo importado.</p> : null}
        {imports.map((imp) => (
          <article className="flex flex-col gap-2" data-file={imp.fileName} key={imp.id}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-label text-label-md text-on-surface">
                {imp.kind === "payout" ? "Repasse" : "Extrato"} · {imp.fileName} · {formatBrasilia(imp.importedAt, "dateTime")}
              </h3>
              {canManage && imp.lines.some((l) => l.status === "unmatched") ? <ReprocessImport importId={imp.id} /> : null}
            </div>
            <div aria-label="Conciliação" role="region" tabIndex={0} className="overflow-x-auto rounded-lg border border-surface-container-highest">
              <table className="w-full min-w-[760px] font-body text-body-sm" data-testid="statement-lines">
                <thead className="bg-surface-container-low text-left text-on-surface-variant">
                  <tr>
                    <th className="p-2">#</th>
                    <th className="p-2">Referência</th>
                    <th className="p-2 text-right">Esperado</th>
                    <th className="p-2 text-right">Recebido</th>
                    <th className="p-2 text-right">Diferença</th>
                    <th className="p-2">Situação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container-highest">
                  {imp.lines.map((l) => {
                    const suggestion = (l.feeCents ?? 0) > 0 ? "fee" : (l.shippingCents ?? 0) > 0 ? "shipping" : "adjustment";
                    return (
                      <tr data-line={l.lineNo} data-status={l.status} key={l.id}>
                        <td className="p-2">{l.lineNo}</td>
                        <td className="p-2">
                          {l.reference ?? "—"}
                          {l.titleCode ? (
                            <Link className="block text-primary hover:underline" href={`/painel/financeiro/${l.titleId}`}>
                              {l.titleCode}
                            </Link>
                          ) : null}
                          {imp.kind === "payout" ? (
                            <span className="block text-on-surface-variant">
                              taxa {formatCents(l.feeCents ?? 0)} · frete {formatCents(l.shippingCents ?? 0)} · ajuste {formatCents(l.adjustmentCents ?? 0)}
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2 text-right">{l.expectedCents !== null ? formatCents(l.expectedCents) : "—"}</td>
                        <td className="p-2 text-right">{formatCents(Math.abs(l.amountCents))}</td>
                        <td className="p-2 text-right font-label text-label-md" data-testid="line-difference">
                          {l.differenceCents ? formatCents(l.differenceCents) : "—"}
                        </td>
                        <td className="p-2">
                          {LINE_STATUS_LABELS[l.status]}
                          {l.resolution ? ` · ${RESOLUTION_LABELS[l.resolution]}` : ""}
                          {canManage && l.status === "difference" && (l.differenceCents ?? 0) > 0 ? <ResolveDifference lineId={l.id} suggestion={suggestion} /> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </article>
        ))}
      </section>
    </div>
  );
}
