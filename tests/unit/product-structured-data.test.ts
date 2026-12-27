import { describe, expect, it } from "vitest";

import { productStructuredData, serializeJsonLd } from "@/features/storefront/product-structured-data";

const base = {
  url: "https://exemplo.test/loja/minha/produto/tenis",
  siteUrl: "https://exemplo.test",
  storeName: "Minha Loja",
  images: ["https://cdn.test/a.png", "https://cdn.test/b.png"],
  breadcrumb: [{ name: "Início", href: "/loja/minha" }, { name: "Calçados", href: "/loja/minha?categoria=calcados#produtos" }, { name: "Tênis" }],
};

describe("dados estruturados do produto", () => {
  it("produto simples: Offer com o preço cobrado, BRL e estoque real", () => {
    const [product, breadcrumb] = productStructuredData({
      ...base,
      product: { name: "Tênis", description: "Leve.", price: 120, promotional_price: 90, inStock: true },
      variants: [],
    });
    expect(product).toMatchObject({
      "@type": "Product",
      name: "Tênis",
      description: "Leve.",
      image: base.images,
      offers: { "@type": "Offer", price: "90.00", priceCurrency: "BRL", availability: "https://schema.org/InStock", seller: { name: "Minha Loja" } },
    });
    expect(product).not.toHaveProperty("aggregateRating");
    expect(product).not.toHaveProperty("review");
    expect(breadcrumb).toMatchObject({
      "@type": "BreadcrumbList",
      itemListElement: [
        { position: 1, name: "Início", item: "https://exemplo.test/loja/minha" },
        { position: 2, name: "Calçados", item: "https://exemplo.test/loja/minha?categoria=calcados#produtos" },
        { position: 3, name: "Tênis", item: base.url },
      ],
    });
  });

  it("esgotado e sem descrição nem foto: nada inventado", () => {
    const [product] = productStructuredData({ ...base, images: [], product: { name: "X", description: null, price: 50, promotional_price: null, inStock: false }, variants: [] });
    expect(product).toMatchObject({ offers: { price: "50.00", availability: "https://schema.org/OutOfStock" } });
    expect(product).not.toHaveProperty("description");
    expect(product).not.toHaveProperty("image");
  });

  it("com variantes: AggregateOffer com menor e maior preço cobrado e estoque de alguma variante", () => {
    const [product] = productStructuredData({
      ...base,
      product: { name: "Camiseta", description: null, price: 80, promotional_price: null, inStock: true },
      variants: [
        { price: 80, promotionalPrice: 70, inStock: false, sku: "A" },
        { price: 95, promotionalPrice: null, inStock: true, sku: "B" },
      ],
    });
    expect(product).toMatchObject({
      offers: { "@type": "AggregateOffer", lowPrice: "70.00", highPrice: "95.00", offerCount: 2, availability: "https://schema.org/InStock" },
    });
  });

  it("escapa o JSON para não fechar a tag <script>", () => {
    const out = serializeJsonLd({ name: "</script><script>alert(1)</script> & \u2028" });
    expect(out).not.toContain("<");
    expect(out).not.toContain(">");
    expect(out).not.toContain("&");
    expect(out).not.toContain("\u2028");
    expect(JSON.parse(out)).toEqual({ name: "</script><script>alert(1)</script> & \u2028" });
  });
});
