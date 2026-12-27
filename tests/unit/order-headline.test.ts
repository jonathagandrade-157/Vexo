/**
 * JON-222 visual 5, parte A (revisão): o topo da página do pedido segue o
 * estado real. Enviado, pronto para retirada e entregue não dizem "Pedido
 * recebido!"; cancelado não agradece; confirmado não usa o balão de conversa.
 */
import { describe, expect, it } from "vitest";

import { buildOrderHeadline, PAID_AFTER_CANCEL_COPY, type OrderHeadlineInput } from "@/features/orders/order-headline";

const headline = (input: Partial<OrderHeadlineInput>) =>
  buildOrderHeadline({ status: "PENDING", paymentStatus: "PENDING", orderSource: "vexo_checkout", latestStep: "received", ...input });

describe("topo da página do pedido", () => {
  it("WhatsApp à espera da loja: pede a mensagem (bloco próprio da página)", () => {
    expect(headline({ orderSource: "whatsapp", paymentStatus: "EXTERNAL" })).toEqual({ icon: "chat", title: "Pedido criado com sucesso!", thanks: true, message: null });
  });

  it("WhatsApp confirmado: sem balão de conversa, diz que a loja confirmou", () => {
    expect(headline({ orderSource: "whatsapp", paymentStatus: "APPROVED", status: "PAID", latestStep: "paid" })).toEqual({
      icon: "check_circle",
      title: "Pedido recebido!",
      thanks: true,
      message: "Pagamento confirmado pela loja.",
    });
  });

  it.each([
    ["preparing", "Pedido em preparação", "inventory_2"],
    ["shipped", "Pedido enviado", "local_shipping"],
    ["ready", "Pronto para retirada", "storefront"],
    ["delivered", "Pedido entregue", "task_alt"],
    ["picked_up", "Pedido retirado", "task_alt"],
  ] as const)("etapa %s: título próprio", (latestStep, title, icon) => {
    const result = headline({ paymentStatus: "APPROVED", status: "PREPARING", latestStep });
    expect(result).toMatchObject({ title, icon, thanks: true });
    expect(result.title).not.toBe("Pedido recebido!");
    expect(result.message).not.toContain("sendo preparado");
  });

  it("cancelado: sem agradecimento", () => {
    expect(headline({ status: "CANCELLED", paymentStatus: "CANCELLED" })).toEqual({
      icon: "cancel",
      title: "Pedido cancelado",
      thanks: false,
      message: "Este pedido foi cancelado. Fale com a loja se tiver alguma dúvida.",
    });
  });

  it("pago depois do cancelamento fala da devolução, no WhatsApp e online", () => {
    for (const orderSource of ["whatsapp", "vexo_checkout"] as const) {
      expect(headline({ orderSource, status: "CANCELLED", paymentStatus: "APPROVED", latestStep: "paid" })).toMatchObject({ title: "Pedido cancelado", thanks: false, message: PAID_AFTER_CANCEL_COPY });
    }
  });

  it("reembolsado: sem agradecimento, diz que o valor voltou", () => {
    expect(headline({ status: "PAID", paymentStatus: "REFUNDED", latestStep: "refunded" })).toMatchObject({ title: "Pagamento reembolsado", thanks: false });
    expect(headline({ status: "CANCELLED", paymentStatus: "REFUNDED" }).message).toBe("Este pedido foi cancelado e o valor foi reembolsado.");
  });

  it("online sem pagamento aprovado: deixa a página mostrar o bloco do pagamento", () => {
    expect(headline({ paymentStatus: "PENDING" }).message).toBeNull();
    expect(headline({ paymentStatus: "REJECTED" }).message).toBeNull();
  });
});
