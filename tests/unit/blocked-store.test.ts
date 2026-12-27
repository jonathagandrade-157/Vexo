import { describe, expect, it } from "vitest";

import { supportEmail } from "@/components/painel/blocked-store";

describe("tela de loja bloqueada: contato só quando configurado", () => {
  it("sem VEXO_SUPPORT_EMAIL, sem contato", () => {
    expect(supportEmail(undefined)).toBeNull();
    expect(supportEmail("  ")).toBeNull();
  });

  it("valor que não é e-mail não vira link", () => {
    expect(supportEmail("suporte")).toBeNull();
    expect(supportEmail("javascript:alert(1)")).toBeNull();
  });

  it("e-mail válido aparece", () => {
    expect(supportEmail(" ajuda@example.test ")).toBe("ajuda@example.test");
  });
});
