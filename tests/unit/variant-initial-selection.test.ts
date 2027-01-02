import { describe, expect, it } from "vitest";

import { initialSelectionForVariant } from "@/features/storefront/variant-selection";

/** R-1 — o link de uma variação no catálogo (`?variante=<id>`) abre a página com os valores dela já escolhidos. */
describe("initialSelectionForVariant", () => {
  const options = [
    { id: "tam", values: [{ id: "p" }, { id: "m" }] },
    { id: "cor", values: [{ id: "azul" }, { id: "verde" }] },
  ];
  const variants = [
    { id: "v-m-verde", optionValueIds: ["verde", "m"] },
    { id: "v-p-azul", optionValueIds: ["p", "azul"] },
  ];

  it("escolhe o valor de cada opção da variante pedida", () => {
    expect(initialSelectionForVariant(options, variants, "v-m-verde")).toEqual({ tam: "m", cor: "verde" });
  });

  it("sem parâmetro, id desconhecido (inativa, de outro produto) ou combinação incompleta: nada escolhido", () => {
    expect(initialSelectionForVariant(options, variants, null)).toEqual({});
    expect(initialSelectionForVariant(options, variants, "nao-existe")).toEqual({});
    expect(initialSelectionForVariant(options, [{ id: "meia", optionValueIds: ["m"] }], "meia")).toEqual({});
  });
});
