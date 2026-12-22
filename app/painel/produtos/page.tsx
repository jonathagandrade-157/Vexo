import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";

import { CatalogTabs } from "@/components/painel/catalog-tabs";
import { PanelEmptyState } from "@/components/painel/panel-empty-state";
import { PlanLimitIndicator } from "@/components/painel/plan-limit-indicator";
import { ProductActions } from "@/components/painel/product-actions";
import { getTenantCommercialContext } from "@/features/commercial/tenant-plan";
import { formatPrice } from "@/features/products/format-price";
import { getProductImagePublicUrl } from "@/features/products/image-storage";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { LiveRefresh } from "@/components/painel/live-refresh";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Produtos — VEXO" };

interface InventoryRow {
  stock_quantity: number;
  low_stock_threshold: number | null;
}

interface ProductQueryRow {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  promotional_price: number | null;
  status: "active" | "inactive";
  main_image: string | null;
  category: { name: string } | { name: string }[] | null;
  /** D19.1.2 — ausente (`[]`/`null`) = "estoque não controlado" (D19.1.1 §8), nunca 0/ilimitado inferido. */
  product_inventory: InventoryRow | InventoryRow[] | null;
}

function categoryName(category: ProductQueryRow["category"]): string {
  const c = Array.isArray(category) ? category[0] : category;
  return c?.name ?? "Sem categoria";
}

function inventoryOf(row: ProductQueryRow["product_inventory"]): InventoryRow | null {
  const inv = Array.isArray(row) ? row[0] : row;
  return inv ?? null;
}

/** D19.1.2 §11 — "Sem controle" (sem linha) nunca é tratado como "sem estoque"; só uma linha com stock_quantity = 0 é. */
function StockBadge({ inventory }: { inventory: InventoryRow | null }) {
  if (!inventory) {
    return <span className="font-body text-body-sm text-on-surface-variant">Sem controle</span>;
  }
  if (inventory.stock_quantity === 0) {
    return (
      <span className="inline-flex items-center rounded-full bg-error-container/20 px-2 py-1 font-label text-label-sm uppercase text-error">
        Sem estoque
      </span>
    );
  }
  const isLow = inventory.low_stock_threshold !== null && inventory.stock_quantity <= inventory.low_stock_threshold;
  return (
    <span
      className={
        isLow
          ? "inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-1 font-label text-label-sm text-amber-400"
          : "font-body text-body-sm text-on-surface"
      }
    >
      {isLow ? <span className="material-symbols-outlined text-[14px]">warning</span> : null}
      {inventory.stock_quantity}
    </span>
  );
}

function ProductThumbnail({ mainImage, name, size }: { mainImage: string | null; name: string; size: number }) {
  if (!mainImage) {
    return <span className="material-symbols-outlined text-outline">image</span>;
  }
  return (
    <Image
      alt={name}
      className="h-full w-full object-cover"
      height={size}
      src={getProductImagePublicUrl(mainImage)}
      width={size}
    />
  );
}

export default async function ProdutosPage() {
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const [{ data: canView }, { data: canCreate }, commercialContext] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.view" }),
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.create" }),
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

  const { data } = await supabase
    .from("products")
    .select(
      "id, name, sku, price, promotional_price, status, main_image, category:categories(name), product_inventory(stock_quantity, low_stock_threshold)",
    )
    .eq("tenant_id", tenant.id)
    .order("created_at", { ascending: false });

  const products = (data ?? []) as unknown as ProductQueryRow[];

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

      <PlanLimitIndicator count={products.length} limit={commercialContext.limits.productsLimit} resourceLabel="produtos" />

      {products.length === 0 ? (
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
        <>
          {/* Desktop: tabela */}
          <div className="hidden overflow-hidden rounded-xl border border-surface-container-highest bg-surface-container-lowest md:block">
            <table className="w-full min-w-[720px] border-collapse text-left">
              <thead>
                <tr className="border-b border-surface-container-highest bg-surface-container-low/50">
                  <th className="p-4 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Imagem</th>
                  <th className="p-4 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Produto</th>
                  <th className="p-4 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Categoria</th>
                  <th className="p-4 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Preço</th>
                  <th className="p-4 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Estoque</th>
                  <th className="p-4 font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Status</th>
                  <th className="p-4 text-right font-label text-label-sm uppercase tracking-wider text-on-surface-variant">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-container-highest">
                {products.map((product) => (
                  <tr className="transition-colors hover:bg-surface-container/50" key={product.id}>
                    <td className="p-4">
                      <div className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-lg border border-surface-container-highest bg-surface-container-highest">
                        <ProductThumbnail mainImage={product.main_image} name={product.name} size={48} />
                      </div>
                    </td>
                    <td className="p-4">
                      <div className="font-label text-label-md text-on-surface">{product.name}</div>
                      {product.sku ? (
                        <div className="font-body text-body-sm text-on-surface-variant">SKU: {product.sku}</div>
                      ) : null}
                    </td>
                    <td className="p-4 font-body text-body-sm text-on-surface-variant">
                      {categoryName(product.category)}
                    </td>
                    <td className="p-4 font-label text-label-md text-on-surface">
                      {product.promotional_price !== null ? (
                        <div className="flex flex-col">
                          <span className="text-on-surface-variant line-through">{formatPrice(product.price)}</span>
                          <span>{formatPrice(product.promotional_price)}</span>
                        </div>
                      ) : (
                        formatPrice(product.price)
                      )}
                    </td>
                    <td className="p-4">
                      <StockBadge inventory={inventoryOf(product.product_inventory)} />
                    </td>
                    <td className="p-4">
                      <span
                        className={
                          product.status === "active"
                            ? "inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-1 font-label text-label-sm uppercase text-emerald-400"
                            : "inline-flex items-center rounded-full bg-surface-container-highest px-2 py-1 font-label text-label-sm uppercase text-on-surface-variant"
                        }
                      >
                        {product.status === "active" ? "Ativo" : "Inativo"}
                      </span>
                    </td>
                    <td className="p-4">
                      {canCreate ? (
                        <ProductActions productId={product.id} productName={product.name} status={product.status} />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile: cards */}
          <div className="flex flex-col gap-3 md:hidden">
            {products.map((product) => (
              <div
                className="flex items-center gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-3"
                key={product.id}
              >
                <div className="flex h-16 w-16 flex-shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-container-highest">
                  <ProductThumbnail mainImage={product.main_image} name={product.name} size={64} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="truncate font-label text-label-md text-on-surface">{product.name}</h3>
                  </div>
                  <div className="mt-0.5 font-body text-body-sm text-on-surface-variant">
                    {product.promotional_price !== null ? formatPrice(product.promotional_price) : formatPrice(product.price)}
                  </div>
                  <div className="mt-1">
                    <StockBadge inventory={inventoryOf(product.product_inventory)} />
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span
                      className={
                        product.status === "active"
                          ? "rounded bg-emerald-500/10 px-2 py-0.5 font-label text-label-sm uppercase text-emerald-400"
                          : "rounded bg-surface-container-highest px-2 py-0.5 font-label text-label-sm uppercase text-on-surface-variant"
                      }
                    >
                      {product.status === "active" ? "Ativo" : "Inativo"}
                    </span>
                    {canCreate ? (
                      <ProductActions productId={product.id} productName={product.name} status={product.status} />
                    ) : null}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
