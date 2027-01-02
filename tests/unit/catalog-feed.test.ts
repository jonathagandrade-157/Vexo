import { describe, expect, it } from "vitest";

import {
  buildFeedItems,
  escapeXml,
  FEED_MAX_PAGES,
  FEED_PAGE_SIZE,
  feedPageCount,
  formatFeedPrice,
  normalizeGtin,
  parseFeedPage,
  renderFeedXml,
  type FeedProductRow,
} from "@/features/catalog-feed/feed";

const options = {
  storeBaseUrl: "https://exemplo.test/loja/minha-loja",
  imageUrl: (path: string) => `https://cdn.test/${path}`,
  optionValueLabels: new Map([["v-p", "P"], ["v-azul", "Azul"]]),
};

function product(overrides: Partial<FeedProductRow> = {}): FeedProductRow {
  return {
    id: "p1",
    name: "Camiseta",
    slug: "camiseta",
    description: "Algodão.",
    price: 99.9,
    promotional_price: null,
    sku: null,
    barcode: null,
    main_image: "a.jpg",
    categoryName: "Roupas",
    inventory: [],
    variants: [],
    hasOptions: false,
    imagePaths: ["a.jpg", "b.jpg"],
    ...overrides,
  };
}

describe("escapeXml", () => {
  it("escapa os cinco reservados e tira caracteres que o XML 1.0 não aceita", () => {
    expect(escapeXml(`Tom & Jerry <b>"um" 'dois'</b>`)).toBe("Tom &amp; Jerry &lt;b&gt;&quot;um&quot; &apos;dois&apos;&lt;/b&gt;");
    expect(escapeXml("a\u0000b\u0008c\u000Bd")).toBe("abcd");
    expect(escapeXml("acentuação ç ã — emoji 😀")).toBe("acentuação ç ã — emoji 😀");
  });
});

describe("preço, GTIN e paginação", () => {
  it("formata em BRL com duas casas e ponto", () => {
    expect(formatFeedPrice(99.9)).toBe("99.90 BRL");
    expect(formatFeedPrice(10)).toBe("10.00 BRL");
    expect(formatFeedPrice(0.1 + 0.2)).toBe("0.30 BRL");
  });
  it("aceita GTIN de 8, 12, 13 e 14 dígitos e ignora o resto", () => {
    expect(normalizeGtin("7891234567895")).toBe("7891234567895");
    expect(normalizeGtin("789 1234-567895")).toBe("7891234567895");
    expect(normalizeGtin("12345670")).toBe("12345670");
    expect(normalizeGtin("123456789")).toBeNull();
    expect(normalizeGtin("ABC1234567890")).toBeNull();
    expect(normalizeGtin(null)).toBeNull();
  });
  it("lê a página com teto e valor padrão", () => {
    expect(parseFeedPage(null)).toBe(1);
    expect(parseFeedPage("3")).toBe(3);
    expect(parseFeedPage("0")).toBe(1);
    expect(parseFeedPage("-2")).toBe(1);
    expect(parseFeedPage("1e3")).toBe(1);
    expect(parseFeedPage(String(FEED_MAX_PAGES + 1))).toBe(1);
    expect(feedPageCount(0)).toBe(1);
    expect(feedPageCount(FEED_PAGE_SIZE)).toBe(1);
    expect(feedPageCount(FEED_PAGE_SIZE + 1)).toBe(2);
    expect(feedPageCount(10_000_000)).toBe(FEED_MAX_PAGES);
  });
});

describe("buildFeedItems", () => {
  it("produto simples: campos obrigatórios do Google, sem marca, sem dado interno", () => {
    const { items, skipped } = buildFeedItems([product({ sku: "CAM-1", barcode: "7891234567895" })], options);
    expect(skipped).toEqual([]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: "p1",
      itemGroupId: null,
      title: "Camiseta",
      description: "Algodão.",
      link: "https://exemplo.test/loja/minha-loja/produto/camiseta",
      imageLink: "https://cdn.test/a.jpg",
      additionalImageLinks: ["https://cdn.test/b.jpg"],
      price: 99.9,
      salePrice: null,
      availability: "in stock",
      brand: null,
      color: null,
      size: null,
      gtin: "7891234567895",
      mpn: "CAM-1",
      productType: "Roupas",
    });
  });

  it("promoção vira sale_price; promoção igual ou maior que o preço é ignorada", () => {
    expect(buildFeedItems([product({ promotional_price: 79.9 })], options).items[0]).toMatchObject({ price: 99.9, salePrice: 79.9 });
    expect(buildFeedItems([product({ promotional_price: 99.9 })], options).items[0]!.salePrice).toBeNull();
    expect(buildFeedItems([product({ promotional_price: 120 })], options).items[0]!.salePrice).toBeNull();
  });

  it("estoque zero = out of stock; sem linha de estoque = in stock; só o texto sai, nunca o número", () => {
    const zero = buildFeedItems([product({ inventory: [{ stock_quantity: 0, variant_id: null }] })], options).items[0]!;
    expect(zero.availability).toBe("out of stock");
    const some = buildFeedItems([product({ inventory: [{ stock_quantity: 7, variant_id: null }] })], options).items[0]!;
    expect(some.availability).toBe("in stock");
    expect(JSON.stringify(some)).not.toMatch(/\b7\b/);
    expect(buildFeedItems([product()], options).items[0]!.availability).toBe("in stock");
  });

  it("variantes: um item por variante ativa, com item_group_id, título com as opções, preço e estoque próprios", () => {
    const { items } = buildFeedItems(
      [
        product({
          hasOptions: true,
          inventory: [{ stock_quantity: 0, variant_id: "var1" }, { stock_quantity: 4, variant_id: "var2" }],
          variants: [
            { id: "var1", sku: "C-P-AZ", price: 99.9, promotional_price: 89.9, option_value_ids: ["v-p", "v-azul"], barcode: "7891234567895" },
            { id: "var2", sku: null, price: 109.9, promotional_price: null, option_value_ids: ["v-p"], barcode: null },
          ],
        }),
      ],
      options,
    );
    expect(items.map((item) => item.id)).toEqual(["var1", "var2"]);
    expect(items.every((item) => item.itemGroupId === "p1")).toBe(true);
    expect(items[0]).toMatchObject({ title: "Camiseta - P / Azul", link: "https://exemplo.test/loja/minha-loja/produto/camiseta?variante=var1", salePrice: 89.9, availability: "out of stock", gtin: "7891234567895", mpn: "C-P-AZ" });
    expect(items[1]).toMatchObject({ title: "Camiseta - P", price: 109.9, availability: "in stock", gtin: null });
  });

  it("produto com opções e nenhuma variante ativa não entra (nem conta como pendência)", () => {
    const result = buildFeedItems([product({ hasOptions: true, variants: [] })], options);
    expect(result).toEqual({ items: [], skipped: [] });
  });

  it("sem foto ou sem preço fica de fora e vira pendência com o motivo", () => {
    const result = buildFeedItems(
      [
        product({ id: "a", name: "Sem foto", main_image: null, imagePaths: [] }),
        product({ id: "b", name: "Sem preço", price: 0 }),
        product({ id: "c", name: "Certo" }),
      ],
      options,
    );
    expect(result.items.map((item) => item.id)).toEqual(["c"]);
    expect(result.skipped).toEqual([
      { productId: "a", name: "Sem foto", reason: "no_image" },
      { productId: "b", name: "Sem preço", reason: "no_price" },
    ]);
  });

  it("usa main_image quando a galeria está vazia; descrição cai para o nome; normaliza espaços; corta os textos longos", () => {
    const viaMain = buildFeedItems([product({ imagePaths: [], main_image: "m.jpg", description: null })], options).items[0]!;
    expect(viaMain.imageLink).toBe("https://cdn.test/m.jpg");
    expect(viaMain.description).toBe("Camiseta");
    const spaced = buildFeedItems([product({ description: "  Olá \n\n  mundo  " })], options).items[0]!;
    expect(spaced.description).toBe("Olá mundo");
    const long = buildFeedItems([product({ name: "N".repeat(400), description: "D".repeat(9000) })], options).items[0]!;
    expect(Array.from(long.title).length).toBeLessThanOrEqual(150);
    expect(Array.from(long.description).length).toBeLessThanOrEqual(5000);
  });

  it("no máximo 9 imagens adicionais", () => {
    const paths = Array.from({ length: 15 }, (_, index) => `i${index}.jpg`);
    expect(buildFeedItems([product({ imagePaths: paths })], options).items[0]!.additionalImageLinks).toHaveLength(9);
  });
});

describe("renderFeedXml", () => {
  const meta = { storeName: "Loja & Cia <1>", storeUrl: "https://exemplo.test/loja/minha-loja", description: "Catálogo de Loja" };

  it("gera RSS 2.0 com o namespace g: e escapa tudo que vem do lojista", () => {
    const { items } = buildFeedItems([product({ name: `Caneca "Tom & Jerry" <edição>`, description: "Uso: 5 > 3 & 2 < 4", promotional_price: 80 })], options);
    const xml = renderFeedXml({ ...meta, items });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">')).toBe(true);
    expect(xml).toContain("<title>Loja &amp; Cia &lt;1&gt;</title>");
    expect(xml).toContain("<g:title>Caneca &quot;Tom &amp; Jerry&quot; &lt;edição&gt;</g:title>");
    expect(xml).toContain("<g:description>Uso: 5 &gt; 3 &amp; 2 &lt; 4</g:description>");
    expect(xml).toContain("<g:price>99.90 BRL</g:price>");
    expect(xml).toContain("<g:sale_price>80.00 BRL</g:sale_price>");
    expect(xml).toContain("<g:condition>new</g:condition>");
    expect(xml).not.toContain("<g:brand>");
    expect(xml).toContain("<g:identifier_exists>no</g:identifier_exists>");
    // Boa formação: em todo texto de tag não há "<" cru nem "&" fora de uma entidade.
    for (const [, text] of xml.matchAll(/<([\w:]+)>([^<]*)<\/\1>/g).map((match) => [match[1], match[2]] as const)) {
      expect(text).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
    }
    expect(xml.match(/<g:title>/g)).toHaveLength(1);
    expect(xml.trimEnd().endsWith("</rss>")).toBe(true);
  });

  it("feed sem itens continua sendo um XML válido", () => {
    const xml = renderFeedXml({ ...meta, items: [] });
    expect(xml).toContain("<channel>");
    expect(xml).not.toContain("<item>");
  });

  it("só sai gtin quando existe, e não sai identifier_exists junto", () => {
    const { items } = buildFeedItems([product({ barcode: "7891234567895" })], options);
    const xml = renderFeedXml({ ...meta, items });
    expect(xml).toContain("<g:gtin>7891234567895</g:gtin>");
    expect(xml).not.toContain("identifier_exists");
  });

  it("nunca publica custo, estoque exato nem campos internos", () => {
    const { items } = buildFeedItems([product({ inventory: [{ stock_quantity: 42, variant_id: null }] })], options);
    const xml = renderFeedXml({ ...meta, items });
    expect(xml).not.toMatch(/cost|custo|stock_quantity|quantity|tenant/i);
    expect(xml).not.toContain(">42<");
  });
});

/**
 * R-1 — achados da leitura do código, confirmados aqui antes da correção: marca inventada, GTIN sem dígito verificador,
 * variante herdando o código do produto, variação sem cor/tamanho e sem link que abre a variação escolhida.
 */
describe("R-1: marca, identificadores, cor e tamanho", () => {
  const withOptions = {
    ...options,
    optionValueLabels: new Map([["v-m", "M"], ["v-verde", "Verde"], ["v-algodao", "Algodão"]]),
    optionValueOptionNames: new Map([["v-m", "Tamanho"], ["v-verde", "Cor"], ["v-algodao", "Tecido"]]),
  };

  it("não manda marca quando não há marca real (o Google recusa 'sem marca' e pede para não inventar)", () => {
    const xml = renderFeedXml({ storeName: "L", storeUrl: "https://l.test", description: "d", items: buildFeedItems([product()], options).items });
    expect(xml).not.toMatch(/<g:brand>/);
    expect(xml).not.toMatch(/sem marca/i);
  });

  it("identifier_exists=no só quando falta GTIN válido; com GTIN válido, nunca", () => {
    const render = (p: FeedProductRow) => renderFeedXml({ storeName: "L", storeUrl: "https://l.test", description: "d", items: buildFeedItems([p], options).items });
    expect(render(product({ sku: "CAM-1" }))).toContain("<g:identifier_exists>no</g:identifier_exists>");
    expect(render(product({ sku: "CAM-1" }))).toContain("<g:mpn>CAM-1</g:mpn>");
    const withGtin = render(product({ sku: "CAM-1", barcode: "7891234567895" }));
    expect(withGtin).toContain("<g:gtin>7891234567895</g:gtin>");
    expect(withGtin).not.toContain("identifier_exists");
  });

  it("GTIN com dígito verificador errado não vai (e o item sai com identifier_exists=no)", () => {
    expect(normalizeGtin("7891234567890")).toBeNull();
    expect(normalizeGtin("7891234567895")).toBe("7891234567895");
    expect(normalizeGtin("12345678")).toBeNull();
    expect(normalizeGtin("036000291452")).toBe("036000291452");
    expect(normalizeGtin("10036000291459")).toBe("10036000291459");
    const item = buildFeedItems([product({ barcode: "7891234567890" })], options).items[0]!;
    expect(item.gtin).toBeNull();
  });

  it("variação não herda o GTIN do produto: sem código próprio, fica sem GTIN", () => {
    const { items } = buildFeedItems(
      [
        product({
          hasOptions: true,
          barcode: "7891234567895",
          variants: [{ id: "var1", sku: "C-M", price: 99.9, promotional_price: null, option_value_ids: ["v-m"], barcode: null }],
        }),
      ],
      withOptions,
    );
    expect(items[0]!.gtin).toBeNull();
  });

  it("variação manda cor e tamanho quando a opção se chama assim; outra opção não vira cor nem tamanho", () => {
    const { items } = buildFeedItems(
      [
        product({
          hasOptions: true,
          variants: [{ id: "var1", sku: null, price: 99.9, promotional_price: null, option_value_ids: ["v-m", "v-verde", "v-algodao"], barcode: null }],
        }),
      ],
      withOptions,
    );
    expect(items[0]).toMatchObject({ color: "Verde", size: "M", link: "https://exemplo.test/loja/minha-loja/produto/camiseta?variante=var1" });
    const xml = renderFeedXml({ storeName: "L", storeUrl: "https://l.test", description: "d", items });
    expect(xml).toContain("<g:color>Verde</g:color>");
    expect(xml).toContain("<g:size>M</g:size>");
    expect(xml.match(/<g:(color|size)>/g)).toHaveLength(2);
    expect(xml).not.toMatch(/<g:(color|size)>Algodão/);
    expect(xml).toContain("<g:link>https://exemplo.test/loja/minha-loja/produto/camiseta?variante=var1</g:link>");
  });

  it("reconhece os nomes de opção mais comuns, com ou sem acento e em qualquer caixa", async () => {
    const { optionKind } = await import("@/features/catalog-feed/feed");
    expect(["Cor", "cores", "COR", "Color"].map(optionKind)).toEqual(["color", "color", "color", "color"]);
    expect(["Tamanho", "tam", "Numeração", "Número", "Size"].map(optionKind)).toEqual(["size", "size", "size", "size", "size"]);
    expect(["Tecido", "Voltagem", "Sabor"].map(optionKind)).toEqual([null, null, null]);
  });
});
