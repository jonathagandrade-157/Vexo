import { describe, expect, it } from "vitest";

import { describeOption, ownDeliveryNoticeText, ownDeliveryTimeLabel, sortByPrice } from "@/features/shipping/options-view";
import type { ShippingQuoteOption } from "@/lib/shipping/provider";

const days = (n: number) => (n === 1 ? "1 dia útil" : `${n} dias úteis`);
const own = (over: Partial<ShippingQuoteOption> = {}): ShippingQuoteOption => ({ id: "o1", name: "Motoboy", price: 8, estimatedDays: 1, type: "own_delivery", zoneName: "Centro", free: false, missingForFree: null, ...over });

describe("prazo da entrega própria", () => {
  it.each([[0, "hoje"], [1, "amanhã"], [2, "em 2 dias"], [10, "em 10 dias"], [-1, "hoje"]])("%i → %s", (n, label) => expect(ownDeliveryTimeLabel(n)).toBe(label));
});

describe("describeOption", () => {
  it("entrega própria: nome, prazo e zona, preço", () => {
    expect(describeOption(own(), days)).toEqual({ title: "Motoboy", detail: "amanhã · Centro", priceLabel: expect.stringMatching(/^R\$\s?8,00$/), highlightFree: false, hint: null });
  });

  it("frete grátis atingido: preço 'Grátis' e destaque", () => {
    const v = describeOption(own({ price: 0, free: true }), days);
    expect(v.priceLabel).toBe("Grátis");
    expect(v.highlightFree).toBe(true);
    expect(v.hint).toBeNull();
  });

  it("frete grátis ainda não atingido: mostra quanto falta", () => {
    expect(describeOption(own({ missingForFree: 49.9 }), days).hint).toMatch(/^Faltam R\$\s?49,90 para frete grátis$/);
    expect(describeOption(own({ missingForFree: 0 }), days).hint).toBeNull();
  });

  it("sem prazo ou sem zona, só o que existe", () => {
    expect(describeOption(own({ estimatedDays: null }), days).detail).toBe("Centro");
    expect(describeOption(own({ zoneName: null }), days).detail).toBe("amanhã");
    expect(describeOption(own({ estimatedDays: null, zoneName: "  " }), days).detail).toBeNull();
  });

  it("entrega própria com prazo 0 é 'hoje' (não some por ser falso)", () => {
    expect(describeOption(own({ estimatedDays: 0 }), days).detail).toBe("hoje · Centro");
  });

  it("retirada e outras modalidades mantêm a descrição de sempre", () => {
    expect(describeOption({ id: "p", name: "Retirar na loja", price: 0, estimatedDays: null, type: "pickup" }, days)).toMatchObject({ detail: "Retirada em: endereço da loja", priceLabel: "Grátis" });
    expect(describeOption({ id: "m", name: "PAC", price: 25.5, estimatedDays: 5, type: "melhor_envio" }, days)).toMatchObject({ detail: "Até 5 dias úteis", highlightFree: false });
  });
});

describe("linha neutra da entrega própria", () => {
  it("fora da área e abaixo do mínimo", () => {
    expect(ownDeliveryNoticeText({ kind: "out_of_area" })).toBe("Entrega própria não atende este CEP");
    expect(ownDeliveryNoticeText({ kind: "below_minimum", minOrder: 50 })).toMatch(/^Entrega própria a partir de R\$\s?50,00 em produtos$/);
  });
});

describe("sortByPrice", () => {
  it("mais barata primeiro, empate na ordem da loja, sem mexer na lista original", () => {
    const list = [{ id: "a", price: 20 }, { id: "b", price: 0 }, { id: "c", price: 20 }, { id: "d", price: 8 }];
    expect(sortByPrice(list).map((o) => o.id)).toEqual(["b", "d", "a", "c"]);
    expect(list.map((o) => o.id)).toEqual(["a", "b", "c", "d"]);
  });
});
