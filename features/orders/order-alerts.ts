import { PAID_AFTER_CANCEL_ALERT } from "./paid-after-cancel";

/** Valor do parâmetro `alerta`: pagamento combinado com a loja (WhatsApp) que ela ainda não confirmou. */
export const AWAITING_STORE_PAYMENT_ALERT = "confirmar-pagamento";

/**
 * Valor do parâmetro `alerta`: pedido pago a preparar. Pago e com o pagamento
 * aprovado: um reembolso muda só `payment_status` (o pedido segue PAID), e
 * pedido reembolsado não pode aparecer como "pago para preparar".
 */
export const READY_TO_PREPARE_ALERT = "preparar";

export const ORDER_ALERTS = [PAID_AFTER_CANCEL_ALERT, AWAITING_STORE_PAYMENT_ALERT, READY_TO_PREPARE_ALERT] as const;
export type OrderAlert = (typeof ORDER_ALERTS)[number];

export function parseOrderAlert(value: string | undefined): OrderAlert | undefined {
  return (ORDER_ALERTS as readonly string[]).includes(value ?? "") ? (value as OrderAlert) : undefined;
}
