import { canUsePriceCalculator } from "@/features/margin/calculator-data";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { ProductElsewhereCard } from "@/components/painel/product-elsewhere";
import { ProductForm } from "@/components/painel/product-form";
import { getProductElsewhere } from "@/features/products/product-elsewhere";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { getProductOptionsWithValues, getProductVariants } from "@/features/products/variants-data";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Editar produto" };

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ copia?: string }>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function EditarProdutoPage({ params, searchParams }: PageProps) {
  const { id } = await params;
  const { copia } = await searchParams;
  const supabase = await createSupabaseServerClient();

  const membership = await getCurrentMembership();
  if (!membership) redirect("/sem-loja");
  const { tenant } = membership;

  const { data: canUpdate } = await supabase.rpc("has_permission", {
    p_tenant_id: tenant.id,
    p_permission_key: "products.update",
  });
  if (!canUpdate) redirect("/painel/produtos");

  // Escopado por tenant_id explicitamente, além da RLS (defesa em
  // profundidade — mesmo padrão de toda Action desta etapa): um id de
  // produto de outro tenant nunca retorna aqui, mesmo que alguém
  // manipule a URL diretamente.
  const [{ data: product }, { data: categories }, { data: galleryRows }, { data: inventory }, initialOptions, initialVariants] =
    await Promise.all([
      supabase
        .from("products")
        .select("id, name, status, description, price, promotional_price, sku, barcode, category_id, main_image, weight, height, width, length")
        .eq("id", id)
        .eq("tenant_id", tenant.id)
        .maybeSingle(),
      supabase
        .from("categories")
        .select("id, name")
        .eq("tenant_id", tenant.id)
        .eq("status", "active")
        .order("name", { ascending: true }),
      // D13.1 — galeria, já ordenada (primeira = principal, mesmo critério do trigger sync_product_main_image).
      supabase
        .from("product_images")
        .select("id, storage_path, sort_order")
        .eq("tenant_id", tenant.id)
        .eq("product_id", id)
        .order("sort_order", { ascending: true })
        .order("created_at", { ascending: true }),
      // D19.1.2 — ausência de linha = "estoque não controlado" (D19.1.1 §8), nunca 0/ilimitado inferido pelo formulário.
      supabase
        .from("product_inventory")
        .select("stock_quantity, low_stock_threshold")
        .eq("tenant_id", tenant.id)
        .eq("product_id", id)
        .is("variant_id", null)
        .maybeSingle(),
      // D20.6 Fase 3.3 — opções+valores e variantes já geradas (Fases 3.1/3.2), mesmas funções de leitura já testadas, nenhuma query nova.
      getProductOptionsWithValues(supabase, tenant.id, id),
      getProductVariants(supabase, tenant.id, id),
    ]);

  if (!product) notFound();

  // JON-272 parte B — chegou aqui por "Duplicar produto": explica o que a cópia trouxe e o que ficou de fora.
  const can = async (key: string) => {
    const { data } = await supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: key });
    return data === true;
  };
  const [{ data: canCreate }, copySource, canInventory, canMargin, canChannels, canOrders, canPurchases, canCalculator] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenant.id, p_permission_key: "products.create" }),
    copia && product.status === "inactive" && UUID.test(copia) && copia !== id ? loadCopySource(supabase, tenant.id, copia) : Promise.resolve(null),
    can("inventory.view"),
    can("margin.view"),
    can("sales_channels.view"),
    can("orders.view"),
    can("purchases.manage"),
    canUsePriceCalculator(tenant.id),
  ]);
  // JON-266 F — resumo do produto nas outras telas (só conta e aponta; cada linha segue a permissão do destino).
  const elsewhere = await getProductElsewhere(tenant.id, id, { channels: canChannels, orders: canOrders });

  const galleryImages = ((galleryRows ?? []) as { id: string; storage_path: string; sort_order: number }[]).map((row) => ({
    id: row.id,
    path: row.storage_path,
    sortOrder: row.sort_order,
  }));

  return (
    <>
      {copySource ? (
        <p
          className="mb-6 rounded-lg border border-line bg-raised px-4 py-3 font-body text-body-sm text-on-surface"
          data-testid="product-copy-notice"
          role="status"
        >
          Cópia criada a partir de “{copySource.name}”. Ela está <strong>inativa</strong>: só aparece na vitrine quando você ativar em Produtos. O estoque
          começa em 0; SKU e código de barras ficam em branco.
          {copySource.hadPhotos ? " As fotos não são copiadas: adicione as deste produto." : ""}
        </p>
      ) : null}
      <ProductForm
        calculatorHref={canCalculator ? `/painel/financeiro/calculadora?produto=${id}` : undefined}
        canDuplicate={Boolean(canCreate)}
        categories={categories ?? []}
        galleryImages={galleryImages}
        initialOptions={initialOptions}
        initialVariants={initialVariants}
        inventory={inventory ?? null}
        product={product}
      />
      <div className="mx-auto mt-8 max-w-[1024px]">
        <ProductElsewhereCard
          can={{ inventory: canInventory, margin: canMargin, purchases: canPurchases, calculator: canCalculator }}
          data={elsewhere}
          productId={id}
          stock={inventory ? { quantity: inventory.stock_quantity, threshold: inventory.low_stock_threshold } : null}
        />
      </div>
    </>
  );
}

async function loadCopySource(supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>, tenantId: string, sourceId: string) {
  const [{ data: source }, { count }] = await Promise.all([
    supabase.from("products").select("name").eq("id", sourceId).eq("tenant_id", tenantId).maybeSingle(),
    supabase.from("product_images").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("product_id", sourceId),
  ]);
  return source ? { name: source.name as string, hadPhotos: (count ?? 0) > 0 } : null;
}
