import { describe, expect, it } from "vitest";

import { buildPurchaseInfo, deliveryLine, type PurchaseInfoInput } from "@/features/storefront/purchase-info-logic";

/**
 * JON-222 ordem visual 1 — "Entrega e pagamento" na página do produto: só
 * com o que a loja cadastrou e o checkout oferece. Sem dado, sem linha.
 */
const base: PurchaseInfoInput = {
  shippingEnabled: true,
  shippingMethods: [],
  checkoutMode: "vexo",
  gatewayConnected: false,
  whatsappPhone: null,
};

describe("entrega", () => {
  it("modalidades ativas com preço e prazo, na escrita do checkout", () => {
    expect(deliveryLine({ name: "Retirada na loja", price: 0, estimatedDays: null })).toBe("Retirada na loja: grátis");
    expect(deliveryLine({ name: "Motoboy", price: 12.5, estimatedDays: 2 })).toMatch(/^Motoboy: R\$\s?12,50 · até 2 dias úteis$/);
  });

  it("no máximo 3 linhas, o resto vira contagem", () => {
    const methods = [1, 2, 3, 4, 5].map((n) => ({ name: `M${n}`, price: n, estimatedDays: null }));
    const info = buildPurchaseInfo({ ...base, shippingMethods: methods });
    expect(info.delivery?.lines).toHaveLength(3);
    expect(info.delivery?.more).toBe(2);
  });

  it("título segue as modalidades: entrega, retirada ou as duas", () => {
    const ship = { type: "flat_rate", name: "Correio", price: 10, estimatedDays: 5 };
    const pick = { type: "pickup", name: "Retirada na loja", price: 0, estimatedDays: null };
    expect(buildPurchaseInfo({ ...base, shippingMethods: [ship] }).delivery?.title).toBe("Entrega");
    expect(buildPurchaseInfo({ ...base, shippingMethods: [pick] }).delivery?.title).toBe("Retirada");
    expect(buildPurchaseInfo({ ...base, shippingMethods: [ship, pick] }).delivery?.title).toBe("Entrega ou retirada");
  });

  it("sem modalidade, ou com frete desligado: sem linha de entrega", () => {
    expect(buildPurchaseInfo(base).delivery).toBeNull();
    expect(buildPurchaseInfo({ ...base, shippingEnabled: false, shippingMethods: [{ name: "X", price: 1, estimatedDays: 1 }] }).delivery).toBeNull();
  });
});

describe("pagamento", () => {
  it("online pelo Mercado Pago quando conectado e o modo permite", () => {
    expect(buildPurchaseInfo({ ...base, gatewayConnected: true }).payment).toBe("Pagamento online pelo Mercado Pago");
  });

  it("WhatsApp: PIX, dinheiro ou cartão combinados com a loja", () => {
    expect(buildPurchaseInfo({ ...base, checkoutMode: "whatsapp", whatsappPhone: "11912345678" }).payment).toBe(
      "Pedido pelo WhatsApp, com PIX, dinheiro ou cartão combinados com a loja",
    );
  });

  it("os dois caminhos quando o modo é ambos e o Mercado Pago está conectado", () => {
    expect(buildPurchaseInfo({ ...base, checkoutMode: "both", gatewayConnected: true, whatsappPhone: "11912345678" }).payment).toBe(
      "Pagamento online pelo Mercado Pago ou pedido pelo WhatsApp, com PIX, dinheiro ou cartão combinados com a loja",
    );
  });

  it("sem forma de pagar (online sem Mercado Pago e sem WhatsApp): sem linha", () => {
    expect(buildPurchaseInfo(base).payment).toBeNull();
  });
});

describe("F-1a — entrega própria por região", () => {
  it("não mostra o preço fixo antigo: o preço e o prazo dependem do CEP", () => {
    const info = buildPurchaseInfo({
      shippingEnabled: true,
      shippingMethods: [
        { type: "own_delivery", name: "Motoboy", price: 5, estimatedDays: 3, byRegion: true },
        { type: "pickup", name: "Retirar na loja", price: 0, estimatedDays: null },
      ],
      checkoutMode: "whatsapp",
      gatewayConnected: false,
      whatsappPhone: "11912345678",
    });
    expect(info.delivery?.lines).toEqual(["Motoboy: preço e prazo pelo seu CEP", "Retirar na loja: grátis"]);
  });
});

