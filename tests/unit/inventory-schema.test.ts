import { describe, expect, it } from "vitest";

import { describeInventoryError, MOVEMENT_EXPLANATIONS, reserveSchema, transferSchema, writeOffSchema } from "@/features/inventory/inventory-schema";

const productId = "11111111-1111-4111-8111-111111111111";
const a = "22222222-2222-4222-8222-222222222222";
const b = "33333333-3333-4333-8333-333333333333";

describe("inventário: validação e mensagens", () => {
  it("reserva exige quantidade inteira positiva e motivo", () => {
    expect(reserveSchema.safeParse({ productId, variantId: null, quantity: "2", reason: "Cliente" }).success).toBe(true);
    expect(reserveSchema.safeParse({ productId, variantId: null, quantity: "0", reason: "Cliente" }).success).toBe(false);
    expect(reserveSchema.safeParse({ productId, variantId: null, quantity: "1.5", reason: "Cliente" }).success).toBe(false);
    expect(reserveSchema.safeParse({ productId, variantId: null, quantity: "1", reason: "  " }).success).toBe(false);
  });

  it("transferência exige origem e destino diferentes", () => {
    const same = transferSchema.safeParse({ productId, variantId: null, from: a, to: a, quantity: 3 });
    expect(same.success).toBe(false);
    expect(same.error?.issues[0]?.message).toBe("Origem e destino precisam ser diferentes.");
    expect(transferSchema.safeParse({ productId, variantId: null, from: a, to: b, quantity: 3 }).success).toBe(true);
  });

  it("baixa aceita só perda ou avaria e exige descrição", () => {
    expect(writeOffSchema.safeParse({ productId, variantId: null, locationId: a, quantity: 1, kind: "damage", note: "Caixa amassada" }).success).toBe(true);
    expect(writeOffSchema.safeParse({ productId, variantId: null, locationId: a, quantity: 1, kind: "theft", note: "x" }).success).toBe(false);
    expect(writeOffSchema.safeParse({ productId, variantId: null, locationId: a, quantity: 1, kind: "loss", note: "" }).success).toBe(false);
  });

  it("traduz erros do banco e explica todos os motivos de movimento", () => {
    expect(describeInventoryError("erp_controls_stock")).toMatch(/sistema de gestão/);
    expect(describeInventoryError("insufficient physical stock at this location")).toBe("O depósito escolhido não tem essa quantidade.");
    expect(describeInventoryError("units are reserved: release the reservation first")).toMatch(/reservada/);
    expect(describeInventoryError("qualquer outra coisa")).toBe("Não foi possível concluir. Tente de novo.");
    for (const reason of ["opening_balance", "external", "purchase_receipt", "purchase_return", "reservation", "reservation_release", "reservation_consumed", "loss", "damage", "transfer_out", "transfer_in", "count_adjustment"]) {
      expect(MOVEMENT_EXPLANATIONS[reason], reason).toBeTruthy();
    }
  });
});
