/**
 * JON-222 ordem visual 3 (item 3) — dados estruturados da página do produto
 * (schema.org Product/Offer e BreadcrumbList), só com dados reais: nome,
 * descrição, fotos, preço cobrado, moeda e estoque. Sem avaliação: o VEXO não
 * tem avaliações, então nenhuma é declarada.
 */
import { effectivePrice } from "@/features/cart/pricing";

import type { BreadcrumbItem } from "./product-page";

const IN_STOCK = "https://schema.org/InStock";
const OUT_OF_STOCK = "https://schema.org/OutOfStock";

export interface StructuredDataInput {
  url: string;
  siteUrl: string;
  storeName: string;
  product: { name: string; description: string | null; price: number; promotional_price: number | null; inStock: boolean };
  /** Variantes ativas (com preço e estoque próprios); vazio = produto simples. */
  variants: readonly { price: number; promotionalPrice: number | null; inStock: boolean; sku: string | null }[];
  images: readonly string[];
  breadcrumb: readonly BreadcrumbItem[];
}

const money = (value: number) => value.toFixed(2);

export function productStructuredData(input: StructuredDataInput): Record<string, unknown>[] {
  const seller = { "@type": "Organization", name: input.storeName };
  const prices = input.variants.map((v) => effectivePrice({ price: v.price, promotional_price: v.promotionalPrice }));
  const offers =
    input.variants.length > 0
      ? {
          "@type": "AggregateOffer",
          url: input.url,
          priceCurrency: "BRL",
          lowPrice: money(Math.min(...prices)),
          highPrice: money(Math.max(...prices)),
          offerCount: input.variants.length,
          availability: input.variants.some((v) => v.inStock) ? IN_STOCK : OUT_OF_STOCK,
          seller,
        }
      : {
          "@type": "Offer",
          url: input.url,
          priceCurrency: "BRL",
          price: money(effectivePrice(input.product)),
          availability: input.product.inStock ? IN_STOCK : OUT_OF_STOCK,
          seller,
        };

  const product: Record<string, unknown> = { "@context": "https://schema.org", "@type": "Product", name: input.product.name, url: input.url, offers };
  if (input.product.description) product.description = input.product.description;
  if (input.images.length > 0) product.image = [...input.images];

  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: input.breadcrumb.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      item: item.href ? new URL(item.href, input.siteUrl).toString() : input.url,
    })),
  };

  return [product, breadcrumb];
}

/**
 * JSON seguro dentro de <script>: `<`, `>` e `&` viram escapes Unicode, assim um
 * nome ou descrição com "</script>" não fecha a tag; U+2028/U+2029 também.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
