/** JON-222 "Meus pedidos": a mesma regra de loja na página e nas ações. */
import { describe, expect, it } from "vitest";

import { buyerOrdersTenant } from "@/features/buyer-orders/store";
import type { PublicTenant } from "@/features/storefront/resolve-tenant";

const tenant = { id: "t1", slug: "loja", name: "Loja" } as PublicTenant;

describe("buyerOrdersTenant", () => {
  it("aceita loja pronta e loja bloqueada por cobrança", () => {
    expect(buyerOrdersTenant({ status: "ready", tenant })).toBe(tenant);
    expect(buyerOrdersTenant({ status: "billing_blocked", tenant })).toBe(tenant);
  });

  it("recusa loja inexistente ou sem configuração", () => {
    expect(buyerOrdersTenant({ status: "not_found" })).toBeNull();
    expect(buyerOrdersTenant({ status: "not_configured", name: "Loja" })).toBeNull();
  });
});
