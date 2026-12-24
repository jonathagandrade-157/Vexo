/**
 * JON-222 — quando um pedido online ainda pode ser pago pelo "Pagar agora".
 * Usada pela página do pedido (mostrar o botão) e pelo servidor (aceitar a
 * ação), para as duas nunca divergirem.
 *
 * - PEDIDO cancelado nunca é pagável.
 * - Pagamento pendente ou recusado: pagável.
 * - Pagamento cancelado (ex.: Pix ou boleto vencido) com o pedido ainda
 *   aberto (PENDING): pagável, reabrindo a mesma cobrança.
 * - Aprovado, reembolsado e pedido do WhatsApp: nunca.
 */
export function isPayNowEligible(order: { status: string; paymentStatus: string; orderSource: string }): boolean {
  if (order.orderSource !== "vexo_checkout" || order.status === "CANCELLED") return false;
  if (order.paymentStatus === "PENDING" || order.paymentStatus === "REJECTED") return true;
  return order.paymentStatus === "CANCELLED" && order.status === "PENDING";
}
