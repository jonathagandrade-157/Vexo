import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { businessDaysLabel, upToBusinessDays } from "@/lib/br/business-days";
import { deliveryLine } from "@/features/storefront/purchase-info-logic";

describe("prazo em dias úteis (JON-222 visual 1)", () => {
  it("singular e plural corretos", () => {
    expect(businessDaysLabel(1)).toBe("1 dia útil");
    expect(businessDaysLabel(5)).toBe("5 dias úteis");
    expect(upToBusinessDays(1)).toBe("até 1 dia útil");
    expect(upToBusinessDays(5)).toBe("até 5 dias úteis");
  });

  it("o bloco do produto usa a mesma função", () => {
    expect(deliveryLine({ name: "Motoboy", price: 10, estimatedDays: 1 })).toMatch(/até 1 dia útil$/);
  });

  it("nenhuma tela escreve mais 'dia(s)' ou 'útil(eis)'", () => {
    for (const f of [
      "components/storefront/checkout-form.tsx",
      "features/storefront/purchase-info-logic.ts",
      "app/loja/[slug]/pedido/[orderId]/page.tsx",
      "app/painel/pedidos/[id]/page.tsx",
      "components/painel/shipping-method-row.tsx",
    ]) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/dia\(s\)|útil\(eis\)/);
      expect(text, f).toMatch(/BusinessDays|businessDaysLabel/);
    }
  });
});
