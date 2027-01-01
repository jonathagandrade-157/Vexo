import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CatalogTabs } from "@/components/painel/catalog-tabs";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PlanLimitIndicator } from "@/components/painel/plan-limit-indicator";
import { CatalogGridClient } from "@/components/painel/products/catalog-grid-client";
import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { listCatalogCards } from "@/features/products/catalog-cards";
import { OUT_OF_STOCK_FILTER } from "@/features/products/out-of-stock";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { LiveRefresh } from "@/components/painel/live-refresh";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { Icon } from "@/components/ui/icon";

export const metadata: Metadata = { title: "Produtos" };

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
        <div className="flex flex-wrap items-center gap-3">
          {canUpdate && hasFeature(commercialContext, "bulk_import") ? (
            <Link
              className="flex items-center justify-center gap-2 os-press rounded-button border border-line px-4 py-2.5 font-label text-label-md text-on-surface transition-colors hover:bg-raised"
              data-testid="products-import-link"
              href="/painel/produtos/importar"
            >
              <Icon name="upload" size={20} />
              Importar planilha
            </Link>
          ) : null}
          {canCreate ? (
            <Link
              className="flex items-center justify-center gap-2 os-press rounded-button bg-accent px-5 py-2.5 font-label text-label-md text-on-accent transition-colors hover:bg-accent-hover"
              href="/painel/produtos/novo"
            >
              <Icon name="add" size={20} />
              Adicionar produto
            </Link>
          ) : null}
        </div>
      </div>

      <PlanLimitIndicator count={allProducts.length} limit={commercialContext.limits.productsLimit} resourceLabel="produtos" />

      {onlyOutOfStock ? (
        <p className="rounded-lg border border-line bg-raised px-4 py-3 font-body text-body-sm text-on-surface" data-testid="out-of-stock-filter" data-total={products.length} role="status">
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
                className="rounded-lg border border-dashed border-line px-4 py-2 font-label text-label-md text-primary transition-colors hover:bg-raised"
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
        <CatalogGridClient canCreate={Boolean(canCreate)} canDelete={Boolean(canDelete)} canEdit={Boolean(canUpdate)} cards={products} />
      )}
    </div>
  );
}
