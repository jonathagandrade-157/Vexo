import { describe, expect, it } from "vitest";

import { affectedStoresText, categoryLabel, toggleConfirmCopy } from "@/features/commercial/matrix-view";

describe("matriz plano × recurso: textos", () => {
  it("diz quantas lojas sentem a mudança, no singular e no plural", () => {
    expect(affectedStoresText(0)).toBe("Nenhuma loja usa este plano hoje.");
    expect(affectedStoresText(1)).toBe("Isto afeta 1 loja deste plano.");
    expect(affectedStoresText(12)).toBe("Isto afeta 12 lojas deste plano.");
  });

  it("retirar avisa que os dados não são apagados e que fica na auditoria", () => {
    const copy = toggleConfirmCopy({ planName: "Pro", featureName: "Domínio próprio", enable: false, stores: 3 });
    expect(copy.title).toBe('Retirar "Domínio próprio" do plano Pro?');
    expect(copy.description).toContain("Isto afeta 3 lojas deste plano.");
    expect(copy.description).toContain("não são apagados");
    expect(copy.description).toContain("auditoria");
    expect(copy.confirmLabel).toBe("Retirar");
  });

  it("liberar usa o verbo certo", () => {
    const copy = toggleConfirmCopy({ planName: "Básico", featureName: "Cupons", enable: true, stores: 1 });
    expect(copy.title).toBe('Liberar "Cupons" no plano Básico?');
    expect(copy.confirmLabel).toBe("Liberar");
  });

  it("categoria vazia vira Outros; categoria desconhecida mostra o próprio nome", () => {
    expect(categoryLabel(null)).toBe("Outros");
    expect(categoryLabel("xyz")).toBe("xyz");
  });
});
