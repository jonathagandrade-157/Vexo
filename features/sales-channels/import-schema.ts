import { z } from "zod";

export const listingImportSchema = z.object({
  connectionId: z.string().uuid(),
  itemId: z.string().regex(/^[0-9A-Za-z_-]{1,64}$/),
});

export const publishNewListingsSchema = z.object({
  connectionId: z.string().uuid(),
  enabled: z.boolean(),
});

export const importFollowSchema = z.object({
  importId: z.string().uuid(),
  follow: z.boolean(),
});

export type ListingImportAction = "create" | "link" | "already" | "review";

export interface ListingImportPreview {
  action: ListingImportAction;
  reason: string | null;
  productName: string | null;
  productSlug: string | null;
  title: string;
  description: string | null;
  images: string[];
  variations: { externalVariationId: string; label: string | null; sku: string | null; price: number | null; channelStock: number | null }[];
}

export interface ListingImportResult {
  action: ListingImportAction;
  reason: string | null;
  productSlug: string | null;
  storeUrl: string | null;
  images: number;
}

export type ListingImportActionResult<T> = { ok: true; data: T; message?: string } | { ok: false; error: string };

/** Motivos de revisão devolvidos pelo banco (private.sales_channel_plan_import). */
export const IMPORT_REVIEW_REASONS: Record<string, string> = {
  several_products: "O SKU do anúncio aparece em mais de um produto da loja. Vincule cada variação manualmente para não duplicar.",
  variation_mismatch: "As variações do anúncio não batem com as do produto já cadastrado. Vincule cada variação manualmente.",
  missing_data: "O anúncio veio sem título ou sem alguma variação. Use “Ler anúncios” de novo e tente outra vez.",
  missing_price: "Alguma variação está sem preço no canal. Defina o preço lá ou cadastre o produto manualmente.",
  same_name_exists: "Já existe um produto com esse nome na loja. Para não ter duas páginas, vincule o anúncio ao produto existente.",
  missing_variation_data: "As variações não têm opções bem definidas (ex.: Tamanho M, G). Cadastre o produto manualmente e vincule.",
};

export function describeImportReason(reason: string | null | undefined): string {
  return (reason && IMPORT_REVIEW_REASONS[reason]) || "O anúncio precisa de revisão antes de ir para a loja.";
}

export const IMPORT_ACTION_LABELS: Record<ListingImportAction, string> = {
  create: "Cria um produto novo na sua loja",
  link: "Vincula ao produto que já existe na loja (preços e descrição da loja ficam como estão)",
  already: "Já está na sua loja",
  review: "Precisa de revisão",
};
