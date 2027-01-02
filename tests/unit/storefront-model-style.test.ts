import { describe, expect, it } from "vitest";

import { STOREFRONT_TEMPLATES } from "@/features/settings/appearance-schema";
import {
  buildTechSheet,
  cartStyleFor,
  isColorOption,
  isSizeOption,
  optionStyleFor,
  optionUsesSwatches,
  parseProductDetails,
  recommendTemplate,
  swatchColorFor,
  usesSecondPhoto,
} from "@/features/storefront/templates/model-style";

describe("recomendação de modelo pelo segmento da loja", () => {
  it("roupas → fashion, eletrônicos → tecnologia, beleza → beleza, casa e outros → commerce", () => {
    expect(recommendTemplate("apparel").template).toBe("fashion");
    expect(recommendTemplate("electronics").template).toBe("tecnologia");
    expect(recommendTemplate("beauty").template).toBe("beleza");
    expect(recommendTemplate("home").template).toBe("commerce");
    expect(recommendTemplate("other").template).toBe("commerce");
  });

  it("sem segmento, vazio ou valor estranho cai em commerce, sem quebrar", () => {
    for (const value of [null, undefined, "", "restaurant", "__proto__", "constructor"]) {
      expect(recommendTemplate(value).template).toBe("commerce");
    }
  });

  it("toda recomendação é um modelo que existe e explica o motivo", () => {
    for (const segment of ["apparel", "electronics", "beauty", "home", "other"]) {
      const { template, reason } = recommendTemplate(segment);
      expect(STOREFRONT_TEMPLATES).toContain(template);
      expect(reason.length).toBeGreaterThan(20);
    }
  });
});

describe("segunda foto e estilo das opções por modelo", () => {
  it("só moda e editorial pedem a segunda foto", () => {
    const withPhoto = STOREFRONT_TEMPLATES.filter((template) => usesSecondPhoto(template));
    expect(withPhoto).toEqual(["editorial", "fashion"]);
    expect(usesSecondPhoto(null)).toBe(false);
  });

  it("tamanho em destaque na moda e no editorial; amostras no commerce e na beleza", () => {
    expect(optionStyleFor("fashion")).toBe("size-emphasis");
    expect(optionStyleFor("editorial")).toBe("size-emphasis");
    expect(optionStyleFor("commerce")).toBe("swatch");
    expect(optionStyleFor("beleza")).toBe("swatch");
    expect(optionStyleFor("tecnologia")).toBe("default");
    expect(optionStyleFor("desconhecido")).toBe("default");
  });

  it("reconhece opção de tamanho e de cor pelo nome", () => {
    expect(isSizeOption("Tamanho")).toBe(true);
    expect(isSizeOption(" tamanho ")).toBe(true);
    expect(isSizeOption("Número")).toBe(true);
    expect(isSizeOption("Material")).toBe(false);
    expect(isColorOption("Cor")).toBe(true);
    expect(isColorOption("Tom")).toBe(true);
    expect(isColorOption("Capacidade")).toBe(false);
  });
});

describe("amostras de cor", () => {
  it("entende nome de cor com ou sem acento e maiúsculas; desconhecida não ganha cor", () => {
    expect(swatchColorFor("Preto")).toBe("#111111");
    expect(swatchColorFor("  LILÁS ")).toBe(swatchColorFor("lilas"));
    expect(swatchColorFor("Azul Petróleo")).toBeNull();
    expect(swatchColorFor("")).toBeNull();
  });

  it("só vira amostra quando a opção é de cor e todas as cores são conhecidas", () => {
    expect(optionUsesSwatches("Cor", ["Preto", "Branco", "Azul"])).toBe(true);
    expect(optionUsesSwatches("Cor", ["Preto", "Azul Petróleo"])).toBe(false);
    expect(optionUsesSwatches("Tamanho", ["Preto"])).toBe(false);
    expect(optionUsesSwatches("Cor", [])).toBe(false);
  });
});

describe("ficha técnica a partir da descrição e das opções", () => {
  const description = [
    "Notebook leve para o dia a dia.",
    "Processador: Intel Core i5",
    "Memória: 16 GB",
    "Garantia: 12 meses com a loja",
    "Medidas: 32 x 22 x 1,8 cm",
    "Veja mais em https://exemplo.test/produto",
    "Site: https://exemplo.test",
    "Uma frase longa demais para ser um rótulo de ficha técnica que não tem dois pontos no começo: sim",
  ].join("\n");

  it("extrai só linhas Rótulo: valor, com garantia e medidas separadas", () => {
    const details = parseProductDetails(description);
    expect(details.specs.map((spec) => spec.label)).toEqual(["Processador", "Memória", "Garantia", "Medidas"]);
    expect(details.warranty).toBe("12 meses com a loja");
    expect(details.measures).toBe("32 x 22 x 1,8 cm");
  });

  it("sem descrição ou sem linhas no formato não inventa nada", () => {
    expect(parseProductDetails(null)).toEqual({ specs: [], warranty: null, measures: null });
    expect(parseProductDetails("Só um texto corrido, sem rótulos.")).toEqual({ specs: [], warranty: null, measures: null });
  });

  it("limita a 12 linhas e ignora rótulo com endereço", () => {
    const many = Array.from({ length: 20 }, (_, i) => `Item ${i + 1}: valor ${i + 1}`).join("\n");
    expect(parseProductDetails(many).specs).toHaveLength(12);
    expect(parseProductDetails("http://x.test: valor").specs).toHaveLength(0);
  });

  it("a ficha junta opções e linhas; rótulo repetido aparece uma vez, com a opção ganhando", () => {
    const details = parseProductDetails("Cor: Só na descrição\nMemória: 16 GB");
    const sheet = buildTechSheet([{ name: "Cor", values: ["Preto", "Prata"] }, { name: "Vazia", values: [] }], details);
    expect(sheet).toEqual([
      { label: "Cor", value: "Preto, Prata" },
      { label: "Memória", value: "16 GB" },
    ]);
  });
});

describe("estilo do carrinho por modelo", () => {
  it("todos os 8 modelos têm estilo e o desconhecido cai no padrão", () => {
    for (const template of STOREFRONT_TEMPLATES) {
      expect(cartStyleFor(template).list.length).toBeGreaterThan(0);
    }
    expect(cartStyleFor("nao-existe")).toEqual(cartStyleFor("commerce"));
  });

  it("moda e editorial têm foto em pé (3:4) e quadrada de cantos retos; tecnologia é mais densa", () => {
    expect(cartStyleFor("fashion").thumbSize).toBe("h-24 w-[4.5rem]");
    expect(cartStyleFor("fashion").thumb).toBe("rounded-none");
    expect(cartStyleFor("editorial").thumbSize).toBe("h-20 w-16");
    expect(cartStyleFor("tecnologia").thumbSize).toBe("h-14 w-14");
  });
});

import { buildHighlights, highlightsFor, showsTechSheet } from "@/features/storefront/templates/model-style";

describe("destaques logo abaixo do preço", () => {
  const details = parseProductDetails("Garantia: 12 meses\nMedidas: 30 x 20 cm");

  it("tecnologia mostra pagamento e garantia; moda e commerce, medidas; os demais, nada", () => {
    expect(highlightsFor("tecnologia")).toEqual(["payment", "warranty"]);
    expect(highlightsFor("fashion")).toEqual(["measures"]);
    expect(highlightsFor("commerce")).toEqual(["measures"]);
    expect(highlightsFor("mercado")).toEqual([]);
  });

  it("só aparece o que tem dado: garantia vem da descrição, pagamento da configuração da loja", () => {
    expect(buildHighlights("tecnologia", details, "Pix, cartão ou dinheiro")).toEqual([
      { key: "payment", label: "Pagamento", value: "Pix, cartão ou dinheiro" },
      { key: "warranty", label: "Garantia", value: "12 meses" },
    ]);
    expect(buildHighlights("tecnologia", parseProductDetails("Texto sem rótulos"), null)).toEqual([]);
    expect(buildHighlights("fashion", details, "Pix")).toEqual([{ key: "measures", label: "Medidas", value: "30 x 20 cm" }]);
  });

  it("ficha técnica só na tecnologia", () => {
    expect(showsTechSheet("tecnologia")).toBe(true);
    expect(showsTechSheet("commerce")).toBe(false);
    expect(showsTechSheet(null)).toBe(false);
  });
});
