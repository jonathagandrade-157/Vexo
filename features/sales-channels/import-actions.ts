"use server";

import { revalidatePath } from "next/cache";

import { checkBillingWriteAccess } from "@/features/billing/access-guard";
import { resolveActiveTenantForUser } from "@/features/onboarding/resolve-tenant";
import { ConnectionUnavailableError } from "@/lib/sales-channels/tokens";
import { ChannelApiError } from "@/lib/sales-channels/types";
import type { ListingDraft } from "@/lib/sales-channels/listing-draft";
import { fetchListingDraft, importListingImages, isImportableChannel } from "@/lib/sales-channels/listing-import";
import { getConnectionById } from "@/lib/sales-channels/repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import {
  describeImportReason,
  importFollowSchema,
  listingImportSchema,
  publishNewListingsSchema,
  type ListingImportActionResult,
  type ListingImportPreview,
  type ListingImportResult,
} from "./import-schema";

/**
 * Publicar anúncios dos canais na loja (JON-177). O rascunho é sempre lido
 * de novo na API do canal pelo servidor; o cliente só informa conexão e
 * anúncio. As funções do banco conferem permissão, loja e duplicidade.
 */

type Supabase = Awaited<ReturnType<typeof createSupabaseServerClient>>;

interface Ctx {
  supabase: Supabase;
  tenantId: string;
  tenantSlug: string;
}

async function resolveContext(requireBillingWrite: boolean): Promise<Ctx | { error: string }> {
  const supabase = await createSupabaseServerClient();
  const membership = await resolveActiveTenantForUser(supabase);
  if (!membership || membership.tenant.onboarding_completed_at === null) return { error: "Nenhuma loja configurada para esta conta." };
  const tenantId = membership.tenant.id;
  const [{ data: canManage }, { data: canCreate }] = await Promise.all([
    supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: "sales_channels.manage" }),
    supabase.rpc("has_permission", { p_tenant_id: tenantId, p_permission_key: "products.create" }),
  ]);
  if (!canManage || !canCreate) return { error: "Você não tem permissão para publicar anúncios na loja." };
  if (requireBillingWrite) {
    const billing = await checkBillingWriteAccess(supabase, tenantId);
    if (!billing.allowed) return { error: billing.message! };
  }
  return { supabase, tenantId, tenantSlug: membership.tenant.slug };
}

async function loadDraft(ctx: Ctx, connectionId: string, itemId: string): Promise<{ draft: ListingDraft } | { error: string }> {
  const connection = await getConnectionById(connectionId);
  if (!connection || connection.tenant_id !== ctx.tenantId) return { error: "Canal não encontrado nesta loja." };
  if (!isImportableChannel(connection.channel)) return { error: "Este canal ainda não publica anúncios na loja." };
  if (connection.status !== "connected") return { error: "Reconecte o canal para ler o anúncio." };
  try {
    const draft = await fetchListingDraft(connection, itemId);
    if (!draft) return { error: "O anúncio não foi encontrado no canal. Ele pode ter sido excluído." };
    return { draft };
  } catch (err) {
    if (err instanceof ConnectionUnavailableError) return { error: "Reconecte o canal para ler o anúncio." };
    if (err instanceof ChannelApiError && err.retryable) return { error: "O canal não respondeu agora. Tente de novo em instantes." };
    return { error: "Não foi possível ler o anúncio no canal." };
  }
}

function describeDbError(error: { code?: string; message?: string }): string {
  if (error.code === "42501") return "Você não tem permissão para publicar anúncios na loja.";
  if (error.code === "P0002") return "O anúncio não está no catálogo lido. Use “Ler anúncios” e tente de novo.";
  if (error.code === "VX011") return "O limite de produtos do seu plano foi atingido.";
  if (error.message?.includes("connection_not_active")) return "Reconecte o canal para continuar.";
  return "Não foi possível concluir. Tente novamente.";
}

type PlanRow = {
  action: ListingImportPreview["action"];
  reason?: string | null;
  product_name?: string | null;
  product_slug?: string | null;
  product_id?: string | null;
  variations: { external_variation_id: string; label: string | null; sku: string | null; price: number | null; channel_stock: number | null }[];
};

export async function previewListingImportAction(input: { connectionId: string; itemId: string }): Promise<ListingImportActionResult<ListingImportPreview>> {
  const parsed = listingImportSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext(false);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const loaded = await loadDraft(ctx, parsed.data.connectionId, parsed.data.itemId);
  if ("error" in loaded) return { ok: false, error: loaded.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_preview_listing_import", {
    p_tenant_id: ctx.tenantId,
    p_connection_id: parsed.data.connectionId,
    p_item: parsed.data.itemId,
    p_draft: loaded.draft,
  });
  if (error) return { ok: false, error: describeDbError(error) };
  const plan = data as PlanRow;
  return {
    ok: true,
    data: {
      action: plan.action,
      reason: plan.reason ?? null,
      productName: plan.product_name ?? null,
      productSlug: plan.product_slug ?? null,
      title: loaded.draft.title,
      description: loaded.draft.description,
      images: loaded.draft.images,
      variations: plan.variations.map((v) => ({
        externalVariationId: v.external_variation_id,
        label: v.label,
        sku: v.sku,
        price: v.price === null || v.price === undefined ? null : Number(v.price),
        channelStock: v.channel_stock === null || v.channel_stock === undefined ? null : Number(v.channel_stock),
      })),
    },
  };
}

export async function importListingAction(input: { connectionId: string; itemId: string }): Promise<ListingImportActionResult<ListingImportResult>> {
  const parsed = listingImportSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext(true);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const loaded = await loadDraft(ctx, parsed.data.connectionId, parsed.data.itemId);
  if ("error" in loaded) return { ok: false, error: loaded.error };
  const { data, error } = await ctx.supabase.rpc("sales_channel_import_listing", {
    p_tenant_id: ctx.tenantId,
    p_connection_id: parsed.data.connectionId,
    p_item: parsed.data.itemId,
    p_draft: loaded.draft,
  });
  if (error) return { ok: false, error: describeDbError(error) };
  const plan = data as PlanRow;

  let images = 0;
  if (plan.action === "create" && plan.product_id && loaded.draft.images.length > 0) {
    images = (await importListingImages({ tenantId: ctx.tenantId, productId: plan.product_id, urls: loaded.draft.images })).imported;
  }
  revalidatePath("/painel/canais/anuncios");
  revalidatePath("/painel/produtos");
  const storeUrl = plan.product_slug ? `/loja/${ctx.tenantSlug}/produto/${plan.product_slug}` : null;
  const message =
    plan.action === "create"
      ? `Produto publicado na sua loja${images > 0 ? ` com ${images} imagem(ns)` : ""}.`
      : plan.action === "link"
        ? `Anúncio vinculado a “${plan.product_name ?? "produto"}”. A loja continua com uma página só.`
        : plan.action === "already"
          ? "Este anúncio já está na sua loja."
          : describeImportReason(plan.reason);
  return {
    ok: true,
    message,
    data: { action: plan.action, reason: plan.reason ?? null, productSlug: plan.product_slug ?? null, storeUrl, images },
  };
}

export async function setPublishNewListingsAction(input: { connectionId: string; enabled: boolean }): Promise<ListingImportActionResult<{ enabled: boolean }>> {
  const parsed = publishNewListingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext(true);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("sales_channel_set_publish_new_listings", {
    p_tenant_id: ctx.tenantId,
    p_connection_id: parsed.data.connectionId,
    p_enabled: parsed.data.enabled,
  });
  if (error) return { ok: false, error: describeDbError(error) };
  revalidatePath("/painel/canais/anuncios");
  return {
    ok: true,
    data: { enabled: parsed.data.enabled },
    message: parsed.data.enabled ? "Os anúncios novos deste canal vão para a sua loja." : "Anúncios novos não vão mais para a loja automaticamente.",
  };
}

export async function setImportFollowAction(input: { importId: string; follow: boolean }): Promise<ListingImportActionResult<{ follow: boolean }>> {
  const parsed = importFollowSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Dados inválidos." };
  const ctx = await resolveContext(false);
  if ("error" in ctx) return { ok: false, error: ctx.error };
  const { error } = await ctx.supabase.rpc("sales_channel_set_import_follow", {
    p_tenant_id: ctx.tenantId,
    p_import_id: parsed.data.importId,
    p_follow: parsed.data.follow,
  });
  if (error) return { ok: false, error: describeDbError(error) };
  revalidatePath("/painel/canais/anuncios");
  return { ok: true, data: { follow: parsed.data.follow } };
}
