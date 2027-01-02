import { describe, expect, it } from "vitest";

import { recordedDeliveryLabel } from "@/lib/orders/recorded-shipping";

describe("recordedDeliveryLabel", () => {
  it("modalidade e zona", () => expect(recordedDeliveryLabel("Motoboy", "Centro")).toBe("Motoboy · Centro"));
  it("sem zona, só a modalidade (retirada, Melhor Envio, entrega própria antiga)", () => {
    expect(recordedDeliveryLabel("Retirar na loja", null)).toBe("Retirar na loja");
    expect(recordedDeliveryLabel("PAC", undefined)).toBe("PAC");
    expect(recordedDeliveryLabel("PAC", "  ")).toBe("PAC");
  });
  it("sem modalidade gravada, nada (a tela usa 'a combinar')", () => {
    expect(recordedDeliveryLabel(null, "Centro")).toBeNull();
    expect(recordedDeliveryLabel("  ", "Centro")).toBeNull();
  });
});

import { recordedScheduleLabel } from "@/lib/orders/recorded-shipping";
import { buildOrderWhatsappMessage, type WhatsappOrderData } from "@/lib/whatsapp/message";
import { buildOrderConfirmationEmail } from "@/lib/email/templates/order-confirmation";
import type { OrderConfirmation } from "@/features/checkout/order-confirmation";

describe("recordedScheduleLabel (F-1b)", () => {
  it("dia da semana, data e faixa, igual em todas as telas", () => {
    expect(recordedScheduleLabel({ date: "2027-03-05", start: "09:00", end: "12:00" })).toBe("sexta, 05/03/2027 · 09:00 às 12:00");
  });
  it("aceita a hora como o banco devolve (com segundos)", () => {
    expect(recordedScheduleLabel({ date: "2027-03-06", start: "13:00:00", end: "18:00:00" })).toBe("sábado, 06/03/2027 · 13:00 às 18:00");
  });
  it("sem agendamento ou com dado torto, nada a mostrar", () => {
    expect(recordedScheduleLabel(null)).toBeNull();
    expect(recordedScheduleLabel(undefined)).toBeNull();
    expect(recordedScheduleLabel({ date: "05/03/2027", start: "09:00", end: "12:00" })).toBeNull();
    expect(recordedScheduleLabel({ date: "2027-03-05", start: "", end: "12:00" })).toBeNull();
  });
});

const SCHEDULE = { date: "2027-03-05", slotId: "manha", start: "09:00:00", end: "12:00:00" };
const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

describe("agendamento na mensagem do WhatsApp e no e-mail (F-1b)", () => {
  const wa: WhatsappOrderData = {
    orderNumber: "1001",
    customerName: "Maria",
    customerPhone: "11999999999",
    items: [{ productName: "Camiseta", quantity: 1, unitPrice: 50, subtotal: 50 }],
    subtotal: 50,
    shippingTotal: 8,
    shippingMethod: "Motoboy",
    total: 58,
    delivery: { kind: "address", address: { ...ADDRESS, complement: null } },
    requestedPaymentMethod: null,
    cashChangeFor: null,
  } as unknown as WhatsappOrderData;

  it("mensagem do WhatsApp traz a linha de entrega agendada só quando há agendamento", () => {
    const text = buildOrderWhatsappMessage({ ...wa, deliverySchedule: { date: SCHEDULE.date, start: SCHEDULE.start, end: SCHEDULE.end } });
    expect(text).toContain("Entrega agendada: sexta, 05/03/2027 · 09:00 às 12:00");
    expect(buildOrderWhatsappMessage(wa)).not.toContain("Entrega agendada");
  });

  it("e-mail do comprador traz o dia e a faixa junto do endereço, e nada quando não agendou", () => {
    const order = {
      orderNumber: "1001", status: "confirmed", paymentStatus: "PENDING", orderSource: "vexo_checkout", requestedPaymentMethod: null, cashChangeFor: null,
      customerName: "Maria", shippingAddress: ADDRESS, shippingMethod: "Motoboy", shippingProvider: "own_delivery", shippingEstimatedDays: null,
      subtotal: 50, shippingTotal: 8, discountTotal: 0, total: 58, createdAt: "2027-03-01T12:00:00Z", items: [],
    } as unknown as OrderConfirmation;
    const withSchedule = buildOrderConfirmationEmail({ ...order, deliverySchedule: SCHEDULE }, { storeName: "Loja", orderUrl: "https://example.com/p" });
    expect(withSchedule.html).toContain("Entrega agendada: sexta, 05/03/2027 · 09:00 às 12:00");
    expect(buildOrderConfirmationEmail(order, { storeName: "Loja", orderUrl: "https://example.com/p" }).html).not.toContain("Entrega agendada");
  });
});
