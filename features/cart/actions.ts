"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect, RedirectType } from "next/navigation";

import { createSupabasePublicClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { applyPendingCoupon } from "@/features/coupons/pending-coupon";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { setCartCredentials } from "./cart-cookie";
import { getOwnedActiveCart } from "./ownership";
import { createCartCredentials } from "./cart-session";
import { addToCartSchema, type CartActionState, updateQuantitySchema } from "./schema";

/** Sempre reresolve o tenant pelo slug (nunca aceita um tenant_id de fora) — arquitetura Etapa 9 §7. */
async function resolveReadyTenant(storeSlug: string) {
  const resolution = await resolveStorefrontTenant(storeSlug);
  if (resolution.status !== "ready") return null;
  return resolution.tenant;
}

/**
 * Envio nativo do formulário, antes do JavaScript carregar ou sem ele: o
 * cliente do Next marca toda chamada feita pelo navegador com o cabeçalho
 * `Next-Action`; o POST nativo do `<form>` não leva esse cabeçalho.
 */
async function isNativeFormSubmission(): Promise<boolean> {
  return !(await headers()).has("next-action");
}

function revalidateCartViews(storeSlug: string, productSlug?: string) {
  revalidatePath(`/loja/${storeSlug}`);
  revalidatePath(`/loja/${storeSlug}/carrinho`);
  if (productSlug) revalidatePath(`/loja/${storeSlug}/produto/${productSlug}`);
}

/**
 * Garante um carrinho para este tenant: reaproveita o cookie existente se
 * ainda apontar para um carrinho válido deste tenant, senão cria um novo
 * (id gerado no servidor, nunca aceito do cliente) e grava o cookie.
 */
async function ensureCart(storeSlug: string, tenantId: string): Promise<string> {
  const existing = await getOwnedActiveCart(storeSlug, tenantId);
  if (existing) return existing.id;

  const credentials = createCartCredentials();
  const { error } = await createSupabaseServiceRoleClient().from("carts").insert({
    id: credentials.cartId,
    tenant_id: tenantId,
    owner_token_hash: credentials.tokenHash,
  });
  if (error) throw new Error("Não foi possível criar o carrinho.");
  await setCartCredentials(storeSlug, credentials);
  return credentials.cartId;
}

export async function addToCartAction(
  storeSlug: string,
  _prevState: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const parsed = addToCartSchema.safeParse({
    productId: formData.get("productId"),
    quantity: formData.get("quantity"),
    variantId: formData.get("variantId"),
  });
  if (!parsed.success) {
    return { status: "error", message: "Quantidade inválida." };
  }

  const tenant = await resolveReadyTenant(storeSlug);
  if (!tenant) return { status: "error", message: "Loja não encontrada." };

  const supabase = createSupabasePublicClient();
  // Nunca confia no productId isoladamente: revalida que existe, pertence
  // a este tenant e está ativo — a mesma projeção pública já usada pelo
  // resto do storefront (RLS pública já filtra status='active').
  const { data: product } = await supabase
    .from("products")
    .select("id, slug")
    .eq("id", parsed.data.productId)
    .eq("tenant_id", tenant.id)
    .maybeSingle();
  if (!product) {
    return { status: "error", message: "Este produto não está mais disponível." };
  }

  // D20.4 — nunca confia no variantId isoladamente (mesmo princípio do
  // productId acima, e do checkout desde D19.1.3.1): revalida que a
  // variante existe, pertence a ESTE tenant e a ESTE produto, e está
  // ativa. Um produto que TEM variantes cadastradas exige a escolha —
  // mesma regra já garantida pelo trigger de banco (defesa em
  // profundidade, nunca depende só de uma camada).
  let variantId: string | null = null;
  if (parsed.data.variantId) {
    const { data: variant } = await supabase
      .from("product_variants")
      .select("id")
      .eq("id", parsed.data.variantId)
      .eq("tenant_id", tenant.id)
      .eq("product_id", product.id)
      .eq("is_active", true)
      .maybeSingle();
    if (!variant) {
      return { status: "error", message: "Esta opção não está mais disponível." };
    }
    variantId = variant.id;
  } else {
    const { data: anyVariant } = await supabase
      .from("product_variants")
      .select("id")
      .eq("product_id", product.id)
      .limit(1)
      .maybeSingle();
    if (anyVariant) {
      return { status: "error", message: "Selecione uma opção antes de adicionar ao carrinho." };
    }
  }

  let cartId: string;
  try {
    cartId = await ensureCart(storeSlug, tenant.id);
  } catch {
    return { status: "error", message: "Não foi possível abrir o carrinho. Tente novamente." };
  }

  const { error } = await createSupabaseServiceRoleClient().rpc("add_to_cart", {
    p_tenant_id: tenant.id,
    p_cart_id: cartId,
    p_product_id: product.id,
    p_quantity: parsed.data.quantity,
    p_variant_id: variantId,
  });
  if (error) {
    // Variantes todas inativas: o público não as vê, mas o banco exige a escolha. Tentar de novo não resolve.
    if (error.message?.includes("requires selecting a variant")) {
      return { status: "error", message: "Este produto está esgotado no momento." };
    }
    return { status: "error", message: "Não foi possível adicionar ao carrinho. Tente novamente." };
  }

  // Cupom guardado por link (features/coupons/coupon-link.ts): entra agora,
  // com a conferência e o limitador de sempre. Falha no cupom não desfaz a compra.
  try {
    await applyPendingCoupon(storeSlug, tenant.id, cartId);
  } catch {
    // O carrinho mostra o campo do cupom; a pessoa pode aplicar à mão.
  }

  revalidateCartViews(storeSlug, product.slug);
  // Sem JavaScript, devolver só o estado obriga o servidor a renderizar a
  // página do produto como resposta do POST, e essa resposta nunca chegava
  // ao navegador (JON-222). Como nos formulários do carrinho, o envio nativo
  // termina em 303 para o carrinho, que já mostra o item e a quantidade.
  if (await isNativeFormSubmission()) redirect(`/loja/${storeSlug}/carrinho`, RedirectType.push);
  return { status: "success", message: "Adicionado ao carrinho." };
}

export async function updateCartItemQuantityAction(
  storeSlug: string,
  cartItemId: string,
  quantity: number,
): Promise<CartActionState> {
  const parsed = updateQuantitySchema.safeParse({ cartItemId, quantity });
  if (!parsed.success) return { status: "error", message: "Quantidade inválida." };

  const tenant = await resolveReadyTenant(storeSlug);
  if (!tenant) return { status: "error", message: "Loja não encontrada." };

  const cart = await getOwnedActiveCart(storeSlug, tenant.id);
  if (!cart) return { status: "error", message: "Carrinho não encontrado." };

  const supabase = createSupabaseServiceRoleClient();

  if (parsed.data.quantity < 1) {
    const { error } = await supabase
      .from("cart_items")
      .delete()
      .eq("id", parsed.data.cartItemId)
      .eq("cart_id", cart.id)
      .eq("tenant_id", tenant.id);
    if (error) return { status: "error", message: "Não foi possível remover o item." };
    revalidateCartViews(storeSlug);
    return { status: "success" };
  }

  const { error, count } = await supabase
    .from("cart_items")
    .update({ quantity: parsed.data.quantity }, { count: "exact" })
    .eq("id", parsed.data.cartItemId)
    .eq("cart_id", cart.id)
    .eq("tenant_id", tenant.id);
  if (error) return { status: "error", message: "Não foi possível atualizar a quantidade." };
  if (!count) return { status: "error", message: "Item não encontrado no carrinho." };

  revalidateCartViews(storeSlug);
  return { status: "success" };
}

export async function removeCartItemAction(storeSlug: string, cartItemId: string): Promise<CartActionState> {
  const tenant = await resolveReadyTenant(storeSlug);
  if (!tenant) return { status: "error", message: "Loja não encontrada." };

  const cart = await getOwnedActiveCart(storeSlug, tenant.id);
  if (!cart) return { status: "error", message: "Carrinho não encontrado." };

  const supabase = createSupabaseServiceRoleClient();
  const { error, count } = await supabase
    .from("cart_items")
    .delete({ count: "exact" })
    .eq("id", cartItemId)
    .eq("cart_id", cart.id)
    .eq("tenant_id", tenant.id);
  if (error) return { status: "error", message: "Não foi possível remover o item." };
  if (!count) return { status: "error", message: "Item não encontrado no carrinho." };

  revalidateCartViews(storeSlug);
  return { status: "success" };
}

export async function clearCartAction(storeSlug: string): Promise<CartActionState> {
  const tenant = await resolveReadyTenant(storeSlug);
  if (!tenant) return { status: "error", message: "Loja não encontrada." };

  const cart = await getOwnedActiveCart(storeSlug, tenant.id);
  if (!cart) return { status: "success" };

  const supabase = createSupabaseServiceRoleClient();
  const { error } = await supabase.from("cart_items").delete().eq("cart_id", cart.id).eq("tenant_id", tenant.id);
  if (error) return { status: "error", message: "Não foi possível limpar o carrinho." };

  revalidateCartViews(storeSlug);
  return { status: "success" };
}


/** Form endpoints keep quantity/removal usable before hydration. Ownership,
 * tenant scoping and validation remain in the existing actions. */
export async function updateCartItemQuantityFormAction(
  storeSlug: string,
  cartItemId: string,
  _previous: CartActionState,
  formData: FormData,
): Promise<CartActionState> {
  const raw = formData.get("quantity");
  const result = await updateCartItemQuantityAction(storeSlug, cartItemId, typeof raw === "string" && raw.trim() ? Number(raw) : Number.NaN);
  if (result.status === "success") redirect(`/loja/${storeSlug}/carrinho`, RedirectType.replace);
  return result;
}

export async function removeCartItemFormAction(
  storeSlug: string,
  cartItemId: string,
  _previous: CartActionState,
  _formData: FormData,
): Promise<CartActionState> {
  const result = await removeCartItemAction(storeSlug, cartItemId);
  if (result.status === "success") redirect(`/loja/${storeSlug}/carrinho`, RedirectType.replace);
  return result;
}
