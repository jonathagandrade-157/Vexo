import { resolveCheckoutAvailability } from "@/features/checkout/checkout-availability";
import { formatPrice } from "@/features/products/format-price";
import type { CheckoutMode } from "@/features/settings/checkout-schema";
import { REQUESTED_PAYMENT_METHOD_LABELS, REQUESTED_PAYMENT_METHODS } from "@/lib/whatsapp/message";
import { upToBusinessDays } from "@/lib/br/business-days";

/**
 * JON-222 ordem visual 1 — "como recebo e como pago", junto do botão de
 * comprar. Só com o que a loja já cadastrou e o checkout já oferece:
 * - entrega: as modalidades ativas de `shipping_methods` (as mesmas do
 *   frete fixo no checkout), com preço e prazo como o checkout escreve;
 * - pagamento: `resolveCheckoutAvailability`, a mesma função do checkout
 *   (online pelo Mercado Pago e/ou pedido pelo WhatsApp com PIX, dinheiro
 *   ou cartão).
 * Nada inventado: sem modalidade cadastrada (ou frete desligado), sem
 * linha de entrega; sem forma de pagar, sem linha de pagamento. Frete por
 * transportadora (Melhor Envio) só é cotado com CEP e carrinho, então não
 * é prometido aqui. Não há política de troca cadastrada no VEXO, então
 * não há linha de troca.
 */

export const MAX_DELIVERY_LINES = 3;

export interface PurchaseShippingMethod {
  /** `shipping_methods.type`: só `pickup` muda o título ("Retirada"). */
  type?: string;
  name: string;
  price: number;
  estimatedDays: number | null;
  /** F-1a — entrega própria por região: o preço depende do CEP, então a linha não mostra o preço fixo antigo. */
  byRegion?: boolean;
}

export interface PurchaseInfoInput {
  shippingEnabled: boolean;
  shippingMethods: PurchaseShippingMethod[];
  checkoutMode: CheckoutMode;
  gatewayConnected: boolean;
  whatsappPhone: string | null;
}

export type DeliveryTitle = "Entrega" | "Retirada" | "Entrega ou retirada";

export interface PurchaseInfo {
  /** `null` = não mostrar a linha de entrega. */
  delivery: { title: DeliveryTitle; lines: string[]; more: number } | null;
  /** `null` = não mostrar a linha de pagamento. */
  payment: string | null;
}

export function deliveryLine(method: PurchaseShippingMethod): string {
  if (method.byRegion) return `${method.name}: preço e prazo pelo seu CEP`;
  const price = method.price === 0 ? "grátis" : formatPrice(method.price);
  const days = method.estimatedDays ? ` · ${upToBusinessDays(method.estimatedDays)}` : "";
  return `${method.name}: ${price}${days}`;
}

// Mesmos rótulos do checkout pelo WhatsApp; no meio da frase, só "PIX" fica em maiúsculas.
const WHATSAPP_METHODS = REQUESTED_PAYMENT_METHODS.map((m) => (m === "pix" ? REQUESTED_PAYMENT_METHOD_LABELS[m] : REQUESTED_PAYMENT_METHOD_LABELS[m].toLowerCase()));
const WHATSAPP_METHODS_TEXT = `${WHATSAPP_METHODS.slice(0, -1).join(", ")} ou ${WHATSAPP_METHODS.at(-1)}`;

export function buildPurchaseInfo(input: PurchaseInfoInput): PurchaseInfo {
  const methods = input.shippingEnabled ? input.shippingMethods : [];
  const pickups = methods.filter((m) => m.type === "pickup").length;
  const title: DeliveryTitle = pickups === 0 ? "Entrega" : pickups === methods.length ? "Retirada" : "Entrega ou retirada";
  const delivery =
    methods.length > 0
      ? { title, lines: methods.slice(0, MAX_DELIVERY_LINES).map(deliveryLine), more: Math.max(0, methods.length - MAX_DELIVERY_LINES) }
      : null;

  const { onlineAllowed, whatsappAllowed } = resolveCheckoutAvailability(input.checkoutMode, input.gatewayConnected, input.whatsappPhone);
  const online = "Pagamento online pelo Mercado Pago";
  const whatsapp = `pedido pelo WhatsApp, com ${WHATSAPP_METHODS_TEXT} combinados com a loja`;
  const payment =
    onlineAllowed && whatsappAllowed
      ? `${online} ou ${whatsapp}`
      : onlineAllowed
        ? online
        : whatsappAllowed
          ? whatsapp.charAt(0).toUpperCase() + whatsapp.slice(1)
          : null;

  return { delivery, payment };
}
