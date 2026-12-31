import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { CountScanner, ReviewCount, SubmitCount } from "@/components/painel/inventory/inventory-forms";
import { getStockCount } from "@/features/inventory/inventory-data";
import { COUNT_STATUS_LABELS } from "@/features/inventory/inventory-schema";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Contagem de estoque — Only Seller" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ContagemPage({ params }: { params: Promise<{ id: string }> }) {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const supabase = await createSupabaseServerClient();
  const [{ data: canCount }, { data: canManage }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.count" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.view" }),
  ]);
  if (!canManage) {
    return <p className="font-body text-body-md text-on-surface-variant">Você não tem permissão para ver o estoque desta loja.</p>;
  }
  const { data: canReview } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "inventory.manage" });
  const count = await getStockCount(tenant.id, id);
  if (!count) notFound();
  const divergent = count.lines.filter((l) => l.counted !== l.systemAtCount);

  return (
    <div className="mx-auto flex max-w-[1024px] flex-col gap-6">
      <div>
        <Link className="font-label text-label-md text-primary" href="/painel/estoque">
          ← Estoque
        </Link>
        <h1 className="mt-2 font-headline text-headline-md text-on-surface">Contagem · {count.locationName}</h1>
        <p className="mt-1 font-body text-body-sm text-on-surface-variant" data-testid="count-status">
          {COUNT_STATUS_LABELS[count.status] ?? count.status}
          {count.createdByName ? ` · aberta por ${count.createdByName}` : ""}
          {count.reviewedByName ? ` · revisada por ${count.reviewedByName}` : ""}
        </p>
      </div>

      {count.status === "open" && canCount ? (
        <section className="flex flex-col gap-4">
          <CountScanner countId={count.id} />
          {count.lines.length > 0 ? <SubmitCount countId={count.id} /> : null}
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="font-headline text-title-lg text-on-surface">Itens contados</h2>
        {count.lines.length === 0 ? (
          <p className="font-body text-body-sm text-on-surface-variant">Nenhum item contado ainda.</p>
        ) : (
          <div aria-label="Itens da contagem" role="region" tabIndex={0} className="overflow-x-auto rounded-lg border border-surface-container-highest">
            <table className="w-full min-w-[480px] font-body text-body-sm" data-testid="count-lines">
              <thead className="bg-surface-container-low text-left text-on-surface-variant">
                <tr>
                  <th className="p-3">Item</th>
                  <th className="p-3 text-right">Contado</th>
                  {count.status !== "open" ? <th className="p-3 text-right">Sistema</th> : null}
                  {count.status !== "open" ? <th className="p-3 text-right">Diferença</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {count.lines.map((l) => {
                  const diff = l.counted - l.systemAtCount;
                  return (
                    <tr data-diff={diff} key={l.id}>
                      <td className="p-3">{l.label}</td>
                      <td className="p-3 text-right">{l.counted}</td>
                      {count.status !== "open" ? <td className="p-3 text-right">{l.systemAtCount}</td> : null}
                      {count.status !== "open" ? (
                        <td className={`p-3 text-right font-label text-label-md ${diff === 0 ? "" : "text-error"}`}>{diff > 0 ? `+${diff}` : diff}</td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {count.status === "open" ? (
          <p className="font-body text-body-sm text-on-surface-variant">O saldo do sistema fica oculto durante a contagem, para não influenciar quem conta.</p>
        ) : null}
      </section>

      {count.status === "submitted" ? (
        <section className="flex flex-col gap-3">
          <h2 className="font-headline text-title-lg text-on-surface">Revisão</h2>
          <p className="font-body text-body-sm text-on-surface-variant" data-testid="count-divergences">
            {divergent.length === 0
              ? "Nenhuma divergência: o contado bate com o sistema."
              : `${divergent.length} item(ns) com divergência. Ao aprovar, só a diferença é aplicada: vendas feitas depois da contagem continuam valendo.`}
          </p>
          {canReview ? <ReviewCount countId={count.id} /> : <p className="font-body text-body-sm text-on-surface-variant">Aguardando um gerente aprovar.</p>}
        </section>
      ) : null}
    </div>
  );
}
