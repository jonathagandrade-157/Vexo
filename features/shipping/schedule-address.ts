/**
 * F-1b — o dia e a faixa escolhidos viajam DENTRO do endereço que o pedido congela (`scheduledDate`, `scheduledSlot`); quem confere
 * e grava nas colunas do pedido é `apply_shipping_to_order`, dentro de `checkout_cart_secure_v2`, que depois tira as duas chaves do
 * endereço. Só entram para entrega própria: retirada e frete fixo nunca levam agendamento.
 */
export function withScheduleChoice(
  address: Record<string, string | null> | null,
  shippingType: string | null,
  choice: { scheduledDate?: string | undefined; scheduledSlot?: string | undefined },
): Record<string, string | null> | null {
  if (!address || shippingType !== "own_delivery" || !choice.scheduledDate || !choice.scheduledSlot) return address;
  return { ...address, scheduledDate: choice.scheduledDate, scheduledSlot: choice.scheduledSlot };
}
