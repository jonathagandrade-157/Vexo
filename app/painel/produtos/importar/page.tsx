import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ImportPanel } from "@/components/painel/product-import/import-panel";
import { UndoLastButton } from "@/components/painel/product-import/undo-last-button";
import { UpgradeCta } from "@/components/painel/upgrade-cta";
import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { isWindowPending } from "@/features/product-import/load";
import { formatBrasilia } from "@/lib/date/brasilia";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Importar planilha" };

interface BatchRow {
  id: string;
  mode: "products" | "stock";
  file_name: string;
  status: "applied" | "undone";
  created_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  created_at: string;
}

/**
 * K1 — importação de produtos e estoque por planilha. O plano decide (chave `bulk_import`, ligada pelo MASTER em
 * Planos → Recursos liberados); o servidor confere de novo em cada ação. Sem a chave/tabelas ainda no banco (janela de
 * migration), a tela diz isso em vez de oferecer um botão que não funciona.
 */
export default async function ImportarProdutosPage() {
  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;
  const supabase = await createSupabaseServerClient();

  const [{ data: canUpdate }, { data: canDelete }, context, featureKnown] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.update" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.delete" }),
    getTenantCommercialContext(tenant.id),
    supabase.from("features").select("id", { head: true, count: "exact" }).eq("key", "bulk_import"),
  ]);
  if (!canUpdate) redirect("/painel/produtos");

  const enabled = hasFeature(context, "bulk_import");
  const windowPending = (featureKnown.count ?? 0) === 0;
  const { data: history, error: historyError } = enabled
    ? await supabase.from("product_import_batches").select("id, mode, file_name, status, created_count, updated_count, skipped_count, failed_count, created_at").eq("tenant_id", tenant.id).order("created_at", { ascending: false }).limit(5)
    : { data: null, error: null };
  const batches = (history ?? []) as BatchRow[];
  // "Desfazer a última importação": só a mais recente oferece o botão (o componente fica montado depois de desfeita, para mostrar o resultado).
  const latestId = batches[0]?.id;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link className="font-body text-body-sm text-primary underline" href="/painel/produtos">← Produtos</Link>
        <h1 className="mt-2 font-headline text-headline-md text-on-surface">Importar planilha</h1>
        <p className="mt-1 font-body text-body-md text-on-surface-variant">
          Traga produtos ou estoque de uma planilha (.csv ou .xlsx). Você vê tudo antes de gravar e pode desfazer a última importação.
        </p>
      </div>

      {windowPending ? (
        <p className="rounded-lg border border-line bg-raised px-4 py-3 font-body text-body-md text-on-surface" data-testid="import-unavailable" role="status">
          A importação por planilha fica disponível depois da janela de manutenção.
        </p>
      ) : !enabled ? (
        <div data-testid="import-upgrade"><UpgradeCta featureName="A importação por planilha" /></div>
      ) : (
        <>
          <ImportPanel />
          <section aria-labelledby="import-history" className="flex flex-col gap-3" data-testid="import-history">
            <h2 className="font-headline text-headline-sm text-on-surface" id="import-history">Últimas importações</h2>
            {isWindowPending(historyError) || batches.length === 0 ? (
              <p className="font-body text-body-sm text-on-surface-variant">Nenhuma importação ainda.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-raised">
                {batches.map((batch) => (
                  <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-status={batch.status} key={batch.id}>
                    <span className="flex flex-col">
                      <span className="break-all font-label text-label-md text-on-surface">{batch.file_name}</span>
                      <span className="font-body text-body-sm text-on-surface-variant">
                        {formatBrasilia(batch.created_at)} · {batch.mode === "products" ? `${batch.created_count} criados` : `${batch.updated_count} estoques`} · {batch.skipped_count} puladas · {batch.failed_count} com erro
                        {batch.status === "undone" ? " · desfeita" : ""}
                      </span>
                    </span>
                    {batch.id === latestId && canDelete ? <UndoLastButton batchId={batch.id} undone={batch.status === "undone"} /> : null}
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
