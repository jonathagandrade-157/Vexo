"use server";

import { redirect } from "next/navigation";

import { resumePaymentForOrder } from "@/features/payments/checkout";
import { resolveStorefrontTenant } from "@/features/storefront/resolve-tenant";

import { verifyOrderAccess } from "./order-access";
import { checkCheckoutRateLimit } from "./rate-limit";

export interface ResumePaymentState {
  /** notice: já pago ou pagamento em processamento no gateway — informa, não oferece nova tentativa. */
  status: "idle" | "error" | "conflict" | "notice";
  message?: string;
}

/**
 * JON-222 — "Pagar agora" na página do pedido. A página já exige a prova de
 * posse assinada; a Action confere a mesma prova de novo (nunca confia que
 * veio da página), aplica o limite de taxa do checkout e só então retoma a
 * cobrança do mesmo pedido.
 */
export async function resumePaymentAction(storeSlug: string, orderId: string, accessToken: string): Promise<ResumePaymentState> {
  const resolution = await resolveStorefrontTenant(storeSlug);
  if (resolution.status !== "ready") return { status: "error", message: "Loja indisponível no momento." };
  const tenantId = resolution.tenant.id;

  if (verifyOrderAccess(tenantId, orderId, accessToken) !== "valid") {
    return { status: "error", message: "Este link de pedido não é mais válido. Use o link recebido por e-mail ou fale com a loja." };
  }

  const limited = await checkCheckoutRateLimit(tenantId);
  if (limited.limited) return { status: "error", message: limited.message };

  const result = await resumePaymentForOrder(tenantId, orderId, storeSlug);
  if ("checkoutUrl" in result) redirect(result.checkoutUrl);
  if (result.code === "conflict") {
    return {
      status: "conflict",
      message:
        "Não conseguimos recuperar o link de pagamento deste pedido. Nada foi cobrado em dobro: fale com a loja pelos contatos abaixo para concluir o pagamento.",
    };
  }
  if (result.code === "processing" || result.code === "already_paid") return { status: "notice", message: result.error };
  return { status: "error", message: result.error };
}
