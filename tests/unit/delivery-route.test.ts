import { describe, expect, it } from "vitest";

import {
  amountToCollect,
  buildDeliveryRoute,
  isPayOnDelivery,
  isRouteReady,
  routeAddressLines,
  routePhoneLabel,
  routeSlotLabel,
  routeStage,
  routeTelHref,
  routeWhatsappLink,
  routeWhatsappMessage,
  type RouteOrder,
} from "@/features/shipping/delivery-route";

const base: RouteOrder = {
  id: "o1",
  orderNumber: "VX-1",
  status: "PAID",
  customerName: "Maria da Silva",
  customerPhone: "11987654321",
  address: { zip: "13010000", street: "Rua A", number: "10", complement: "apto 2", neighborhood: "Centro", city: "Campinas", state: "SP" },
  total: 80,
  paymentStatus: "APPROVED",
  paymentChannel: "gateway",
  requestedPaymentMethod: null,
  cashChangeFor: null,
  deliveryDate: null,
  slotStart: null,
  slotEnd: null,
  deliveryOutAt: null,
  deliveryDoneAt: null,
  createdAt: "2027-01-02T10:00:00Z",
};
const o = (over: Partial<RouteOrder>): RouteOrder => ({ ...base, ...over });
const cash = (over: Partial<RouteOrder> = {}) => o({ status: "PENDING", paymentChannel: "external", paymentStatus: "EXTERNAL", requestedPaymentMethod: "cash", ...over });
// Em Brasília (UTC−3): "2027-01-03T02:30:00Z" ainda é 02/01 à noite; "2027-01-03T03:00:00Z" já é 03/01.
const doneDay = (iso: string) => new Date(new Date(iso).getTime() - 3 * 3600_000).toISOString().slice(0, 10);

describe("routeStage", () => {
  it("espera, saiu, entregue", () => {
    expect(routeStage(o({}))).toBe("waiting");
    expect(routeStage(o({ deliveryOutAt: "2027-01-02T12:00:00Z" }))).toBe("out");
    expect(routeStage(o({ deliveryOutAt: "2027-01-02T12:00:00Z", deliveryDoneAt: "2027-01-02T13:00:00Z" }))).toBe("delivered");
    expect(routeStage(o({ deliveryDoneAt: "2027-01-02T13:00:00Z" }))).toBe("delivered");
  });
});

describe("pagamento na entrega e valor a cobrar", () => {
  it("dinheiro ou cartão combinado e ainda não confirmado cobra o total", () => {
    expect(amountToCollect(cash({ total: 80 }))).toEqual({ method: "cash", amount: 80, changeFor: null, changeBack: null });
    expect(amountToCollect(cash({ requestedPaymentMethod: "card", total: 55.9 }))).toEqual({ method: "card", amount: 55.9, changeFor: null, changeBack: null });
  });
  it("dinheiro com troco: quanto levar de troco, sem erro de ponto flutuante", () => {
    expect(amountToCollect(cash({ total: 79.9, cashChangeFor: 100 }))).toEqual({ method: "cash", amount: 79.9, changeFor: 100, changeBack: 20.1 });
  });
  it("troco informado menor ou igual ao total não vira troco; cartão nunca tem troco", () => {
    expect(amountToCollect(cash({ total: 80, cashChangeFor: 80 }))?.changeBack).toBeNull();
    expect(amountToCollect(cash({ total: 80, cashChangeFor: 50 }))?.changeBack).toBeNull();
    expect(amountToCollect(cash({ requestedPaymentMethod: "card", total: 80, cashChangeFor: 100 }))?.changeBack).toBeNull();
  });
  it("nada a cobrar: pago online, Pix combinado, ou pagamento já confirmado", () => {
    expect(amountToCollect(o({}))).toBeNull();
    expect(amountToCollect(cash({ requestedPaymentMethod: "pix" }))).toBeNull();
    expect(amountToCollect(cash({ status: "PAID", paymentStatus: "APPROVED" }))).toBeNull();
    expect(isPayOnDelivery(cash({ paymentChannel: "gateway" }))).toBe(false);
  });
});

describe("quem entra na rota", () => {
  it("pago entra; pagar na entrega entra; Pix ou cartão online pendente e cancelado não", () => {
    expect(isRouteReady(o({ status: "PAID" }))).toBe(true);
    expect(isRouteReady(o({ status: "PREPARING" }))).toBe(true);
    expect(isRouteReady(o({ status: "SHIPPED" }))).toBe(true);
    expect(isRouteReady(cash())).toBe(true);
    expect(isRouteReady(o({ status: "PENDING", paymentStatus: "PENDING" }))).toBe(false);
    expect(isRouteReady(cash({ requestedPaymentMethod: "pix" }))).toBe(false);
    expect(isRouteReady(o({ status: "CANCELLED" }))).toBe(false);
  });
});

describe("buildDeliveryRoute", () => {
  const today = "2027-01-02";
  it("separa atrasadas, hoje (agendadas para hoje ou sem agendamento), próximas (só contagem), entregues hoje e aguardando pagamento", () => {
    const orders = [
      o({ id: "atrasada", deliveryDate: "2027-01-01" }),
      o({ id: "hoje-agendada", deliveryDate: "2027-01-02", slotStart: "09:00:00", slotEnd: "12:00:00" }),
      o({ id: "sem-agenda" }),
      o({ id: "amanha", deliveryDate: "2027-01-03" }),
      o({ id: "depois", deliveryDate: "2027-02-01" }),
      o({ id: "entregue-hoje", deliveryOutAt: "2027-01-02T12:00:00Z", deliveryDoneAt: "2027-01-02T15:00:00Z" }),
      o({ id: "entregue-ontem", deliveryOutAt: "2027-01-01T12:00:00Z", deliveryDoneAt: "2027-01-01T15:00:00Z" }),
      o({ id: "nao-pago", status: "PENDING", paymentStatus: "PENDING" }),
      o({ id: "cancelado", status: "CANCELLED" }),
      cash({ id: "na-porta" }),
    ];
    const r = buildDeliveryRoute(orders, today, doneDay);
    expect(r.late.map((x) => x.id)).toEqual(["atrasada"]);
    expect(r.today.map((x) => x.id).sort()).toEqual(["hoje-agendada", "na-porta", "sem-agenda"]);
    expect(r.doneToday.map((x) => x.id)).toEqual(["entregue-hoje"]);
    expect(r.upcoming).toBe(2);
    expect(r.unpaid).toBe(1);
  });
  it("o dia da entrega é o de Brasília, não o de UTC: 23h de hoje em Brasília ainda é hoje", () => {
    const late = o({ id: "23h", deliveryOutAt: "2027-01-02T20:00:00Z", deliveryDoneAt: "2027-01-03T02:30:00Z" });
    const next = o({ id: "meia-noite", deliveryOutAt: "2027-01-02T20:00:00Z", deliveryDoneAt: "2027-01-03T03:00:00Z" });
    const r = buildDeliveryRoute([late, next], today, doneDay);
    expect(r.doneToday.map((x) => x.id)).toEqual(["23h"]);
  });
  it("ordem da rota: faixa mais cedo primeiro, sem faixa no fim, empate pelo pedido mais antigo", () => {
    const orders = [
      o({ id: "sem", createdAt: "2027-01-02T08:00:00Z" }),
      o({ id: "tarde", deliveryDate: today, slotStart: "13:00:00", slotEnd: "18:00:00", createdAt: "2027-01-02T07:00:00Z" }),
      o({ id: "manha-novo", deliveryDate: today, slotStart: "09:00:00", slotEnd: "12:00:00", createdAt: "2027-01-02T09:00:00Z" }),
      o({ id: "manha-velho", deliveryDate: today, slotStart: "09:00:00", slotEnd: "12:00:00", createdAt: "2027-01-02T06:00:00Z" }),
    ];
    expect(buildDeliveryRoute(orders, today, doneDay).today.map((x) => x.id)).toEqual(["manha-velho", "manha-novo", "tarde", "sem"]);
  });
  it("atrasadas: dia mais antigo primeiro", () => {
    const orders = [o({ id: "b", deliveryDate: "2027-01-01" }), o({ id: "a", deliveryDate: "2026-12-30" })];
    expect(buildDeliveryRoute(orders, today, doneDay).late.map((x) => x.id)).toEqual(["a", "b"]);
  });
  it("entregue hoje: o mais recente primeiro; rota vazia devolve tudo zerado", () => {
    const orders = [
      o({ id: "cedo", deliveryOutAt: "2027-01-02T10:00:00Z", deliveryDoneAt: "2027-01-02T11:00:00Z" }),
      o({ id: "tarde", deliveryOutAt: "2027-01-02T12:00:00Z", deliveryDoneAt: "2027-01-02T16:00:00Z" }),
    ];
    expect(buildDeliveryRoute(orders, today, doneDay).doneToday.map((x) => x.id)).toEqual(["tarde", "cedo"]);
    expect(buildDeliveryRoute([], today, doneDay)).toEqual({ late: [], today: [], doneToday: [], upcoming: 0, unpaid: 0 });
  });
  it("entregue que foi cancelado depois não entra (cancelado nunca aparece)", () => {
    const r = buildDeliveryRoute([o({ status: "CANCELLED", deliveryDoneAt: "2027-01-02T15:00:00Z" })], today, doneDay);
    expect(r.doneToday).toEqual([]);
  });
});

describe("endereço, janela e telefone", () => {
  it("monta rua/número/complemento e bairro/cidade/UF/CEP", () => {
    expect(routeAddressLines(base.address)).toEqual({ street: "Rua A, 10 - apto 2", area: "Centro · Campinas/SP · 13010-000" });
  });
  it("aguenta campos vazios e CEP torto; sem nada, null", () => {
    expect(routeAddressLines({ street: "Rua B", number: "", neighborhood: " ", city: "Valinhos", state: "", zip: "123" })).toEqual({ street: "Rua B", area: "Valinhos" });
    expect(routeAddressLines({})).toBeNull();
    expect(routeAddressLines(null)).toBeNull();
  });
  it("janela combinada só com dia e faixa completos", () => {
    expect(routeSlotLabel({ deliveryDate: "2027-03-05", slotStart: "09:00:00", slotEnd: "12:00:00" })).toBe("sexta, 05/03/2027 · 09:00 às 12:00");
    expect(routeSlotLabel({ deliveryDate: null, slotStart: "09:00", slotEnd: "12:00" })).toBeNull();
    expect(routeSlotLabel({ deliveryDate: "2027-03-05", slotStart: null, slotEnd: "12:00" })).toBeNull();
  });
  it("telefone legível: celular, fixo, com +55; o que não der para formatar volta como veio", () => {
    expect(routePhoneLabel("11987654321")).toBe("(11) 98765-4321");
    expect(routePhoneLabel("1133334444")).toBe("(11) 3333-4444");
    expect(routePhoneLabel("+5511987654321")).toBe("(11) 98765-4321");
    expect(routePhoneLabel("12345")).toBe("12345");
    expect(routePhoneLabel("")).toBe("");
  });
  it("tel: só com número utilizável", () => {
    expect(routeTelHref("(11) 98765-4321")).toBe("tel:11987654321");
    expect(routeTelHref("+5511987654321")).toBe("tel:+5511987654321");
    expect(routeTelHref("12")).toBeNull();
    expect(routeTelHref("")).toBeNull();
  });
});

describe("aviso pelo WhatsApp (link wa.me, nunca envio)", () => {
  it("saiu para entrega: nome, pedido, janela e valor a pagar com troco", () => {
    const order = cash({ total: 79.9, cashChangeFor: 100, slotStart: "09:00:00", slotEnd: "12:00:00", deliveryDate: "2027-01-02" });
    const text = routeWhatsappMessage(order, "out");
    expect(text).toContain("Olá Maria!");
    expect(text).toContain("VX-1");
    expect(text).toContain("saiu para entrega");
    expect(text).toContain("09:00 às 12:00");
    expect(text).toMatch(/Valor a pagar na entrega: R\$\s?79,90 \(dinheiro\)/);
    expect(text).toMatch(/troco para R\$\s?100,00/);
  });
  it("pedido já pago: sem linha de cobrança; entregue: agradecimento", () => {
    expect(routeWhatsappMessage(o({}), "out")).not.toMatch(/Valor a pagar/);
    expect(routeWhatsappMessage(o({}), "delivered")).toBe("Olá Maria! Seu pedido VX-1 foi entregue. Obrigado pela compra!");
  });
  it("o link é wa.me com o telefone normalizado e a mensagem codificada; telefone inválido → sem link", () => {
    const link = routeWhatsappLink(o({}), "out")!;
    expect(link.startsWith("https://wa.me/5511987654321?text=")).toBe(true);
    expect(decodeURIComponent(link.split("?text=")[1]!)).toBe(routeWhatsappMessage(o({}), "out"));
    expect(routeWhatsappLink(o({ customerPhone: "123" }), "out")).toBeNull();
    expect(routeWhatsappLink(o({ customerPhone: "" }), "delivered")).toBeNull();
  });
});
