import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { ExistingProduct, ImportMode, ValidationContext } from "./validate";

const PAGE = 1000;

/** PostgREST devolve PGRST205/PGRST202 e o Postgres 42P01/42883 quando a tabela/função do rascunho ainda não foi para o banco. */
export function isWindowPending(error: { code?: string } | null | undefined): boolean {
  return Boolean(error && ["42P01", "42883", "PGRST205", "PGRST202"].includes(error.code ?? ""));
}

export async function loadImportContext(
  supabase: SupabaseClient,
  tenantId: string,
  mode: ImportMode,
  rowsLimit: number,
): Promise<{ ctx: ValidationContext; productCount: number }> {
  const existing: ExistingProduct[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("products")
      .select("id, name, slug, sku, barcode, product_inventory(stock_quantity, low_stock_threshold, variant_id), product_variants(id)")
      .eq("tenant_id", tenantId)
      .order("id")
      .range(from, from + PAGE - 1);
    if (error) throw new Error("products-read-failed");
    for (const row of data ?? []) {
      const inventory = ((row.product_inventory as { stock_quantity: number; low_stock_threshold: number | null; variant_id: string | null }[]) ?? []).find((i) => i.variant_id === null);
      existing.push({
        id: row.id as string,
        name: row.name as string,
        slug: row.slug as string,
        sku: (row.sku as string | null) ?? null,
        barcode: (row.barcode as string | null) ?? null,
        stockQuantity: inventory?.stock_quantity ?? null,
        lowStockThreshold: inventory?.low_stock_threshold ?? null,
        hasVariants: ((row.product_variants as unknown[]) ?? []).length > 0,
      });
    }
    if ((data ?? []).length < PAGE) break;
  }

  const [{ data: categories }, { data: limit }] = await Promise.all([
    supabase.from("categories").select("id, name").eq("tenant_id", tenantId).eq("status", "active"),
    supabase.rpc("tenant_plan_limit", { p_tenant_id: tenantId, p_limit_key: "products_limit" }),
  ]);
  const productsLimit = (limit as number | null) ?? null;
  // -1 = ilimitado; null = plano sem limite configurado: fecha em negado, como o trigger do banco.
  const productSlotsLeft = productsLimit === -1 ? null : productsLimit === null ? 0 : Math.max(0, productsLimit - existing.length);

  return {
    ctx: { mode, existing, categories: categories ?? [], productSlotsLeft, maxRows: rowsLimit },
    productCount: existing.length,
  };
}

/** Teto de linhas por importação do plano: `import_rows_limit` (-1 = ilimitado até o teto duro do arquivo). */
export async function loadRowsLimit(supabase: SupabaseClient, tenantId: string, hardMax: number): Promise<number> {
  const { data } = await supabase.rpc("tenant_plan_limit", { p_tenant_id: tenantId, p_limit_key: "import_rows_limit" });
  const value = (data as number | null) ?? null;
  if (value === -1) return hardMax;
  if (value === null) return 0;
  return Math.min(value, hardMax);
}
