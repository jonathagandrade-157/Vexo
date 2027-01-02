import { z } from "zod";

/**
 * Rascunho de um anúncio do canal para virar produto da loja VEXO (JON-177).
 * Montado no servidor a partir da API do canal; o banco confere tudo de
 * novo (variações e quantidades vêm do catálogo gravado, nunca daqui).
 */
export interface ListingDraftVariation {
  external_variation_id: string;
  sku: string | null;
  price: number | null;
  options: { name: string; value: string }[];
}

export interface ListingDraft {
  title: string;
  description: string | null;
  images: string[];
  variations: ListingDraftVariation[];
}

export const LISTING_DRAFT_MAX_IMAGES = 8;
const MAX_DESCRIPTION = 5000;

const id = z.union([z.number(), z.string()]).transform((v) => String(v));
const text = z
  .string()
  .nullish()
  .transform((v) => {
    const t = (v ?? "").trim();
    return t === "" ? null : t;
  });
const money = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
  });

/** HTML de descrição → texto simples (a vitrine mostra texto). */
export function htmlToText(html: string | null | undefined): string | null {
  if (!html) return null;
  const out = html
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*(p|div|li|h[1-6])\s*>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return out ? out.slice(0, MAX_DESCRIPTION) : null;
}

function uniqueImages(urls: (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const url of urls) {
    if (url && /^https:\/\//.test(url) && !seen.has(url)) seen.add(url);
    if (seen.size >= LISTING_DRAFT_MAX_IMAGES) break;
  }
  return [...seen];
}

// ------------------------------------------------------------------ Shopee

const shopeePrice = z.array(z.object({ original_price: money, current_price: money })).nullish();

const shopeeItemSchema = z.object({
  item_id: id,
  item_name: text,
  item_sku: text,
  description: text,
  description_type: text,
  description_info: z
    .object({
      extended_description: z
        .object({ field_list: z.array(z.object({ field_type: text, text: text })).nullish() })
        .nullish(),
    })
    .nullish(),
  has_model: z.boolean().nullish(),
  price_info: shopeePrice,
  image: z.object({ image_url_list: z.array(z.string()).nullish() }).nullish(),
});

const shopeeModelsSchema = z.object({
  tier_variation: z
    .array(z.object({ name: text, option_list: z.array(z.object({ option: text, image: z.object({ image_url: text }).nullish() })).nullish() }))
    .nullish(),
  model: z
    .array(z.object({ model_id: id, model_sku: text, tier_index: z.array(z.number().int()).nullish(), price_info: shopeePrice }))
    .nullish(),
});

/** Preço de tabela (sem promoção), que vira o preço inicial da loja. */
function shopeeListPrice(info: z.infer<typeof shopeePrice>): number | null {
  const first = info?.[0];
  return first?.original_price ?? first?.current_price ?? null;
}

/** get_item_base_info (+ get_model_list quando há variações) → rascunho. */
export function mapShopeeListingDraft(rawItem: unknown, rawModels: unknown | null): ListingDraft {
  const item = shopeeItemSchema.parse(rawItem);
  const extended = (item.description_info?.extended_description?.field_list ?? [])
    .filter((f) => (f.field_type ?? "text") === "text" && f.text)
    .map((f) => f.text)
    .join("\n\n");
  const description = (item.description ?? extended ?? "").slice(0, MAX_DESCRIPTION) || null;
  const base = { title: item.item_name ?? "", description, images: uniqueImages(item.image?.image_url_list ?? []) };

  if (!item.has_model || rawModels === null) {
    return { ...base, variations: [{ external_variation_id: "", sku: item.item_sku, price: shopeeListPrice(item.price_info), options: [] }] };
  }
  const models = shopeeModelsSchema.parse(rawModels);
  const tiers = models.tier_variation ?? [];
  return {
    ...base,
    variations: (models.model ?? [])
      .filter((m) => m.model_id !== "0")
      .map((model) => ({
        external_variation_id: model.model_id,
        sku: model.model_sku,
        price: shopeeListPrice(model.price_info),
        options: (model.tier_index ?? [])
          .map((optionIndex, tierIndex) => {
            const tier = tiers[tierIndex];
            const value = tier?.option_list?.[optionIndex]?.option;
            const name = tier?.name ?? (tiers.length === 1 ? "Variação" : `Variação ${tierIndex + 1}`);
            return value ? { name, value } : null;
          })
          .filter((o): o is { name: string; value: string } => o !== null),
      })),
  };
}

// -------------------------------------------------------------- TikTok Shop

const tiktokProductSchema = z.object({
  id,
  title: text,
  description: text,
  main_images: z.array(z.object({ urls: z.array(z.string()).nullish() })).nullish(),
  skus: z
    .array(
      z.object({
        id,
        seller_sku: text,
        price: z.object({ sale_price: money, tax_exclusive_price: money }).nullish(),
        sales_attributes: z.array(z.object({ name: text, value_name: text })).nullish(),
      }),
    )
    .nullish(),
});

/** Get Product (202309) → rascunho. Variação = SKU do TikTok. */
export function mapTikTokShopListingDraft(rawProduct: unknown): ListingDraft {
  const product = tiktokProductSchema.parse(rawProduct);
  const skus = product.skus ?? [];
  return {
    title: product.title ?? "",
    description: htmlToText(product.description),
    images: uniqueImages((product.main_images ?? []).map((img) => img.urls?.[0])),
    variations: skus.map((sku) => ({
      external_variation_id: sku.id,
      sku: sku.seller_sku,
      // Vendedor local: tax_exclusive_price é o preço exibido; sale_price vale para todos.
      price: sku.price?.sale_price ?? sku.price?.tax_exclusive_price ?? null,
      options:
        skus.length > 1
          ? (sku.sales_attributes ?? [])
              .map((a) => (a.name && a.value_name ? { name: a.name, value: a.value_name } : null))
              .filter((o): o is { name: string; value: string } => o !== null)
          : [],
    })),
  };
}
