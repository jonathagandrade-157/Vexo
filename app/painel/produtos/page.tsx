import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CatalogTabs } from "@/components/painel/catalog-tabs";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PlanLimitIndicator } from "@/components/painel/plan-limit-indicator";
import { CatalogGridClient } from "@/components/painel/products/catalog-grid-client";
import { getTenantCommercialContext } from "@/features/commercial/tenant-plan";
import { listCatalogCards } from "@/features/products/catalog-cards";
import { OUT_OF_STOCK_FILTER } from "@/features/products/out-of-stock";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { LiveRefresh } from "@/components/painel/live-refresh";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Produtos — Only Seller" };

export default async function ProdutosPage({ searchParams }: { searchParams: Promise<{ filtro?: string }> }) {
  const onlyOutOfStock = (await searchParams).filtro === OUT_OF_STOCK_FILTER;
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const [{ data: canView }, { data: canCreate }, { data: canUpdate }, { data: canDelete }, commercialContext] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.create" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.update" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.delete" }),
    getTenantCommercialContext(tenant.id),
  ]);

  if (!canView) {
    return (
      <div className="flex flex-col gap-8">
        <CatalogTabs active="produtos" />
        <PanelEmptyState
          description="Sua função não tem acesso à visualização de produtos."
          icon="lock"
          title="Sem permissão"
        />
      </div>
    );
  }

  const allProducts = await listCatalogCards(tenant.id);
  // O limite do plano conta o catálogo inteiro; o filtro só muda o que a grade mostra.
  const products = onlyOutOfStock ? allProducts.filter((card) => card.outOfStock) : allProducts;

  return (
    <div className="flex flex-col gap-8">
      <CatalogTabs active="produtos" />

      <div className="flex flex-col items-start justify-between gap-4 md:flex-row md:items-end">
        <div>
          <h1 className="font-headline text-headline-md text-on-surface">Produtos</h1>
          <p className="mt-1 font-body text-body-md text-on-surface-variant">
            Gerencie seu catálogo e mantenha sua loja sempre atualizada.
          </p>
          <div className="mt-2">
            <LiveRefresh tenantId={tenant.id} topics={["stock"]} />
          </div>
        </div>
        {canCreate ? (
          <Link
            className="flex items-center justify-center gap-2 rounded-lg bg-primary-container px-5 py-2.5 font-label text-label-md text-on-primary-container shadow-[0_0_15px_rgba(124,58,237,0.2)] transition-colors hover:bg-primary-container/90"
            href="/painel/produtos/novo"
          >
            <span className="material-symbols-outlined text-[20px]">add</span>
            Adicionar produto
          </Link>
        ) : null}
      </div>

      <PlanLimitIndicator count={allProducts.length} limit={commercialContext.limits.productsLimit} resourceLabel="produtos" />

      {onlyOutOfStock ? (
        <p className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 font-body text-body-sm text-on-surface" data-testid="out-of-stock-filter" data-total={products.length} role="status">
          {products.length === 0
            ? "Nenhum produto ativo sem estoque."
            : `Mostrando ${products.length === 1 ? "1 produto ativo" : `${products.length} produtos ativos`} sem estoque. Reponha o estoque ou pause a venda.`}{" "}
          <Link className="font-semibold underline" href="/painel/produtos">
            Mostrar todos
          </Link>
        </p>
      ) : null}

      {products.length === 0 && onlyOutOfStock ? null : products.length === 0 ? (
        <PanelEmptyState
          action={
            canCreate ? (
              <Link
                className="rounded-lg border border-dashed border-primary/30 px-4 py-2 font-label text-label-md text-primary transition-colors hover:bg-primary/10"
                href="/painel/produtos/novo"
              >
                Adicionar meu primeiro produto
              </Link>
            ) : undefined
          }
          description="Você ainda não possui produtos cadastrados."
          icon="inventory_2"
          title="Nenhum produto cadastrado"
        />
      ) : (
        <CatalogGridClient canDelete={Boolean(canDelete)} canEdit={Boolean(canUpdate)} cards={products} />
      )}
    </div>
  );
}
