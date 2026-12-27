/**
 * JON-222 — pedido de pagamento externo (WhatsApp) ainda à espera da loja:
 * a loja não confirmou o pagamento (`payment_status` EXTERNAL) e o pedido não
 * foi cancelado. Só aí o comprador vê o Pix (QR e copia e cola) e o pedido
 * para enviar a mensagem. Depois de confirmado ou cancelado, oferecer o Pix
 * de novo arrisca um pagamento em dobro.
 *
 * Regra única para o servidor (`getPixPaymentDetails`) e para a página.
 */
export function isAwaitingStorePayment(order: { paymentStatus: string; status: string }): boolean {
  return order.paymentStatus === "EXTERNAL" && order.status !== "CANCELLED";
}
