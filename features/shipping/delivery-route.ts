import { formatPrice } from "@/features/products/format-price";
import { recordedScheduleLabel } from "@/lib/orders/recorded-shipping";
import { buildWhatsappLink } from "@/lib/whatsapp/link";
import { normalizeBrazilianPhone } from "@/lib/whatsapp/phone";

/**
 * F-1c — entregas do dia da entrega própria. Puro: recebe os pedidos já lidos e devolve a rota do dia, sem I/O.
 *
 * Nada aqui inventa dado: o valor a cobrar só existe quando o pagamento foi combinado para a entrega e ainda não foi confirmado;
 * o aviso ao cliente é um link `wa.me` que o lojista abre (nunca um envio automático); "hoje" é o dia em Brasília.
 */
export interface RouteAddress {
  zip?: string | null;
  street?: string | null;
  number?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
}

export interface RouteOrder {
  id: string;
  orderNumber: string;
  status: string;
  customerName: string;
  customerPhone: string;
  address: RouteAddress | null;
  total: number;
  paymentStatus: string;
  paymentChannel: string;
  requestedPaymentMethod: string | null;
  cashChangeFor: number | null;
  /** "YYYY-MM-DD" do agendamento (rascunho F-1b); null sem agendamento. */
  deliveryDate: string | null;
  slotStart: string | null;
  slotEnd: string | null;
  /** ISO (timestamptz) de quando saiu / foi entregue; null enquanto não aconteceu. */
  deliveryOutAt: string | null;
  deliveryDoneAt: string | null;
  createdAt: string;
}

export type RouteStage = "waiting" | "out" | "delivered";

/** waiting = ainda na loja; out = saiu para entrega; delivered = entregue. */
export function routeStage(order: Pick<RouteOrder, "deliveryOutAt" | "deliveryDoneAt">): RouteStage {
  if (order.deliveryDoneAt) return "delivered";
  return order.deliveryOutAt ? "out" : "waiting";
}

/** Pagamento combinado para a entrega (dinheiro ou cartão) e ainda não confirmado: o motoboy cobra na porta. */
export function isPayOnDelivery(order: Pick<RouteOrder, "paymentChannel" | "paymentStatus" | "requestedPaymentMethod">): boolean {
  return order.paymentChannel === "external" && order.paymentStatus === "EXTERNAL" && (order.requestedPaymentMethod === "cash" || order.requestedPaymentMethod === "card");
}

export interface AmountToCollect {
  method: "cash" | "card";
  amount: number;
  /** Dinheiro: com quanto o cliente vai pagar (para levar troco); null = sem troco. */
  changeFor: number | null;
  /** Troco que o entregador precisa levar; null = sem troco ou sem valor informado. */
  changeBack: number | null;
}

/** O que cobrar na porta. null quando não há nada a cobrar (pago online, Pix combinado, ou já confirmado). */
export function amountToCollect(order: RouteOrder): AmountToCollect | null {
  if (!isPayOnDelivery(order)) return null;
  const method = order.requestedPaymentMethod as "cash" | "card";
  const changeFor = method === "cash" && order.cashChangeFor !== null && order.cashChangeFor > order.total ? order.cashChangeFor : null;
  return { method, amount: order.total, changeFor, changeBack: changeFor === null ? null : Math.round((changeFor - order.total) * 100) / 100 };
}

/** Pedido que pode entrar na rota: pago, ou combinado para pagar na entrega. Pix/cartão online pendente espera o pagamento. */
export function isRouteReady(order: Pick<RouteOrder, "status" | "paymentChannel" | "paymentStatus" | "requestedPaymentMethod">): boolean {
  if (order.status === "CANCELLED") return false;
  if (order.status === "PENDING") return isPayOnDelivery(order);
  return true;
}

export interface DeliveryRoute {
  /** Agendados para dias anteriores e ainda não entregues. */
  late: RouteOrder[];
  /** Agendados para hoje, ou sem agendamento (a loja decide o dia), ainda não entregues. */
  today: RouteOrder[];
  /** Entregues hoje. */
  doneToday: RouteOrder[];
  /** Agendados para depois de hoje: só a contagem (não entram na rota de hoje). */
  upcoming: number;
  /** Aguardando pagamento: não entram na rota. */
  unpaid: number;
}

const slotOrder = (o: RouteOrder) => o.slotStart ?? "99:99";

/** Ordem da rota: faixa de horário mais cedo primeiro; sem faixa no fim; empate pelo pedido mais antigo. */
function byRoute(a: RouteOrder, b: RouteOrder): number {
  const byDate = (a.deliveryDate ?? "9999-99-99").localeCompare(b.deliveryDate ?? "9999-99-99");
  if (byDate !== 0) return byDate;
  const bySlot = slotOrder(a).localeCompare(slotOrder(b));
  if (bySlot !== 0) return bySlot;
  return a.createdAt.localeCompare(b.createdAt);
}

/**
 * Monta a rota do dia. `today` = "YYYY-MM-DD" de Brasília; `doneDay(iso)` devolve o dia de Brasília de um instante (para
 * saber o que foi entregue hoje), injetado para manter este módulo sem relógio nem fuso próprios.
 */
export function buildDeliveryRoute(orders: RouteOrder[], today: string, doneDay: (iso: string) => string): DeliveryRoute {
  const route: DeliveryRoute = { late: [], today: [], doneToday: [], upcoming: 0, unpaid: 0 };
  for (const o of orders) {
    if (o.status === "CANCELLED") continue;
    if (o.deliveryDoneAt) {
      if (doneDay(o.deliveryDoneAt) === today) route.doneToday.push(o);
      continue;
    }
    if (!isRouteReady(o)) {
      route.unpaid += 1;
      continue;
    }
    if (o.deliveryDate && o.deliveryDate > today) route.upcoming += 1;
    else if (o.deliveryDate && o.deliveryDate < today) route.late.push(o);
    else route.today.push(o);
  }
  route.late.sort(byRoute);
  route.today.sort(byRoute);
  route.doneToday.sort((a, b) => (b.deliveryDoneAt ?? "").localeCompare(a.deliveryDoneAt ?? ""));
  return route;
}

/** "Rua A, 10 - apto 2 · Centro · Campinas/SP · 13010-000". Sem endereço (não deveria acontecer em entrega própria): null. */
export function routeAddressLines(address: RouteAddress | null): { street: string; area: string } | null {
  if (!address) return null;
  const clean = (v: string | null | undefined) => v?.trim() || "";
  const streetParts = [clean(address.street), clean(address.number)].filter(Boolean).join(", ");
  const street = [streetParts, clean(address.complement)].filter(Boolean).join(" - ");
  const cityState = [clean(address.city), clean(address.state)].filter(Boolean).join("/");
  const zip = clean(address.zip).replace(/\D/g, "");
  const zipText = zip.length === 8 ? `${zip.slice(0, 5)}-${zip.slice(5)}` : "";
  const area = [clean(address.neighborhood), cityState, zipText].filter(Boolean).join(" · ");
  if (!street && !area) return null;
  return { street, area };
}

/** "quinta, 05/03/2027 · 09:00 às 12:00"; null sem agendamento. */
export function routeSlotLabel(order: Pick<RouteOrder, "deliveryDate" | "slotStart" | "slotEnd">): string | null {
  if (!order.deliveryDate || !order.slotStart || !order.slotEnd) return null;
  return recordedScheduleLabel({ date: order.deliveryDate, start: order.slotStart, end: order.slotEnd });
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name.trim();

/** Mensagem do aviso. Só texto: o link `wa.me` é aberto pelo lojista, que revê e envia. */
export function routeWhatsappMessage(order: RouteOrder, stage: "out" | "delivered"): string {
  const name = firstName(order.customerName);
  if (stage === "delivered") return `Olá ${name}! Seu pedido ${order.orderNumber} foi entregue. Obrigado pela compra!`;
  const lines = [`Olá ${name}! Seu pedido ${order.orderNumber} saiu para entrega.`];
  const slot = order.slotStart && order.slotEnd ? `${order.slotStart.slice(0, 5)} às ${order.slotEnd.slice(0, 5)}` : null;
  if (slot) lines.push(`Janela combinada: ${slot}.`);
  const collect = amountToCollect(order);
  if (collect) {
    lines.push(`Valor a pagar na entrega: ${formatPrice(collect.amount)} (${collect.method === "cash" ? "dinheiro" : "cartão"}).`);
    if (collect.changeBack !== null) lines.push(`Levaremos troco para ${formatPrice(collect.changeFor ?? 0)}.`);
  }
  return lines.join(" ");
}

/** Link `wa.me` para avisar o cliente; null sem telefone válido. Nunca envia nada. */
export function routeWhatsappLink(order: RouteOrder, stage: "out" | "delivered"): string | null {
  const phone = normalizeBrazilianPhone(order.customerPhone);
  return phone ? buildWhatsappLink(phone, routeWhatsappMessage(order, stage)) : null;
}

/** Telefone só com dígitos, para `tel:`; null se vazio. */
export function routeTelHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, "");
  return digits.replace(/\D/g, "").length >= 8 ? `tel:${digits}` : null;
}

/** "(11) 98765-4321" para 10 ou 11 dígitos (com ou sem +55); qualquer outra coisa volta como veio. */
export function routePhoneLabel(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const national = digits.length >= 12 && digits.startsWith("55") ? digits.slice(2) : digits;
  if (national.length === 11) return `(${national.slice(0, 2)}) ${national.slice(2, 7)}-${national.slice(7)}`;
  if (national.length === 10) return `(${national.slice(0, 2)}) ${national.slice(2, 6)}-${national.slice(6)}`;
  return phone;
}
