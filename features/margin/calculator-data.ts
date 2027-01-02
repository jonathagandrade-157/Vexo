import "server-only";

import { getTenantCommercialContext, hasFeature } from "@/features/commercial/tenant-plan";
import { listFeeRules } from "@/features/margin/margin-data";
import { MARGIN_CHANNELS, type MarginChannel } from "@/features/margin/margin-schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Chave do plano (rascunho `supabase/migrations/20270102132000_price_calculator.sql`). Sem ela a tela avisa "fora do plano" (fail-closed). */
export const PRICE_CALCULATOR_FEATURE = "price_calculator";

export interface CalculatorChannelRule {
  channel: MarginChannel;
  commissionBps: number;
  fixedFeeCents: number;
  shippingCostCents: number;
  validFrom: string;
}

export interface CalculatorProduct {
  productId: string;
  variantId: string | null;
  label: string;
  sku: string | null;
  /** Preço de venda atual (promoção, se houver), em centavos. */
  priceCents: number | null;
  /** Custo médio do estoque; nulo quando o produto ainda não tem compra ou custo registrado. */
  averageCostCents: number | null;
}

/** O plano da loja inclui a calculadora? Só com a chave explícita no plano (nunca assume). */
export async function isPriceCalculatorEnabled(tenantId: string): Promise<boolean> {
  const context = await getTenantCommercialContext(tenantId);
  return hasFeature(context, PRICE_CALCULATOR_FEATURE);
}

/** Quem vê os atalhos "Simular preço": tem `margin.view` E a loja tem o recurso no plano (o mesmo critério da própria tela). */
export async function canUsePriceCalculator(tenantId: string): Promise<boolean> {
  const supabase = await createSupabaseServerClient();
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: "margin.view" });
  return allowed === true && (await isPriceCalculatorEnabled(tenantId));
}

/** Regras vigentes hoje por canal, as mesmas que o relatório de Margem usa. Canal sem regra simplesmente não aparece. */
export async function loadCalculatorRules(tenantId: string): Promise<CalculatorChannelRule[]> {
  const { current } = await listFeeRules(tenantId);
  return MARGIN_CHANNELS.flatMap((channel) => {
    const rule = current[channel];
    return rule ? [{ channel, commissionBps: rule.commissionBps, fixedFeeCents: rule.fixedFeeCents, shippingCostCents: rule.shippingCostCents, validFrom: rule.validFrom }] : [];
  });
}

type ProductRow = {
  id: string;
  name: string;
  sku: string | null;
  price: number | string | null;
  promotional_price: number | string | null;
  product_variants: { id: string; sku: string | null; price: number | string | null; promotional_price: number | string | null; option_value_ids: string[] | null; is_active: boolean }[] | null;
  product_inventory: { variant_id: string | null; average_cost_cents: number | string | null }[] | null;
};

const SELECT = "id, name, sku, price, promotional_price, product_variants(id, sku, price, promotional_price, option_value_ids, is_active), product_inventory(variant_id, average_cost_cents)";

function toCents(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
}

function salePrice(row: { price: number | string | null; promotional_price: number | string | null }): number | null {
  const regular = toCents(row.price);
  const promo = toCents(row.promotional_price);
  return promo !== null && regular !== null && promo > 0 && promo < regular ? promo : regular;
}

async function optionLabels(tenantId: string, rows: ProductRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((row) => (row.product_variants ?? []).flatMap((variant) => variant.option_value_ids ?? [])))];
  if (ids.length === 0) return new Map();
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("product_option_values").select("id, value").eq("tenant_id", tenantId).in("id", ids);
  return new Map((data ?? []).map((row) => [row.id as string, row.value as string]));
}

/** Um item por produto simples ou por variante ativa. O custo vem do estoque (RLS: `products.view` da própria loja). */
function toItems(rows: ProductRow[], labels: Map<string, string>): CalculatorProduct[] {
  return rows.flatMap((row): CalculatorProduct[] => {
    const inventory = row.product_inventory ?? [];
    const costOf = (variantId: string | null) => {
      const found = inventory.find((entry) => entry.variant_id === variantId);
      const cents = found?.average_cost_cents;
      return cents === null || cents === undefined ? null : Number(cents);
    };
    const variants = (row.product_variants ?? []).filter((variant) => variant.is_active);
    if (variants.length === 0) {
      return [{ productId: row.id, variantId: null, label: row.name, sku: row.sku, priceCents: salePrice(row), averageCostCents: costOf(null) }];
    }
    return variants.map((variant) => {
      const suffix = (variant.option_value_ids ?? []).map((id) => labels.get(id)).filter(Boolean).join(" / ");
      return {
        productId: row.id,
        variantId: variant.id,
        label: suffix ? `${row.name} · ${suffix}` : row.name,
        sku: variant.sku ?? row.sku,
        priceCents: salePrice(variant) ?? salePrice(row),
        averageCostCents: costOf(variant.id),
      };
    });
  });
}

/** Busca para o seletor de produto (nome ou SKU). Só a loja da sessão; até 20 produtos. */
export async function searchCalculatorProducts(tenantId: string, query: string): Promise<CalculatorProduct[]> {
  const supabase = await createSupabaseServerClient();
  const text = query.trim().slice(0, 80).replace(/[%,()]/g, " ");
  let request = supabase.from("products").select(SELECT).eq("tenant_id", tenantId).order("name").limit(20);
  if (text) request = request.or(`name.ilike.%${text}%,sku.ilike.%${text}%`);
  const { data } = await request;
  const rows = (data ?? []) as unknown as ProductRow[];
  return toItems(rows, await optionLabels(tenantId, rows)).slice(0, 40);
}

/** Produto (e variante, se houver) escolhido por link, como em "Simular preço" no cadastro. Outra loja ou id inválido → null. */
export async function loadCalculatorProduct(tenantId: string, productId: string, variantId: string | null): Promise<CalculatorProduct | null> {
  if (!/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("products").select(SELECT).eq("tenant_id", tenantId).eq("id", productId).maybeSingle();
  if (!data) return null;
  const rows = [data as unknown as ProductRow];
  const items = toItems(rows, await optionLabels(tenantId, rows));
  if (variantId) return items.find((item) => item.variantId === variantId) ?? null;
  return items[0] ?? null;
}
