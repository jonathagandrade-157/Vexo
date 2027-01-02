import "server-only";

import { createCartCredentials, serializeCartCredentials, type NewCartCredentials } from "@/features/cart/cart-session";
import { createSupabasePublicClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { liveKey, planResume, type LiveProductState, type ResumePlan, type SnapshotItem } from "./core";

type StockRow = { stock_quantity: number; variant_id?: string | null };
const one = <T,>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));

/**
 * Estado de HOJE de cada item guardado, pela mesma leitura pública da vitrine (a RLS já esconde o que não está à venda).
 * Sem linha de estoque = estoque não controlado = sempre disponível (regra de D19.1.1).
 */
export async function loadLiveStates(tenantId: string, items: readonly SnapshotItem[]): Promise<Map<string, LiveProductState>> {
  const supabase = createSupabasePublicClient();
  const productIds = [...new Set(items.map((i) => i.productId))];
  const variantIds = [...new Set(items.flatMap((i) => (i.variantId ? [i.variantId] : [])))];
  const states = new Map<string, LiveProductState>();
  if (productIds.length === 0) return states;

  const { data: products } = await supabase
    .from("products")
    .select("id, product_inventory(stock_quantity, variant_id)")
    .eq("tenant_id", tenantId)
    .in("id", productIds);
  const productMap = new Map((products ?? []).map((p) => [p.id as string, (Array.isArray(p.product_inventory) ? p.product_inventory : p.product_inventory ? [p.product_inventory] : []) as StockRow[]]));

  const variantMap = new Map<string, StockRow | null>();
  if (variantIds.length > 0) {
    const { data: variants } = await supabase
      .from("product_variants")
      .select("id, product_id, product_inventory(stock_quantity)")
      .eq("tenant_id", tenantId)
      .eq("is_active", true)
      .in("id", variantIds);
    for (const v of variants ?? []) variantMap.set(v.id as string, one(v.product_inventory as StockRow | StockRow[] | null));
  }

  for (const item of items) {
    const inventory = productMap.get(item.productId);
    if (!inventory) continue; // produto fora da venda (ou de outra loja): fica sem estado = indisponível
    if (item.variantId) {
      if (!variantMap.has(item.variantId)) continue;
      states.set(liveKey(item.productId, item.variantId), { active: true, stock: variantMap.get(item.variantId)?.stock_quantity ?? null });
    } else {
      const row = inventory.find((r) => !r.variant_id);
      states.set(liveKey(item.productId, null), { active: true, stock: row ? row.stock_quantity : null });
    }
  }
  return states;
}

export interface RebuiltCart {
  plan: ResumePlan;
  credentials: NewCartCredentials | null;
  cookieValue: string | null;
}

/**
 * Refaz o carrinho: um carrinho NOVO, com dono novo (cookie de quem abriu o link), só com o que ainda está à venda e na
 * quantidade que o estoque de hoje permite. Não existe preço no carrinho, então o valor mostrado é sempre o de hoje.
 */
export async function rebuildCart(tenantId: string, items: readonly SnapshotItem[]): Promise<RebuiltCart> {
  const plan = planResume(items, await loadLiveStates(tenantId, items));
  if (plan.keep.length === 0) return { plan, credentials: null, cookieValue: null };

  const admin = createSupabaseServiceRoleClient();
  const credentials = createCartCredentials();
  const { error } = await admin.from("carts").insert({ id: credentials.cartId, tenant_id: tenantId, owner_token_hash: credentials.tokenHash });
  if (error) throw new Error("Não foi possível refazer o carrinho.");
  for (const line of plan.keep) {
    const { error: addError } = await admin.rpc("add_to_cart", {
      p_tenant_id: tenantId,
      p_cart_id: credentials.cartId,
      p_product_id: line.productId,
      p_quantity: line.quantity,
      p_variant_id: line.variantId,
    });
    if (addError) plan.dropped.push({ name: line.name, reason: "unavailable" });
  }
  return { plan, credentials, cookieValue: serializeCartCredentials(credentials) };
}
