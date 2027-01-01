import { describe, expect, it } from "vitest";

import { safeDisplayName, senderAddress, storeSender } from "@/lib/email/sender";

describe("remetente com o nome da loja (F-marca)", () => {
  it("extrai só o endereço", () => {
    expect(senderAddress('Only Seller <pedidos@x.test>')).toBe("pedidos@x.test");
    expect(senderAddress('"VEXO" <pedidos@x.test>')).toBe("pedidos@x.test");
    expect(senderAddress("pedidos@x.test")).toBe("pedidos@x.test");
  });

  it("monta o nome da loja com o endereço da plataforma", () => {
    expect(storeSender("Only Seller <pedidos@x.test>", "Casa do Café")).toBe('"Casa do Café" <pedidos@x.test>');
  });

  it("não deixa o nome da loja quebrar o cabeçalho", () => {
    expect(safeDisplayName('Loja "Boa"\r\nBcc: a@b.c <x>')).toBe("Loja Boa Bcc: a b.c x");
    expect(storeSender("a@x.test", 'Loja\r\nBcc: invasor@x.test')).not.toMatch(/[\r\n]/);
    expect(safeDisplayName("a".repeat(200))).toHaveLength(64);
  });

  it("nome vazio mantém o remetente original", () => {
    expect(storeSender("Plataforma <a@x.test>", '  "" ')).toBe("Plataforma <a@x.test>");
  });
});
