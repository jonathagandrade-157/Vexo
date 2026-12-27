/**
 * Topo da página do pedido do comprador conforme o estado real (JON-222
 * visual 5, parte A, revisão). Pura: decide ícone, título, se agradece e a
 * frase de situação a partir do status, do pagamento e da etapa mais
 * recente da linha do tempo. `message: null` deixa a página mostrar o bloco
 * de pagamento (pendente, recusado, "Pagar agora") ou o do WhatsApp.
 */
import { isAwaitingStorePayment } from "@/features/checkout/awaiting-store";
import type { CancelledPaymentOrder, OrderPaymentStatus, OrderStatus, TimelineStepKey } from "./order-timeline";

/** Só quando as datas mostram que o pagamento veio depois do cancelamento (a linha do tempo diz o mesmo). */
export const PAID_AFTER_CANCEL_COPY = "Seu pagamento chegou depois do cancelamento. Fale com a loja para combinar a devolução.";
/** Cancelado com pagamento aprovado sem ordem confirmada, ou pago e depois cancelado: não afirma a ordem. */
export const CANCELLED_WITH_APPROVED_PAYMENT_COPY = "Este pedido foi cancelado e o pagamento consta como aprovado. Fale com a loja para combinar a devolução.";

export interface OrderHeadlineInput {
  /** Como vem de get_order_confirmation (texto); valores esperados: OrderStatus. */
  status: OrderStatus | (string & {});
  /** Valores esperados: OrderPaymentStatus. */
  paymentStatus: OrderPaymentStatus | (string & {});
  orderSource: "vexo_checkout" | "whatsapp" | (string & {});
  /** A etapa mais recente que já aconteceu na linha do tempo. */
  latestStep: TimelineStepKey | null;
  /** Da linha do tempo: em que ordem vieram o cancelamento e o pagamento (null fora desse caso). */
  cancelledPayment: CancelledPaymentOrder | null;
}

export interface OrderHeadline {
  icon: string;
  title: string;
  /** "Obrigado, Fulano." só cabe em pedido que segue de pé. */
  thanks: boolean;
  message: string | null;
}

/** Pedido pelo WhatsApp à espera da loja: a mesma regra que libera o Pix (features/checkout/awaiting-store.ts). */
export function isAwaitingStore(input: Pick<OrderHeadlineInput, "status" | "paymentStatus" | "orderSource">): boolean {
  return input.orderSource === "whatsapp" && isAwaitingStorePayment(input);
}

export function buildOrderHeadline(input: OrderHeadlineInput): OrderHeadline {
  const whatsapp = input.orderSource === "whatsapp";

  if (input.status === "CANCELLED") {
    const message =
      input.paymentStatus === "APPROVED"
        ? input.cancelledPayment === "after_cancel"
          ? PAID_AFTER_CANCEL_COPY
          : CANCELLED_WITH_APPROVED_PAYMENT_COPY
        : input.paymentStatus === "REFUNDED"
          ? "Este pedido foi cancelado e o valor foi reembolsado."
          : "Este pedido foi cancelado. Fale com a loja se tiver alguma dúvida.";
    return { icon: "cancel", title: "Pedido cancelado", thanks: false, message };
  }
  if (input.paymentStatus === "REFUNDED") {
    return { icon: "replay", title: "Pagamento reembolsado", thanks: false, message: "O valor deste pedido foi reembolsado." };
  }
  if (isAwaitingStore(input)) {
    return { icon: "chat", title: "Pedido criado com sucesso!", thanks: true, message: null };
  }

  switch (input.latestStep) {
    case "delivered":
      return { icon: "task_alt", title: "Pedido entregue", thanks: true, message: "Seu pedido foi entregue. Obrigado pela compra!" };
    case "picked_up":
      return { icon: "task_alt", title: "Pedido retirado", thanks: true, message: "Você retirou seu pedido na loja. Obrigado pela compra!" };
    case "ready":
      return { icon: "storefront", title: "Pronto para retirada", thanks: true, message: "Seu pedido já pode ser retirado na loja." };
    case "shipped":
      return { icon: "local_shipping", title: "Pedido enviado", thanks: true, message: "Seu pedido está a caminho." };
    case "preparing":
      return { icon: "inventory_2", title: "Pedido em preparação", thanks: true, message: "A loja está preparando seu pedido." };
    default:
      break;
  }

  if (input.paymentStatus === "APPROVED") {
    return {
      icon: "check_circle",
      title: "Pedido recebido!",
      thanks: true,
      message: whatsapp ? "Pagamento confirmado pela loja." : "Pagamento aprovado. A loja vai preparar seu pedido.",
    };
  }
  // Online ainda sem pagamento aprovado: a página mostra o bloco do pagamento (e o "Pagar agora", quando couber).
  return { icon: input.paymentStatus === "PENDING" ? "hourglass_top" : "cancel", title: "Pedido recebido!", thanks: true, message: null };
}
