"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { getCart } from "@/features/cart/data";
import { getOwnedActiveCart } from "@/features/cart/ownership";
import { getCurrentMembership } from "@/features/painel/current-tenant";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { createSupabaseServerClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { CONSENT_VERSION, MAX_SNAPSHOT_ITEMS, normalizeContactWithConsent, type SnapshotItem } from "./core";
import { isAbandonedCartRecoveryEnabled, verifyCartLink } from "./data";

export type RegisterCartResult = { status: "stored" | "removed" | "skipped" };

const registerSchema = z.object({
  consent: z.boolean(),
  email: z.string().max(254).optional(),
  phone: z.string().max(40).optional(),
});

/**
 * Checkout → "Quero um lembrete do meu carrinho". Só grava com o aceite marcado. Sem aceite (ou ao desmarcar) apaga o que
 * houver daquele carrinho. Quem é o dono do carrinho vem do cookie HttpOnly, nunca de um id enviado pela tela.
 */
export async function registerAbandonedCartAction(storeSlug: string, input: { consent: boolean; email?: string; phone?: string }): Promise<RegisterCartResult> {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) return { status: "skipped" };

  const resolution = await resolveStorefrontTenant(storeSlug);
  if (resolution.status !== "ready") return { status: "skipped" };
  const tenantId = resolution.tenant.id;
  if (!(await isAbandonedCartRecoveryEnabled(tenantId))) return { status: "skipped" };

  const cart = await getOwnedActiveCart(storeSlug, tenantId);
  if (!cart) return { status: "skipped" };
  const admin = createSupabaseServiceRoleClient();

  const contact = normalizeContactWithConsent(parsed.data);
  if (!parsed.data.consent) {
    await admin.from("abandoned_carts").delete().eq("tenant_id", tenantId).eq("cart_id", cart.id).is("order_id", null);
    return { status: "removed" };
  }
  // Aceite marcado, mas e-mail/telefone ainda incompletos (a pessoa está digitando): não grava nada novo.
  if (!contact) return { status: "skipped" };

  const live = await getCart(storeSlug);
  const available = live.items.filter((item) => item.available).slice(0, MAX_SNAPSHOT_ITEMS);
  if (available.length === 0) {
    await admin.from("abandoned_carts").delete().eq("tenant_id", tenantId).eq("cart_id", cart.id).is("order_id", null);
    return { status: "removed" };
  }
  const items: SnapshotItem[] = available.map((item) => ({
    productId: item.product.id,
    variantId: item.variantId,
    name: item.product.name,
    variantLabel: item.variant?.label ?? null,
    quantity: item.quantity,
  }));

  const now = new Date().toISOString();
  const { error } = await admin.from("abandoned_carts").upsert(
    {
      tenant_id: tenantId,
      cart_id: cart.id,
      contact_email: contact.email,
      contact_phone: contact.phone,
      consent_at: now,
      consent_version: CONSENT_VERSION,
      total: live.subtotal,
      items,
      step: "checkout",
      updated_at: now,
    },
    { onConflict: "tenant_id,cart_id" },
  );
  if (error) return { status: "skipped" };

  // Retenção de 30 dias também no caminho de registro (o cron já faz a faxina; isto é só garantia). Falha não importa.
  try {
    await admin.rpc("abandoned_carts_purge", { p_days: 30 });
  } catch {
    // Fica para o cron.
  }
  return { status: "stored" };
}

export type ForgetResult = { status: "deleted" | "invalid" | "expired" };

/** Pedido de exclusão feito pela própria pessoa, pelo link assinado da mensagem (nunca por um GET: prévias de link não apagam nada). */
export async function forgetAbandonedCartAction(storeSlug: string, recordId: string, token: string): Promise<ForgetResult> {
  const resolution = await resolveStorefrontTenant(storeSlug);
  if (resolution.status !== "ready") return { status: "invalid" };
  const verdict = verifyCartLink("forget", resolution.tenant.id, recordId, token);
  if (verdict !== "valid") return { status: verdict };
  await createSupabaseServiceRoleClient().from("abandoned_carts").delete().eq("tenant_id", resolution.tenant.id).eq("id", recordId);
  return { status: "deleted" };
}

const idSchema = z.string().uuid();

/** Painel: quem pode mexer em pedidos da loja (`orders.update`), conferido no banco com a sessão de quem pede. */
async function panelContext() {
  const membership = await getCurrentMembership();
  if (!membership) return null;
  const supabase = await createSupabaseServerClient();
  const { data: allowed } = await supabase.rpc("has_permission", { p_tenant_id: membership.tenant.id, p_permission_key: "orders.update" });
  if (allowed !== true) return null;
  if (!(await isAbandonedCartRecoveryEnabled(membership.tenant.id))) return null;
  return { tenantId: membership.tenant.id };
}

export type PanelActionResult = { ok: true } | { ok: false; error: string };

/** "Lembrar pelo WhatsApp" foi aberto: anota o lembrete (é ele que separa "recuperado" de "comprou sozinho"). Nada é enviado. */
export async function markReminderOpenedAction(recordId: string): Promise<PanelActionResult> {
  if (!idSchema.safeParse(recordId).success) return { ok: false, error: "Carrinho inválido." };
  const ctx = await panelContext();
  if (!ctx) return { ok: false, error: "Sua função não pode lembrar clientes, ou o recurso não está no plano." };
  const { error } = await createSupabaseServiceRoleClient()
    .from("abandoned_carts")
    .update({ reminded_at: new Date().toISOString() })
    .eq("tenant_id", ctx.tenantId)
    .eq("id", recordId)
    .is("order_id", null);
  if (error) return { ok: false, error: "Não foi possível anotar o lembrete." };
  revalidatePath("/painel/carrinhos-abandonados");
  return { ok: true };
}

/** A loja apaga os dados de um carrinho (o cliente pediu por mensagem, por exemplo). */
export async function deleteAbandonedCartAction(recordId: string): Promise<PanelActionResult> {
  if (!idSchema.safeParse(recordId).success) return { ok: false, error: "Carrinho inválido." };
  const ctx = await panelContext();
  if (!ctx) return { ok: false, error: "Sua função não pode apagar estes dados, ou o recurso não está no plano." };
  const { error } = await createSupabaseServiceRoleClient().from("abandoned_carts").delete().eq("tenant_id", ctx.tenantId).eq("id", recordId);
  if (error) return { ok: false, error: "Não foi possível apagar. Tente de novo." };
  revalidatePath("/painel/carrinhos-abandonados");
  return { ok: true };
}
