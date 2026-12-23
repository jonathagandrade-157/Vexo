import "server-only";

import { orderConfirmationPath } from "@/features/checkout/order-access";
import { getPublicEnv } from "@/lib/env";
import { isPayNowEligible } from "@/features/checkout/pay-now-eligibility";
import { PaymentConflictError } from "@/lib/payments/gateway";
import { getGateway } from "@/lib/payments/registry";
import { getPaymentCredentials } from "@/lib/payments/vault";
import { createSupabasePublicClient, createSupabaseServiceRoleClient } from "@/lib/supabase/server";

const PROVIDER = "mercadopago" as const;

/**
 * Mensagem de erro segura para log — nunca inclui headers/body da
 * requisição nem token/credencial (mesmo cuidado de
 * features/billing/webhook.ts:toSafeErrorMessage). O erro de uma chamada
 * supabase-js (rpc) é um objeto plano `PostgrestError`, não uma instância
 * de `Error`; o gateway Mercado Pago (lib/payments/mercadopago.ts) lança
 * `Error` com mensagem já sanitizada (nunca ecoa header/body, só URL/status).
 * Truncado por segurança contra uma mensagem anormalmente grande.
 */
function toSafeErrorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err && typeof (err as { message: unknown }).message === "string") {
    return (err as { message: string }).message.slice(0, 500);
  }
  if (err instanceof Error) return err.message.slice(0, 500);
  if (typeof err === "string") return err.slice(0, 500);
  return "unknown error";
}

/** Loja sem gateway conectado — checkout deve bloquear ANTES do formulário (prompt Etapa 11 §19), nunca mostrar um "pagar" que não funciona. */
export async function isPaymentGatewayConnected(tenantId: string): Promise<boolean> {
  const supabase = createSupabasePublicClient();
  const { data } = await supabase
    .from("store_payment_providers")
    .select("status")
    .eq("tenant_id", tenantId)
    .eq("provider", PROVIDER)
    .eq("status", "connected")
    .maybeSingle();
  return Boolean(data);
}

/**
 * Cria o registro de pagamento (RPC service-role-only, valor sempre de orders.total)
 * → decifra o token do lojista (service_role, único uso extra desta
 * camada) → cria a preference no Mercado Pago → grava o preference_id.
 * Chamado depois de create_order_from_cart (Etapa 10, inalterada) — não
 * duplica a criação do pedido.
 */
export async function initiatePaymentForOrder(
  tenantId: string,
  orderId: string,
  customerEmail: string,
  storeSlug: string,
): Promise<{ checkoutUrl: string } | { error: string; code?: "conflict" }> {
  const server = createSupabaseServiceRoleClient();

  const { error: createError } = await server.rpc("create_payment_for_order", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    p_provider: PROVIDER,
  });
  if (createError) {
    console.error("[payments] mercadopago create_payment_for_order failed", {
      tenantId,
      orderId,
      code: createError.code,
      message: toSafeErrorMessage(createError),
    });
    return { error: "Não foi possível iniciar o pagamento deste pedido." };
  }

  // Loja sem gateway conectado é estado de negócio esperado (o checkout já
  // bloqueia antes via isPaymentGatewayConnected) — não é falha operacional,
  // não registrado como log de erro para não gerar ruído não acionável.
  const credentials = await getPaymentCredentials(tenantId, PROVIDER);
  if (!credentials) {
    return { error: "Esta loja ainda não possui um meio de pagamento configurado." };
  }

  // orders.total/order_number lidos via service_role (anon não tem SELECT em orders, Etapa 10) — o mesmo valor que create_payment_for_order já usou para gravar payments.amount, nunca recalculado a partir de input externo.
  const { data: orderRow } = await createSupabaseServiceRoleClient()
    .from("orders")
    .select("total, order_number")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!orderRow) {
    console.error("[payments] mercadopago order lookup failed after create_payment_for_order succeeded", {
      tenantId,
      orderId,
    });
    return { error: "Não foi possível iniciar o pagamento deste pedido." };
  }

  const { NEXT_PUBLIC_SITE_URL } = getPublicEnv();
  const gateway = getGateway(PROVIDER);

  let result;
  try {
    result = await gateway.createPayment({
      accessToken: credentials.accessToken,
      orderId,
      orderNumber: orderRow.order_number,
      amount: orderRow.total,
      customerEmail,
      idempotencyKey: `vexo-order-${orderId}`,
      backUrl: `${NEXT_PUBLIC_SITE_URL}${orderConfirmationPath(storeSlug, tenantId, orderId)}`,
      notificationUrl: `${NEXT_PUBLIC_SITE_URL}/api/webhooks/mercadopago`,
    });
  } catch (err) {
    // 409: a chave deste pedido já foi usada e o link não voltou. Nunca trocar
    // a chave aqui (risco de cobrança em dobro); quem chama orienta o cliente.
    if (err instanceof PaymentConflictError) {
      console.warn("[payments] mercadopago createPayment conflict (idempotency key reused)", { tenantId, orderId });
      return { error: "Não conseguimos recuperar o link de pagamento deste pedido.", code: "conflict" };
    }
    console.error("[payments] mercadopago createPayment failed", {
      tenantId,
      orderId,
      message: toSafeErrorMessage(err),
    });
    return { error: "O Mercado Pago está indisponível no momento. Tente novamente em instantes." };
  }

  const { error: attachError } = await server.rpc("attach_payment_preference", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    p_external_id: result.externalId,
  });
  if (attachError) {
    console.error("[payments] mercadopago attach_payment_preference failed", {
      tenantId,
      orderId,
      code: attachError.code,
      message: toSafeErrorMessage(attachError),
    });
    return { error: "Não foi possível iniciar o pagamento deste pedido." };
  }

  return { checkoutUrl: result.checkoutUrl };
}

export type ResumePaymentResult =
  | { checkoutUrl: string }
  | { error: string; code: "not_payable" | "conflict" | "unavailable" | "not_configured" | "processing" | "already_paid" };

/**
 * Estados da cobrança em que o cliente ainda pode pagar: pendente, recusado
 * ou cancelado (Pix ou boleto vencido); o Mercado Pago aceita nova
 * tentativa na mesma preference. Se o pedido em si é pagável decide
 * isPayNowEligible (pedido cancelado nunca é).
 */
const PAYABLE_PAYMENT_STATUSES = new Set(["PENDING", "REJECTED", "CANCELLED"]);
const NOT_PAYABLE = { error: "Este pedido não está aguardando pagamento.", code: "not_payable" } as const;

/**
 * JON-222 — "Pagar agora" num pedido online pendente. Retoma a cobrança do
 * MESMO pedido: nunca cria pedido, nunca baixa estoque e nunca cria outra
 * cobrança.
 *
 * - Sem cobrança gravada (a criação perdeu a resposta antes de gravar a
 *   preference): repete a criação com a mesma chave `vexo-order-<id>`.
 * - Com cobrança: antes de reabrir, consulta no gateway TODAS as tentativas do
 *   pedido. Aprovada ou reembolsada → já recebido. Em processamento (Pix ou
 *   boleto emitido, in_process) → não oferece outra tentativa. Só então reabre
 *   a MESMA preference (`payments.preference_id`, que o webhook não
 *   sobrescreve). Linhas antigas, sem preference_id, tentam external_id
 *   conferindo external_reference; se não bater, orientam o cliente.
 * - Falha ao consultar o gateway: não redireciona (sem risco de cobrança dupla).
 */
export async function resumePaymentForOrder(tenantId: string, orderId: string, storeSlug: string): Promise<ResumePaymentResult> {
  const server = createSupabaseServiceRoleClient();
  const { data: order } = await server
    .from("orders")
    .select("status, payment_status, order_source, customer_email")
    .eq("id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!order || !isPayNowEligible({ status: order.status, paymentStatus: order.payment_status, orderSource: order.order_source })) {
    return NOT_PAYABLE;
  }

  const { data: payment } = await server
    .from("payments")
    .select("provider, external_id, preference_id, status")
    .eq("order_id", orderId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (payment && (payment.provider !== PROVIDER || !PAYABLE_PAYMENT_STATUSES.has(payment.status))) return NOT_PAYABLE;

  const reference = payment?.preference_id ?? payment?.external_id ?? null;
  if (!reference) {
    const started = await initiatePaymentForOrder(tenantId, orderId, order.customer_email, storeSlug);
    if ("checkoutUrl" in started) return started;
    return { error: started.error, code: started.code === "conflict" ? "conflict" : "unavailable" };
  }

  const credentials = await getPaymentCredentials(tenantId, PROVIDER);
  if (!credentials) return { error: "Esta loja ainda não possui um meio de pagamento configurado.", code: "not_configured" };
  const gateway = getGateway(PROVIDER);

  let statuses: string[];
  try {
    statuses = await gateway.listPaymentStatuses(credentials.accessToken, orderId);
  } catch (err) {
    console.error("[payments] mercadopago listPaymentStatuses failed", { tenantId, orderId, message: toSafeErrorMessage(err) });
    return { error: "O Mercado Pago está indisponível no momento. Tente novamente em instantes.", code: "unavailable" };
  }
  if (statuses.includes("APPROVED") || statuses.includes("REFUNDED")) {
    return { error: "O Mercado Pago já registrou um pagamento para este pedido. A confirmação aparece aqui em instantes.", code: "already_paid" };
  }
  if (statuses.includes("PENDING")) {
    return {
      error: "Já existe um pagamento em processamento para este pedido (por exemplo, um Pix ou boleto já gerado). Conclua esse pagamento ou aguarde a confirmação; não é preciso pagar de novo.",
      code: "processing",
    };
  }

  try {
    const url = await gateway.getCheckoutUrl(credentials.accessToken, reference, orderId);
    if (url) return { checkoutUrl: url };
  } catch (err) {
    console.error("[payments] mercadopago getCheckoutUrl failed", { tenantId, orderId, message: toSafeErrorMessage(err) });
    return { error: "O Mercado Pago está indisponível no momento. Tente novamente em instantes.", code: "unavailable" };
  }
  // Cobrança gravada, mas o link não foi encontrado para este pedido: nunca criar outra por conta própria.
  return { error: "Não conseguimos recuperar o link de pagamento deste pedido.", code: "conflict" };
}
