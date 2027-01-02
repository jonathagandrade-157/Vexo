import { recordedDeliveryLabel, recordedScheduleLabel, recordedShippingDisplay, type RecordedDeliverySchedule } from "@/lib/orders/recorded-shipping";

/**
 * Fase D2-B (revisão final). Vocabulário de forma de pagamento do fluxo
 * WhatsApp definido aqui (não em `features/checkout/*`) para manter a
 * direção de dependência correta: `lib/` nunca importa de `features/`. O
 * schema Zod (`features/checkout/whatsapp-schema.ts`) importa estes
 * valores daqui, não o contrário.
 *
 * Exatamente 3 opções, seleção obrigatória — sem "combinar com a
 * loja"/"outro"/texto livre (decisão explícita desta revisão). PIX e
 * Cartão nunca são processados pela VEXO nesta fase; Dinheiro pode
 * carregar um valor de troco, também nunca processado — tudo aqui é
 * informativo, só para compor a mensagem enviada ao lojista.
 */
export const REQUESTED_PAYMENT_METHODS = ["pix", "cash", "card"] as const;
export type RequestedPaymentMethod = (typeof REQUESTED_PAYMENT_METHODS)[number];

export const REQUESTED_PAYMENT_METHOD_LABELS: Record<RequestedPaymentMethod, string> = {
  pix: "PIX",
  cash: "Dinheiro",
  card: "Cartão",
};

const REQUESTED_PAYMENT_METHOD_EMOJI: Record<RequestedPaymentMethod, string> = {
  pix: "💠",
  cash: "💵",
  card: "💳",
};

export interface WhatsappOrderItem {
  productName: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

export interface WhatsappOrderAddress {
  zip: string;
  street: string;
  number: string;
  complement: string | null;
  neighborhood: string;
  city: string;
  state: string;
}

/**
 * D3.1 (correção) — `orders.shipping_address` pode ser `NULL` quando a
 * modalidade é retirada na loja. Uma união discriminada (em vez de
 * `shippingAddress: WhatsappOrderAddress | null` solto) obriga quem monta
 * este objeto a decidir explicitamente qual dos dois casos está montando
 * — nunca um "endereço nulo" ambíguo que só se sabe tratar por
 * convenção. `storeAddress` pode ser `null` mesmo em pickup (loja ainda
 * não configurou o próprio endereço em Configurações) — a mensagem nunca
 * inventa um endereço, só omite a linha quando não há dado.
 */
export type WhatsappOrderDelivery =
  | { kind: "address"; address: WhatsappOrderAddress }
  | { kind: "pickup"; storeAddress: WhatsappOrderAddress | null };

export interface WhatsappOrderData {
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  items: WhatsappOrderItem[];
  subtotal: number;
  shippingTotal: number;
  /** Modalidade gravada no pedido (`orders.shipping_method`); nula = loja sem frete no checkout, entrega a combinar. */
  shippingMethod: string | null;
  /** F-1a — zona da entrega própria atendida; quando há, a mensagem traz "Modalidade: Motoboy · Centro". */
  shippingZone?: string | null;
  /** F-1b — dia e faixa da entrega agendada (aparece na mensagem ao lojista). */
  deliverySchedule?: RecordedDeliverySchedule | null;
  total: number;
  /** JON-222 Vendas 1 — desconto do cupom gravado no pedido (nunca do navegador). Ausente = 0. */
  discountTotal?: number;
  couponCode?: string | null;
  /** Frete que o cupom de frete grátis dispensou (o frete cobrado já é 0). */
  couponShippingDiscount?: number;
  delivery: WhatsappOrderDelivery;
  requestedPaymentMethod: RequestedPaymentMethod;
  /**
   * Só relevante quando requestedPaymentMethod='cash'. `null` = cliente
   * paga o valor exato, sem troco (nunca confundir com "não informado" —
   * o formulário sempre obriga a escolha "Precisa de troco? Não/Sim", ver
   * whatsapp-schema.ts). Nunca lido do navegador aqui — sempre a mesma
   * leitura de `orders.cash_change_for` já validada no servidor no
   * momento da criação do pedido.
   */
  cashChangeFor: number | null;
}

function formatBRL(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function buildPaymentSection(order: WhatsappOrderData): string {
  const emoji = REQUESTED_PAYMENT_METHOD_EMOJI[order.requestedPaymentMethod];
  const label = REQUESTED_PAYMENT_METHOD_LABELS[order.requestedPaymentMethod];
  const lines = [`${emoji} PAGAMENTO`, label];

  if (order.requestedPaymentMethod === "cash") {
    if (order.cashChangeFor === null) {
      lines.push("Sem necessidade de troco.");
    } else {
      lines.push("", `💰 Troco para: ${formatBRL(order.cashChangeFor)}`, `💵 Troco necessário: ${formatBRL(order.cashChangeFor - order.total)}`);
    }
  }

  if (order.requestedPaymentMethod === "pix") {
    lines.push("", "📎 Comprovante do PIX será enviado nesta conversa.", "", "Por favor, confira o pagamento antes de confirmar o pedido.");
  }

  return lines.join("\n");
}

function formatAddressLines(address: WhatsappOrderAddress): string {
  return [
    `${address.street}, ${address.number}${address.complement ? ` — ${address.complement}` : ""}`,
    address.neighborhood,
    `${address.city} - ${address.state}`,
    `CEP ${address.zip.replace(/(\d{5})(\d{3})/, "$1-$2")}`,
  ].join("\n");
}

/**
 * D3.1 (correção) — retirada na loja nunca tem endereço do cliente; o
 * bloco "🚚 ENTREGA" mostra "Retirada na loja" e, quando disponível, o
 * endereço da loja (nunca inventado quando ausente).
 */
function formatDeliveryLines(delivery: WhatsappOrderDelivery): string {
  if (delivery.kind === "pickup") {
    return delivery.storeAddress ? `Retirada na loja\n${formatAddressLines(delivery.storeAddress)}` : "Retirada na loja";
  }
  return formatAddressLines(delivery.address);
}

function couponLines(order: WhatsappOrderData): string[] {
  const discount = order.discountTotal ?? 0;
  if (discount <= 0) return [];
  return [`Desconto${order.couponCode ? ` (cupom ${order.couponCode})` : ""}: −${formatBRL(discount)}`];
}

/**
 * Função pura — recebe só dados já resolvidos no servidor
 * (`features/checkout/whatsapp-link.ts`, a partir de `orders`/
 * `order_items` reais via service_role). Nunca lê request/formData; nunca
 * aceita preço/subtotal/total/troco de fora — quem monta o objeto de
 * entrada é sempre uma leitura fresca do banco, nunca o navegador.
 */
export function buildOrderWhatsappMessage(order: WhatsappOrderData): string {
  const productLines = order.items
    .map((item) => `${item.quantity}x ${item.productName} — ${formatBRL(item.subtotal)}`)
    .join("\n");

  const addressLines = formatDeliveryLines(order.delivery);
  // Quem envia é o cliente, para a loja: "A combinar com a loja".
  const shipping = recordedShippingDisplay(order, "buyer", formatBRL);

  return [
    "🛍️ NOVO PEDIDO",
    "",
    `Pedido #${order.orderNumber}`,
    "",
    "👤 CLIENTE",
    order.customerName,
    "",
    "📱 Telefone",
    order.customerPhone,
    "",
    "🛒 PRODUTOS",
    "",
    productLines,
    "",
    `Subtotal: ${formatBRL(order.subtotal)}`,
    ...couponLines(order),
    `Entrega: ${shipping.shippingText}${(order.couponShippingDiscount ?? 0) > 0 && order.couponCode ? ` (cupom ${order.couponCode})` : ""}`,
    ...(order.shippingZone ? [`Modalidade: ${recordedDeliveryLabel(order.shippingMethod, order.shippingZone) ?? ""}`] : []),
    ...(recordedScheduleLabel(order.deliverySchedule) ? [`Entrega agendada: ${recordedScheduleLabel(order.deliverySchedule)}`] : []),
    "",
    `💰 ${shipping.totalLabel.toUpperCase()}: ${formatBRL(order.total)}`,
    "",
    "🚚 ENTREGA",
    "",
    addressLines,
    "",
    buildPaymentSection(order),
  ].join("\n");
}
