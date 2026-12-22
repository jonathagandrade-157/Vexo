import "server-only";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { SalesChannel } from "@/lib/sales-channels/types";

export const LISTING_FILTERS = ["all", "unlinked", "linked"] as const;
export type ListingFilter = (typeof LISTING_FILTERS)[number];
export const LISTING_PAGE_SIZE = 50;

export interface ChannelListingView {
  id: string;
  externalItemId: string;
  externalVariationId: string;
  title: string;
  itemSku: string | null;
  variationSku: string | null;
  variationLabel: string | null;
  itemStatus: string | null;
  variationStatus: string | null;
  channelStock: number | null;
  link: { productName: string | null; variantLabel: string | null; byName: string | null; at: string | null } | null;
}

/** Catálogo lido do canal com o vínculo atual; a função do banco confere `sales_channels.view`. */
export async function listChannelListings(params: {
  tenantId: string;
  channel: SalesChannel;
  filter: ListingFilter;
  query: string;
  page: number;
}): Promise<{ listings: ChannelListingView[]; total: number }> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("sales_channel_list_listings", {
    p_tenant_id: params.tenantId,
    p_channel: params.channel,
    p_filter: params.filter,
    p_query: params.query,
    p_limit: LISTING_PAGE_SIZE,
    p_offset: (Math.max(params.page, 1) - 1) * LISTING_PAGE_SIZE,
  });
  if (error) throw new Error("Não foi possível carregar os anúncios do canal.");
  type Row = {
    listing_id: string;
    external_item_id: string;
    external_variation_id: string;
    title: string;
    item_sku: string | null;
    variation_sku: string | null;
    variation_label: string | null;
    item_status: string | null;
    variation_status: string | null;
    channel_stock: number | null;
    link_id: string | null;
    product_name: string | null;
    variant_label: string | null;
    linked_by_name: string | null;
    linked_at: string | null;
    total_count: number | string;
  };
  const rows = (data ?? []) as Row[];
  return {
    total: rows.length > 0 ? Number(rows[0]!.total_count) : 0,
    listings: rows.map((r) => ({
      id: r.listing_id,
      externalItemId: r.external_item_id,
      externalVariationId: r.external_variation_id,
      title: r.title,
      itemSku: r.item_sku,
      variationSku: r.variation_sku,
      variationLabel: r.variation_label,
      itemStatus: r.item_status,
      variationStatus: r.variation_status,
      channelStock: r.channel_stock,
      link: r.link_id ? { productName: r.product_name, variantLabel: r.variant_label, byName: r.linked_by_name, at: r.linked_at } : null,
    })),
  };
}

export interface ListingImportView {
  id: string;
  externalItemId: string;
  title: string | null;
  status: "imported" | "linked" | "review";
  reason: string | null;
  source: "manual" | "auto";
  followChannelStatus: boolean;
  pausedByChannel: boolean;
  productName: string | null;
  productSlug: string | null;
  productStatus: string | null;
  byName: string | null;
  updatedAt: string;
}

/** Anúncios publicados na loja, vinculados ou em revisão (JON-177). */
export async function listListingImports(tenantId: string, connectionId: string): Promise<ListingImportView[]> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("sales_channel_list_listing_imports", { p_tenant_id: tenantId, p_connection_id: connectionId });
  if (error) return [];
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    id: String(r.id),
    externalItemId: String(r.external_item_id),
    title: (r.title as string | null) ?? null,
    status: r.status as ListingImportView["status"],
    reason: (r.reason as string | null) ?? null,
    source: r.source as ListingImportView["source"],
    followChannelStatus: Boolean(r.follow_channel_status),
    pausedByChannel: Boolean(r.paused_by_channel),
    productName: (r.product_name as string | null) ?? null,
    productSlug: (r.product_slug as string | null) ?? null,
    productStatus: (r.product_status as string | null) ?? null,
    byName: (r.created_by_name as string | null) ?? null,
    updatedAt: String(r.updated_at),
  }));
}

export async function getPublishNewListings(connectionId: string): Promise<boolean> {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.from("sales_channel_connections").select("publish_new_listings").eq("id", connectionId).maybeSingle();
  return Boolean((data as { publish_new_listings?: boolean } | null)?.publish_new_listings);
}
