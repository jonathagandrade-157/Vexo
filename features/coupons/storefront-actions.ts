"use server";

import { revalidatePath } from "next/cache";

import { getCart } from "@/features/cart/data";
import { getOwnedActiveCart } from "@/features/cart/ownership";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { checkCoupon } from "./check";
import { couponCodeFromForm } from "./coupon-rules";
import type { CouponFieldState } from "./coupon-view";

/**
 * Aplica ou remove o cupom do carrinho do visitante. O código só é gravado
 * depois de conferido com o limitador de tentativas e com o subtotal lido
 * do banco; o checkout confere tudo de novo na transação do pedido.
 */
export async function cartCouponAction(storeSlug: string, _previous: CouponFieldState, formData: FormData): Promise<CouponFieldState> {
  const resolution = await resolveStorefrontTenant(storeSlug);
  if (resolution.status !== "ready") return { status: "error", message: "Loja indisponível no momento." };
  const tenantId = resolution.tenant.id;
  const cart = await getOwnedActiveCart(storeSlug, tenantId);
  if (!cart) return { status: "error", message: "Seu carrinho está vazio.", code: couponCodeFromForm(formData)?.slice(0, 30) };

  const supabase = createSupabaseServiceRoleClient();
  const save = async (code: string | null) => {
    const { error } = await supabase.from("carts").update({ coupon_code: code }).eq("id", cart.id).eq("tenant_id", tenantId);
    if (error) throw new Error("Falha ao gravar o cupom no carrinho.");
    revalidatePath(`/loja/${storeSlug}/carrinho`);
    revalidatePath(`/loja/${storeSlug}/checkout`);
  };

  if (formData.get("intent") === "remove") {
    await save(null);
    return { status: "removed" };
  }

  const code = couponCodeFromForm(formData);
  if (!code) return { status: "error", message: "Digite o código do cupom." };
  const { subtotal } = await getCart(storeSlug);
  const result = await checkCoupon({ tenantId, cartId: cart.id, code, subtotal });
  if (!result.ok) return { status: "error", message: result.message, code: code.slice(0, 30) };

  await save(result.code);
  return { status: "applied", message: `Cupom ${result.code} aplicado.` };
}
