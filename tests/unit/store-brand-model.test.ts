import { describe, expect, it } from "vitest";

import { monogramColors, storeHomeLabel, storeInitials, storefrontHref } from "@/features/painel/store-brand-model";

describe("marca da loja no topo do menu (F-marca)", () => {
  it("iniciais: duas palavras, uma palavra, acentos, símbolos e nome vazio", () => {
    expect(storeInitials("Casa do Café")).toBe("CD");
    expect(storeInitials("Ótica Lume")).toBe("ÓL");
    expect(storeInitials("Brechó")).toBe("BR");
    expect(storeInitials("  & Cia  Boa ")).toBe("CB");
    expect(storeInitials("   ")).toBe("?");
    expect(storeInitials("🍕 Pizza")).toBe("PI");
  });

  it("monograma: cor principal da loja com texto legível, ou neutro do tema", () => {
    const amarelo = monogramColors("#FFD400");
    expect(amarelo.background).toBe("#FFD400");
    expect(amarelo.color).not.toBe(monogramColors("#0B1F3A").color);
    expect(monogramColors(null)).toEqual({ background: "var(--surface-raised)", color: "var(--fg)" });
    expect(monogramColors("vermelho")).toEqual({ background: "var(--surface-raised)", color: "var(--fg)" });
  });

  it("nome acessível do atalho e destino de 'Ver minha loja'", () => {
    expect(storeHomeLabel("Casa do Café")).toBe("Casa do Café, início do painel");
    expect(storeHomeLabel("Casa do Café")).not.toMatch(/Only Seller/);
    expect(storefrontHref("casa do cafe")).toBe("/loja/casa%20do%20cafe");
  });
});
