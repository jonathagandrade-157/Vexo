import { describe, expect, it } from "vitest";

import { describeRouteError } from "@/features/shipping/delivery-route-errors";

describe("describeRouteError", () => {
  it.each([
    ["not allowed", "42501", /não tem permissão/],
    ["function not found", "PGRST202", /ainda não estão disponíveis/],
    ["feature disabled", undefined, /não estão no plano/],
    ["order not found for this store", "P0002", /não encontrado/],
    ["not an own delivery order", undefined, /não é de entrega própria/],
    ["order cancelled", undefined, /cancelado/],
    ["order not ready to leave", undefined, /pagamento deste pedido ainda não foi confirmado/],
    ["already delivered", undefined, /já foi entregue/],
    ["not out for delivery", undefined, /Marque primeiro que o pedido saiu/],
    ["payment not confirmed", undefined, /confirme o recebimento/],
  ])("%s → mensagem em português", (message, code, expected) => {
    expect(describeRouteError(message, code)).toMatch(expected);
  });
  it("erro desconhecido ou vazio: mensagem genérica, nunca o texto técnico", () => {
    expect(describeRouteError("deadlock detected")).toBe("Não foi possível atualizar a entrega. Tente novamente.");
    expect(describeRouteError(undefined)).toBe("Não foi possível atualizar a entrega. Tente novamente.");
  });
});
