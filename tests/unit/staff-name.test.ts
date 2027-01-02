import { describe, expect, it } from "vitest";

import { customerFacingStaffName, STAFF_NAME_FALLBACK } from "@/features/pos/staff-name";

/** JON-267 — papel que vai ao cliente nunca mostra e-mail da equipe. */
describe("customerFacingStaffName", () => {
  it("mostra só o primeiro nome", () => {
    expect(customerFacingStaffName("Maria Souza")).toBe("Maria");
    expect(customerFacingStaffName("  Ana   Paula  Lima ")).toBe("Ana");
    expect(customerFacingStaffName("Beto")).toBe("Beto");
  });

  it("sem nome, usa o texto genérico da loja", () => {
    for (const empty of [null, undefined, "", "   "]) expect(customerFacingStaffName(empty)).toBe(STAFF_NAME_FALLBACK);
  });

  it("nunca devolve e-mail, nem o já gravado nas vendas antigas", () => {
    for (const value of ["operador@example.test", "  Operador@Example.test ", "maria.souza@example.test", "Maria <maria@example.test>", "maria@example.test Souza"]) {
      const shown = customerFacingStaffName(value);
      expect(shown, value).toBe(STAFF_NAME_FALLBACK);
      expect(shown).not.toContain("@");
    }
  });

  it("não vaza o resto do nome nem o sobrenome", () => {
    expect(customerFacingStaffName("Maria Souza")).not.toContain("Souza");
  });
});
