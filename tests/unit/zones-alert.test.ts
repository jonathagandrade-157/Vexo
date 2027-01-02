import { describe, expect, it } from "vitest";

import { zonesAlertFor } from "@/features/shipping/zones-alert";

const base = { ownDeliveryActive: true, tableAvailable: true, featureEnabled: true, activeZones: 0 };

describe("zonesAlertFor", () => {
  it("entrega própria ativa, regra aplicada e nenhuma zona: pede a zona", () => expect(zonesAlertFor(base)).toBe("needs_zone"));
  it("com ao menos uma zona ativa: nada", () => expect(zonesAlertFor({ ...base, activeZones: 1 })).toBe("none"));
  it("modalidade desligada: nada, em qualquer estado", () => {
    expect(zonesAlertFor({ ...base, ownDeliveryActive: false })).toBe("none");
    expect(zonesAlertFor({ ...base, ownDeliveryActive: false, tableAvailable: false })).toBe("none");
  });
  it("regra ainda não aplicada no banco: só avisa que vem aí", () => expect(zonesAlertFor({ ...base, tableAvailable: false, featureEnabled: false })).toBe("coming"));
  it("plano sem o recurso: nada (vale o preço fixo de antes)", () => expect(zonesAlertFor({ ...base, featureEnabled: false })).toBe("none"));
});
