import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/commercial/tenant-plan", () => ({ getTenantCommercialContext: vi.fn(), hasFeature: (context: { features: Set<string> }, key: string) => context.features.has(key) }));

import { customDomainDeniedMessage, evaluateCustomDomainAccess } from "@/features/settings/domain-plan";

const WITH = new Set(["custom_domain", "coupons"]);
const WITHOUT = new Set(["coupons"]);

describe("evaluateCustomDomainAccess (recurso do plano E assinatura paga ativa)", () => {
  it("plano com o recurso e assinatura ativa → liberado", () => {
    expect(evaluateCustomDomainAccess({ status: "ACTIVE", features: WITH })).toEqual({ allowed: true });
  });

  it("trial nunca libera, mesmo com o recurso no plano", () => {
    expect(evaluateCustomDomainAccess({ status: "TRIALING", features: WITH })).toEqual({ allowed: false, reason: "trial" });
  });

  it("plano sem o recurso → negado, pago ou não (o MASTER desliga e some)", () => {
    expect(evaluateCustomDomainAccess({ status: "ACTIVE", features: WITHOUT })).toEqual({ allowed: false, reason: "not_in_plan" });
    expect(evaluateCustomDomainAccess({ status: "TRIALING", features: WITHOUT })).toEqual({ allowed: false, reason: "not_in_plan" });
  });

  it("assinatura suspensa, vencida ou cancelada, ou status desconhecido → negado (fail-closed)", () => {
    for (const status of ["SUSPENDED", "EXPIRED", "CANCELLED", "", "qualquer"]) {
      expect(evaluateCustomDomainAccess({ status, features: WITH })).toEqual({ allowed: false, reason: "inactive" });
    }
  });

  it("sem nenhum recurso → negado", () => {
    expect(evaluateCustomDomainAccess({ status: "ACTIVE", features: new Set() })).toEqual({ allowed: false, reason: "not_in_plan" });
  });

  it("cada motivo tem um texto próprio e sem jargão", () => {
    expect(customDomainDeniedMessage("not_in_plan")).toMatch(/plano não inclui/);
    expect(customDomainDeniedMessage("trial")).toMatch(/após a assinatura/);
    expect(customDomainDeniedMessage("inactive")).toMatch(/não está ativa/);
  });
});
