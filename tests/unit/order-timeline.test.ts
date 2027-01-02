import { describe, expect, it } from "vitest";

import { buildOrderTimeline, type OrderTimelineInput, type TimelinePackageInput } from "@/features/orders/order-timeline";

const base: OrderTimelineInput = {
  createdAt: "2026-12-20T13:00:00Z",
  status: "PENDING",
  paymentStatus: "PENDING",
  orderSource: "vexo_checkout",
  pickup: false,
  paidAt: null,
  refundedAt: null,
  statusChanges: [],
  packages: [],
};

const pkg = (fields: Partial<TimelinePackageInput>): TimelinePackageInput => ({
  number: 1,
  method: "shipping",
  status: "picking",
  carrier: null,
  trackingCode: null,
  pickupCode: null,
  packedAt: null,
  shippedAt: null,
  deliveredAt: null,
  ...fields,
});

const view = (input: Partial<OrderTimelineInput>) => buildOrderTimeline({ ...base, ...input });
const states = (input: Partial<OrderTimelineInput>) => view(input).steps.map((step) => `${step.key}:${step.state}${step.latest ? "*" : ""}`);

describe("linha do tempo do pedido", () => {
  it("recém-criado: só o recebimento aconteceu, as demais etapas aparecem a seguir", () => {
    expect(states({})).toEqual(["received:done*", "paid:upcoming", "preparing:upcoming", "shipped:upcoming", "delivered:upcoming"]);
    expect(view({}).steps[0]!.at).toBe(base.createdAt);
    expect(view({}).packages).toEqual([]);
  });

  it("pago pelo gateway: data do pagamento vem de payments.paid_at", () => {
    const timeline = view({ status: "PAID", paymentStatus: "APPROVED", paidAt: "2026-12-20T13:05:00Z" });
    expect(timeline.steps[1]).toMatchObject({ key: "paid", label: "Pagamento aprovado", state: "done", latest: true, at: "2026-12-20T13:05:00Z" });
  });

  it("WhatsApp: o pagamento é confirmado pela loja, com a data da mudança de status", () => {
    const timeline = view({ orderSource: "whatsapp", paymentStatus: "APPROVED", status: "PAID", statusChanges: [{ status: "PAID", at: "2026-12-21T10:00:00Z" }] });
    expect(timeline.steps[1]).toMatchObject({ label: "Pagamento confirmado pela loja", state: "done", at: "2026-12-21T10:00:00Z" });
  });

  it("enviado com rastreio: data do volume, transportadora e código para copiar", () => {
    const timeline = view({
      status: "SHIPPED",
      paymentStatus: "APPROVED",
      packages: [pkg({ status: "shipped", carrier: "Correios", trackingCode: "BR123456789", shippedAt: "2026-12-22T09:00:00Z" })],
    });
    expect(states({ status: "SHIPPED", paymentStatus: "APPROVED" })).toContain("shipped:done*");
    expect(timeline.steps.find((step) => step.key === "shipped")).toMatchObject({ state: "done", latest: true, at: "2026-12-22T09:00:00Z" });
    expect(timeline.packages).toEqual([
      { number: 1, total: 1, method: "shipping", label: "Enviado", carrier: "Correios", trackingCode: "BR123456789", pickupCode: null, at: "2026-12-22T09:00:00Z" },
    ]);
  });

  it("dois volumes, um enviado e outro em separação: enviado com o detalhe e um cartão por volume", () => {
    const timeline = view({
      status: "PREPARING",
      paymentStatus: "APPROVED",
      packages: [
        pkg({ number: 1, status: "shipped", carrier: "Correios", trackingCode: "BR1", shippedAt: "2026-12-22T09:00:00Z" }),
        pkg({ number: 2, status: "picking" }),
      ],
    });
    expect(timeline.steps.find((step) => step.key === "shipped")).toMatchObject({ state: "done", detail: "1 de 2 volumes enviados" });
    expect(timeline.steps.find((step) => step.key === "delivered")).toMatchObject({ state: "upcoming", detail: null });
    expect(timeline.packages.map((item) => `${item.number}/${item.total} ${item.label} ${item.trackingCode ?? "-"}`)).toEqual(["1/2 Enviado BR1", "2/2 Em separação -"]);
  });

  it("um de dois volumes entregue: entregue segue a caminho, com quantos já chegaram", () => {
    const timeline = view({
      status: "SHIPPED",
      paymentStatus: "APPROVED",
      packages: [
        pkg({ number: 1, status: "delivered", trackingCode: "BR1", shippedAt: "2026-12-22T09:00:00Z", deliveredAt: "2026-12-24T15:00:00Z" }),
        pkg({ number: 2, status: "shipped", trackingCode: "BR2", shippedAt: "2026-12-23T09:00:00Z" }),
      ],
    });
    expect(timeline.steps.find((step) => step.key === "delivered")).toMatchObject({ state: "upcoming", at: null, detail: "1 de 2 volumes entregues" });
    expect(timeline.steps.find((step) => step.key === "shipped")).toMatchObject({ latest: true, at: "2026-12-22T09:00:00Z" });
  });

  it("todos os volumes entregues: entregue com a data do último", () => {
    const timeline = view({
      status: "SHIPPED",
      paymentStatus: "APPROVED",
      packages: [
        pkg({ number: 1, status: "delivered", deliveredAt: "2026-12-24T15:00:00Z" }),
        pkg({ number: 2, status: "delivered", deliveredAt: "2026-12-25T11:00:00Z" }),
      ],
    });
    expect(timeline.steps.at(-1)).toMatchObject({ key: "delivered", state: "done", latest: true, at: "2026-12-25T11:00:00Z", detail: null });
  });

  it("retirada na loja: separando, pronto para retirada e retirado", () => {
    expect(states({ pickup: true })).toEqual(["received:done*", "paid:upcoming", "preparing:upcoming", "ready:upcoming", "picked_up:upcoming"]);
    const ready = view({
      pickup: true,
      status: "PAID",
      paymentStatus: "APPROVED",
      packages: [pkg({ method: "pickup", status: "ready_for_pickup", pickupCode: "123456", packedAt: "2026-12-22T12:00:00Z" })],
    });
    expect(ready.steps.find((step) => step.key === "ready")).toMatchObject({ label: "Pronto para retirada", state: "done", latest: true, at: "2026-12-22T12:00:00Z" });
    // Pronto para retirada: o cartão mostra o código que a loja confere.
    expect(ready.packages).toEqual([{ number: 1, total: 1, method: "pickup", label: "Pronto para retirada", carrier: null, trackingCode: null, pickupCode: "123456", at: "2026-12-22T12:00:00Z" }]);
    const done = view({
      pickup: true,
      status: "DELIVERED",
      paymentStatus: "APPROVED",
      packages: [pkg({ method: "pickup", status: "delivered", pickupCode: "123456", packedAt: "2026-12-22T12:00:00Z", deliveredAt: "2026-12-22T17:30:00Z" })],
    });
    expect(done.steps.at(-1)).toMatchObject({ key: "picked_up", label: "Retirado", state: "done", latest: true, at: "2026-12-22T17:30:00Z" });
    // Já retirado: o código não aparece mais.
    expect(done.packages).toEqual([]);
  });

  it("cancelado antes do pagamento: recebido e cancelado, sem etapas futuras", () => {
    const timeline = view({ status: "CANCELLED", paymentStatus: "CANCELLED", statusChanges: [{ status: "CANCELLED", at: "2026-12-20T15:00:00Z" }] });
    expect(timeline.steps.map((step) => `${step.key}:${step.state}${step.latest ? "*" : ""}`)).toEqual(["received:done", "cancelled:stopped*"]);
    expect(timeline.steps.at(-1)!.at).toBe("2026-12-20T15:00:00Z");
  });

  it("cancelado em preparação: mostra até onde chegou antes de cancelar", () => {
    const timeline = view({
      status: "CANCELLED",
      paymentStatus: "APPROVED",
      paidAt: "2026-12-20T13:05:00Z",
      statusChanges: [
        { status: "PAID", at: "2026-12-20T13:05:00Z" },
        { status: "PREPARING", at: "2026-12-20T14:00:00Z" },
        { status: "CANCELLED", at: "2026-12-20T16:00:00Z" },
      ],
    });
    expect(timeline.steps.map((step) => step.key)).toEqual(["received", "paid", "preparing", "cancelled"]);
  });

  it("reembolsado: a linha termina no reembolso, com a data registrada", () => {
    const timeline = view({
      status: "CANCELLED",
      paymentStatus: "REFUNDED",
      paidAt: "2026-12-20T13:05:00Z",
      refundedAt: "2026-12-21T09:00:00Z",
      statusChanges: [{ status: "CANCELLED", at: "2026-12-21T08:59:00Z" }],
    });
    expect(timeline.steps.map((step) => `${step.key}:${step.state}${step.latest ? "*" : ""}`)).toEqual(["received:done", "paid:done", "cancelled:stopped", "refunded:stopped*"]);
    expect(timeline.steps.at(-1)!.at).toBe("2026-12-21T09:00:00Z");
  });

  it("volume cancelado na expedição não conta nem aparece", () => {
    const timeline = view({
      status: "SHIPPED",
      paymentStatus: "APPROVED",
      packages: [pkg({ number: 1, status: "cancelled" }), pkg({ number: 2, status: "shipped", trackingCode: "BR2", shippedAt: "2026-12-22T09:00:00Z" })],
    });
    expect(timeline.packages).toHaveLength(1);
    expect(timeline.packages[0]).toMatchObject({ number: 2, total: 1 });
    expect(timeline.steps.find((step) => step.key === "shipped")!.detail).toBeNull();
  });

  it("pagamento só aparece feito com pagamento aprovado ou reembolsado, nunca pelo nível do pedido", () => {
    expect(states({ status: "PREPARING", paymentStatus: "PENDING", statusChanges: [{ status: "PREPARING", at: "2026-12-21T10:00:00Z" }] })).toEqual([
      "received:done",
      "paid:upcoming",
      "preparing:done*",
      "shipped:upcoming",
      "delivered:upcoming",
    ]);
    expect(view({ status: "PAID", paymentStatus: "PENDING" }).steps.find((step) => step.key === "paid")!.state).toBe("upcoming");
  });

  it("pago depois do cancelamento: o pagamento vem depois de \"Pedido cancelado\", na ordem das datas", () => {
    const timeline = view({
      status: "CANCELLED",
      paymentStatus: "APPROVED",
      paidAt: "2026-12-21T11:00:00Z",
      statusChanges: [{ status: "CANCELLED", at: "2026-12-21T10:00:00Z" }],
    });
    expect(timeline.steps.map((step) => `${step.key}:${step.state}${step.latest ? "*" : ""}`)).toEqual(["received:done", "cancelled:stopped", "paid:done*"]);
    expect(timeline.steps.at(-1)).toMatchObject({ label: "Pagamento recebido depois do cancelamento", at: "2026-12-21T11:00:00Z" });
    expect(timeline.cancelledPayment).toBe("after_cancel");
  });

  it("datas comparadas como instante, não como texto (fuso diferente)", () => {
    // 07:30-03:00 = 10:30Z, depois do cancelamento às 10:00Z; como texto, "07:30" viria antes.
    const timeline = view({
      status: "CANCELLED",
      paymentStatus: "APPROVED",
      paidAt: "2026-12-21T07:30:00-03:00",
      statusChanges: [{ status: "CANCELLED", at: "2026-12-21T10:00:00Z" }],
    });
    expect(timeline.cancelledPayment).toBe("after_cancel");
  });

  it("cancelado com pagamento sem data: não afirma a ordem", () => {
    const timeline = view({
      orderSource: "whatsapp",
      status: "CANCELLED",
      paymentStatus: "APPROVED",
      statusChanges: [{ status: "CANCELLED", at: "2026-12-21T10:00:00Z" }],
    });
    expect(timeline.steps.map((step) => step.key)).toEqual(["received", "cancelled", "paid"]);
    expect(timeline.steps.at(-1)!.label).toBe("Pagamento consta como aprovado");
    expect(timeline.steps.map((step) => step.label).join(" ")).not.toContain("depois do cancelamento");
    expect(timeline.cancelledPayment).toBe("unknown");
  });

  it("pago e depois cancelado: o pagamento fica antes do cancelamento", () => {
    const keys = view({
      status: "CANCELLED",
      paymentStatus: "APPROVED",
      paidAt: "2026-12-21T09:00:00Z",
      statusChanges: [
        { status: "PAID", at: "2026-12-21T09:00:00Z" },
        { status: "CANCELLED", at: "2026-12-21T10:00:00Z" },
      ],
    });
    expect(keys.steps.map((step) => step.key)).toEqual(["received", "paid", "cancelled"]);
    expect(keys.cancelledPayment).toBe("before_cancel");
  });

  it("volumes de envio e de retirada no mesmo pedido: as etapas contam só os do tipo de entrega do pedido", () => {
    const timeline = view({
      pickup: true,
      status: "PREPARING",
      paymentStatus: "APPROVED",
      packages: [
        pkg({ number: 1, method: "shipping", status: "shipped", trackingCode: "BR1", shippedAt: "2026-12-22T09:00:00Z" }),
        pkg({ number: 2, method: "pickup", status: "ready_for_pickup", pickupCode: "482913", packedAt: "2026-12-22T10:00:00Z" }),
        pkg({ number: 3, method: "pickup", status: "picking" }),
      ],
    });
    const ready = timeline.steps.find((step) => step.key === "ready")!;
    expect(ready).toMatchObject({ state: "done", detail: "1 de 2 volumes prontos", at: "2026-12-22T10:00:00Z" });
    expect(timeline.steps.find((step) => step.key === "shipped")).toBeUndefined();
  });
});
