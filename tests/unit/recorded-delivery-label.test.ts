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
