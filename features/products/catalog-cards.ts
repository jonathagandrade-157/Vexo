import "server-only";

import { isActiveWithoutStock } from "./out-of-stock";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { ConnectionStatus, SalesChannel } from "@/lib/sales-channels/types";

import { fetchActiveReservations, type ReservationsClient } from "./catalog-reservations";
import { channelStatusFor, primaryActionFor, type ChannelCardStatus, type ChannelConnectionInfo, type ChannelLinkRow, type PrimaryAction } from "./catalog-cards-logic";
import { variantGap, type VariantGap } from "./variant-coverage";

const RECONCILIATION_LIMIT = 200;

export interface CatalogCard {
  id: string;
  name: string;
  /** SKU do produto ou, se ele só tiver SKU nas variações, quantas são. */
  skuLabel: string | null;
  price: number;
  promotionalPrice: number | null;
  status: "active" | "inactive";
  mainImage: string | null;
  categoryName: string;
  /** `null` = estoque não controlado (sem linha de estoque). */
  available: number | null;
  /** `null` = sem acesso ao estoque (inventory.view) ou estoque não controlado. */
  reserved: number | null;
  lowStock: boolean;
  /** Ativo, com estoque controlado e zerado (`isActiveWithoutStock`). */
  outOfStock: boolean;
  /** Para "Histórico do estoque": a primeira linha de estoque do produto. */
  inventoryHref: string | null;
  channels: ChannelCardStatus[];
  primary: PrimaryAction;
  /** JON-222 rev4: tem opções e nenhuma variante ativa (na loja aparece como Esgotado). */
  variantGap: VariantGap | null;
  variantCount: number;
}

interface ProductRow {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  promotional_price: number | null;
  status: "active" | "inactive";
  main_image: string | null;
  category: { name: string } | { name: string }[] | null;
  product_inventory: Array<{ id: string; variant_id: string | null; stock_quantity: number; low_stock_threshold: number | null }> | null;
  product_variants: Array<{ sku: string | null; is_active: boolean }> | null;
  product_options: Array<{ id: string }> | null;
}

async function loadChannels(tenantId: string): Promise<ChannelConnectionInfo[]> {
  const supabase = await createSupabaseServerClient();
  const { data: connections } = await supabase
    .from("sales_channel_connections")
    .select("id, channel, status, stock_publish_enabled")
    .eq("tenant_id", tenantId)
    .neq("status", "disconnected");
  return Promise.all(
    ((connections ?? []) as Array<{ id: string; channel: SalesChannel; status: ConnectionStatus; stock_publish_enabled: boolean | null }>).map(async (c) => {
      const { data, error } = await supabase.rpc("sales_channel_stock_reconciliation", {
        p_tenant_id: tenantId,
        p_connection_id: c.id,
        p_only_divergent: false,
      });
      const raw = (data ?? []) as Array<Record<string, unknown>>;
      const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
      const rows: ChannelLinkRow[] | null = error
        ? null
        : raw.map((r) => ({
            productId: String(r.product_id),
            publishStatus: (r.publish_status as string | null) ?? null,
            lastErrorCode: (r.last_error_code as string | null) ?? null,
            vexoQuantity: num(r.vexo_quantity),
            channelQuantity: num(r.channel_quantity),
            confirmedQuantity: num(r.confirmed_quantity),
            divergent: Boolean(r.divergent),
          }));
      return { id: c.id, channel: c.channel, status: c.status, publishEnabled: Boolean(c.stock_publish_enabled), rows, truncated: raw.length >= RECONCILIATION_LIMIT };
    }),
  );
}

/**
 * Quantos produtos ativos estão sem estoque, pela mesma regra da lista
 * filtrada. `null` = a leitura falhou.
 */
export async function countActiveWithoutStock(tenantId: string): Promise<number | null> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.from("products").select("status, product_inventory(stock_quantity)").eq("tenant_id", tenantId).eq("status", "active");
  if (error) {
    console.error("[countActiveWithoutStock] failed", { tenantId, code: error.code });
    return null;
  }
  return ((data ?? []) as Array<{ status: string; product_inventory: Array<{ stock_quantity: number }> | null }>).filter((p) =>
    isActiveWithoutStock({ status: p.status, inventory: p.product_inventory ?? [] }),
  ).length;
}

/** Cards do catálogo do lojista: produto, estoque (disponível e reservado) e o estado de cada canal conectado. */
export async function listCatalogCards(tenantId: string): Promise<CatalogCard[]> {
  const supabase = await createSupabaseServerClient();
  const [{ data }, channels] = await Promise.all([
    supabase
      .from("products")
      .select(
        "id, name, sku, price, promotional_price, status, main_image, category:categories(name), product_inventory(id, variant_id, stock_quantity, low_stock_threshold), product_variants(sku, is_active), product_options(id)",
      )
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false }),
    loadChannels(tenantId),
  ]);
  const products = (data ?? []) as unknown as ProductRow[];

  // Reservas ativas por linha de estoque. Sem inventory.view a RLS devolve erro ou nada: reservado fica "—".
  const inventoryIds = products.flatMap((p) => (p.product_inventory ?? []).map((i) => i.id));
  let reservedByInventory = new Map<string, number>();
  let reservationsVisible = false;
  if (inventoryIds.length > 0) {
    const { data: canSee } = await supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: "inventory.view" });
    if (canSee) {
      // Em lotes e paginado: catálogo grande não estoura a URL nem perde linhas no limite de 1000.
      const totals = await fetchActiveReservations(supabase as unknown as ReservationsClient, tenantId, inventoryIds);
      if (totals) {
        reservationsVisible = true;
        reservedByInventory = totals;
      }
    }
  }

  return products.map((p) => {
    const inventory = p.product_inventory ?? [];
    const tracked = inventory.length > 0;
    const available = tracked ? inventory.reduce((sum, i) => sum + i.stock_quantity, 0) : null;
    const reserved = tracked && reservationsVisible ? inventory.reduce((sum, i) => sum + (reservedByInventory.get(i.id) ?? 0), 0) : null;
    const variantSkus = (p.product_variants ?? []).filter((v) => v.sku).length;
    const category = Array.isArray(p.category) ? p.category[0] : p.category;
    const first = inventory[0];
    const statuses = channels.map((c) => channelStatusFor(p.id, c));
    return {
      id: p.id,
      name: p.name,
      skuLabel: p.sku ? `SKU ${p.sku}` : variantSkus > 0 ? `${variantSkus} ${variantSkus === 1 ? "variação" : "variações"} com SKU` : null,
      price: p.price,
      promotionalPrice: p.promotional_price,
      status: p.status,
      mainImage: p.main_image,
      categoryName: category?.name ?? "Sem categoria",
      available,
      reserved,
      lowStock: inventory.some((i) => i.low_stock_threshold !== null && i.stock_quantity <= i.low_stock_threshold),
      outOfStock: isActiveWithoutStock({ status: p.status, inventory }),
      inventoryHref: first ? `/painel/estoque/item?produto=${p.id}${first.variant_id ? `&variacao=${first.variant_id}` : ""}` : null,
      channels: statuses,
      primary: primaryActionFor(statuses),
      variantGap: variantGap(
        (p.product_options ?? []).length,
        (p.product_variants ?? []).map((v) => ({ isActive: v.is_active })),
      ),
      variantCount: (p.product_variants ?? []).length,
    };
  });
}
