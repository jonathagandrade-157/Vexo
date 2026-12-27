import "server-only";

import { headers } from "next/headers";

import { checkRateLimit, getClientIp } from "@/lib/security/rate-limit";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";

import { couponStatusMessage, isCouponCodeFormat, normalizeCouponCode, type CouponStatus } from "./coupon-rules";

/**
 * Tentativas de cupom por loja e por IP (ou carrinho, sem IP): 10 a cada
 * 10 minutos. Dificulta adivinhar códigos por força bruta. Fail-closed,
 * ao contrário do checkout: sem o limitador, recusar a tentativa de cupom
 * não impede a compra, só a aplicação do desconto naquele momento.
 */
const COUPON_WINDOW_SECONDS = 600;
const COUPON_MAX_ATTEMPTS = 10;

export async function checkCouponRateLimit(tenantId: string, cartId: string): Promise<{ limited: false } | { limited: true; message: string }> {
  const ip = getClientIp(await headers());
  const result = await checkRateLimit(`coupon:${tenantId}:${ip ?? `cart:${cartId}`}`, COUPON_WINDOW_SECONDS, COUPON_MAX_ATTEMPTS);
  if (result && result.allowed) return { limited: false };
  return { limited: true, message: "Muitas tentativas de cupom. Aguarde alguns minutos e tente de novo." };
}

export type CouponCheckResult =
  | { ok: true; code: string; kind: "percent" | "fixed" | "free_shipping"; discount: number }
  | {
      ok: false;
      status: Exclude<CouponStatus, "ok"> | "rate_limited" | "unavailable";
      message: string;
      minSubtotal?: number;
      /** Tipo do cupom recusado, quando o banco o identificou (abaixo do mínimo, vencido…). Nunca no "invalid". */
      kind?: "percent" | "fixed" | "free_shipping";
    };

interface CouponCheckRow {
  status?: unknown;
  code?: unknown;
  kind?: unknown;
  discount?: unknown;
  minSubtotal?: unknown;
}

/**
 * Prévia do cupom para o carrinho/checkout. O subtotal vem do servidor
 * (carrinho lido do banco), nunca do navegador. A palavra final é sempre
 * a do checkout, que reavalia tudo na mesma transação do pedido.
 */
export async function checkCoupon(input: {
  tenantId: string;
  cartId: string;
  code: string;
  subtotal: number;
  customerEmail?: string | null;
}): Promise<CouponCheckResult> {
  const limit = await checkCouponRateLimit(input.tenantId, input.cartId);
  if (limit.limited) return { ok: false, status: "rate_limited", message: limit.message };
  return quoteCoupon(input);
}

/**
 * A mesma conferência, sem o limitador. Só para o código que o servidor já
 * gravou no carrinho do visitante (`carts.coupon_code`), que passou pelo
 * limitador quando foi aplicado: reler a prévia a cada página não pode
 * gastar as tentativas do cliente.
 */
export async function quoteCoupon(input: { tenantId: string; code: string; subtotal: number; customerEmail?: string | null }): Promise<CouponCheckResult> {
  const code = normalizeCouponCode(input.code);
  if (!isCouponCodeFormat(code)) return { ok: false, status: "invalid", message: couponStatusMessage("invalid") };

  const { data, error } = await createSupabaseServiceRoleClient().rpc("coupon_check", {
    p_tenant_id: input.tenantId,
    p_code: code,
    p_subtotal: input.subtotal,
    p_customer_email: input.customerEmail ?? null,
  });
  if (error) return { ok: false, status: "unavailable", message: "Não foi possível conferir o cupom agora. Tente de novo." };

  const row = (data ?? {}) as CouponCheckRow;
  if (row.status === "ok" && typeof row.code === "string" && (row.kind === "percent" || row.kind === "fixed" || row.kind === "free_shipping")) {
    return { ok: true, code: row.code, kind: row.kind, discount: Number(row.discount ?? 0) };
  }
  const status = (typeof row.status === "string" ? row.status : "invalid") as Exclude<CouponStatus, "ok">;
  const known = ["invalid", "not_started", "expired", "sold_out", "minimum_not_met", "customer_limit"].includes(status) ? status : "invalid";
  const minSubtotal = row.minSubtotal === undefined || row.minSubtotal === null ? undefined : Number(row.minSubtotal);
  const kind = known !== "invalid" && (row.kind === "percent" || row.kind === "fixed" || row.kind === "free_shipping") ? row.kind : undefined;
  return {
    ok: false,
    status: known,
    message: couponStatusMessage(known, minSubtotal),
    ...(minSubtotal === undefined ? {} : { minSubtotal }),
    ...(kind === undefined ? {} : { kind }),
  };
}
