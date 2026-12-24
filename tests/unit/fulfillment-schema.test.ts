import { describe, expect, it } from "vitest";

import { describeFulfillmentError, describeScan } from "@/features/fulfillment/fulfillment-schema";

describe("expedição: mensagens ao atendente", () => {
  it("leitura certa mostra o andamento da variação", () => {
    expect(describeScan({ status_code: "applied", label: "Camiseta · M", allocated: 1, quantity: 2 })).toEqual({ ok: true, text: "Camiseta · M: 1 de 2" });
  });

  it("SKU errado, unidade a mais e volume fechado viram erro visível", () => {
    expect(describeScan({ status_code: "error", reason: "not_in_order", code: "CAM-XG" })).toEqual({ ok: false, text: "Código CAM-XG não pertence a este pedido. Confira o produto." });
    expect(describeScan({ status_code: "error", reason: "already_complete", label: "Caneca", quantity: 1 }).ok).toBe(false);
    expect(describeScan({ status_code: "error", reason: "package_closed" }).text).toBe("Este volume já foi fechado.");
  });

  it("leitura repetida não soma e avisa", () => {
    expect(describeScan({ status_code: "duplicate" })).toEqual({ ok: true, text: "Leitura já registrada (nada foi somado de novo)." });
  });

  it("erros do banco viram frases em português, sem vazar a mensagem técnica", () => {
    expect(describeFulfillmentError("order has packages that already left the store")).toContain("não pode ser cancelado");
    expect(describeFulfillmentError("shipping needs a packed package with tracking code")).toBe("Gere a etiqueta com o rastreio antes de despachar.");
    expect(describeFulfillmentError("relation x does not exist")).toBe("Não foi possível concluir. Tente de novo.");
  });
});
