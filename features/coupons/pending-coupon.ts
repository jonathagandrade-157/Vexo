import "server-only";

import { cookies } from "next/headers";

import { getCart } from "@/features/cart/data";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { checkCoupon } from "./check";
import {
  COUPON_FIELD_ERROR_MAX_AGE_SECONDS,
  COUPON_NOTICE_MAX_AGE_SECONDS,
  couponFieldErrorCookieName,
  couponNoticeCookieName,
  parseCouponFieldError,
  parseCouponNotice,
  pendingCouponCookieName,
  readPendingCouponCode,
  serializeCouponFieldError,
  serializeCouponNotice,
  type CouponFieldError,
  type CouponNotice,
} from "./coupon-link";

/** Cupom guardado pelo link (ainda não aplicado ao carrinho). */
export async function getPendingCouponCode(storeSlug: string): Promise<string | null> {
  return readPendingCouponCode((await cookies()).get(pendingCouponCookieName(storeSlug))?.value);
}

export async function getCouponNotice(storeSlug: string): Promise<CouponNotice | null> {
  return parseCouponNotice((await cookies()).get(couponNoticeCookieName(storeSlug))?.value);
}

/** Erro do campo do cupom trazido pelo redirect de um envio sem JavaScript. */
export async function getCouponFieldError(storeSlug: string): Promise<CouponFieldError | null> {
  return parseCouponFieldError((await cookies()).get(couponFieldErrorCookieName(storeSlug))?.value);
}

/** Só em ação de servidor ou rota: componente de servidor não altera cookie. */
export async function clearCouponLinkCookies(storeSlug: string): Promise<void> {
  const store = await cookies();
  store.delete({ name: pendingCouponCookieName(storeSlug), path: "/" });
  store.delete({ name: couponNoticeCookieName(storeSlug), path: "/" });
  store.delete({ name: couponFieldErrorCookieName(storeSlug), path: "/" });
}

export async function setCouponFieldError(storeSlug: string, error: CouponFieldError): Promise<void> {
  (await cookies()).set(couponFieldErrorCookieName(storeSlug), serializeCouponFieldError(error), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: COUPON_FIELD_ERROR_MAX_AGE_SECONDS,
  });
}

/**
 * Aplica ao carrinho o cupom guardado pelo link. Chamado depois que um
 * produto entra no carrinho (ou pelo botão "Aplicar" da faixa), sempre
 * numa ação de servidor (POST).
 *
 * - passa pela mesma conferência e pelo mesmo limitador do campo;
 * - com outro cupom já aplicado, o do link só o substitui se valer;
 * - carrinho ainda abaixo do mínimo: o código fica gravado e passa a valer
 *   sozinho quando o carrinho cumprir a regra (o carrinho mostra o motivo);
 * - qualquer outra recusa vira um aviso no carrinho, com o motivo.
 *
 * O cookie do link é consumido em qualquer caso: uma tentativa por link aberto.
 */
export async function applyPendingCoupon(storeSlug: string, tenantId: string, cartId: string): Promise<void> {
  const code = await getPendingCouponCode(storeSlug);
  if (!code) return;
  await clearCouponLinkCookies(storeSlug);

  const supabase = createSupabaseServiceRoleClient();
  const { data } = await supabase.from("carts").select("coupon_code").eq("id", cartId).eq("tenant_id", tenantId).maybeSingle<{ coupon_code: string | null }>();
  const current = data?.coupon_code ?? null;
  if (current === code) return;

  const { subtotal } = await getCart(storeSlug);
  const result = await checkCoupon({ tenantId, cartId, code, subtotal });
  const keep = result.ok || (result.status === "minimum_not_met" && current === null);
  if (keep) {
    const { error } = await supabase.from("carts").update({ coupon_code: result.ok ? result.code : code }).eq("id", cartId).eq("tenant_id", tenantId);
    if (!error) return;
  }

  const notice: CouponNotice = {
    code,
    message: result.ok ? "Não foi possível guardar o cupom agora. Tente de novo pelo campo do carrinho." : result.message,
    kept: current,
  };
  (await cookies()).set(couponNoticeCookieName(storeSlug), serializeCouponNotice(notice), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: COUPON_NOTICE_MAX_AGE_SECONDS,
  });
}
