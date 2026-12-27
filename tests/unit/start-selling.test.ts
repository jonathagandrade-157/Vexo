import { describe, expect, it } from "vitest";

import { startSellingStep } from "@/features/painel/start-selling";

const base = { hasOrders: false as boolean | null, tenantStatus: "active", anyProduct: true, activeProducts: 3 as number | null };

describe("Comece a vender (JON-222 visual 5, parte D)", () => {
  it("com produto ativo: divulgar o link", () => {
    expect(startSellingStep(base)).toBe("share");
  });

  it("só rascunho ou pausado: publicar, nunca 'já estão na loja'", () => {
    expect(startSellingStep({ ...base, activeProducts: 0 })).toBe("publish");
  });

  it("sem produto: cadastrar o primeiro", () => {
    expect(startSellingStep({ ...base, anyProduct: false, activeProducts: 0 })).toBe("create");
  });

  it("loja com pedido, contagem desconhecida ou suspensa: sem o bloco", () => {
    expect(startSellingStep({ ...base, hasOrders: true })).toBeNull();
    expect(startSellingStep({ ...base, hasOrders: null })).toBeNull();
    expect(startSellingStep({ ...base, tenantStatus: "suspended" })).toBeNull();
  });

  it("contagem de ativos que falhou, com produtos: não afirma nada", () => {
    expect(startSellingStep({ ...base, activeProducts: null })).toBeNull();
  });
});
