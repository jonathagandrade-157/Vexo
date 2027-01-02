/**
 * K3 — feed de catálogo (Google Merchant Center e Catálogo da Meta) a partir de dados PÚBLICOS da vitrine.
 *
 * Só funções puras: recebem linhas já lidas com o cliente público (RLS `anon`: só produto ativo de loja publicada,
 * variante ativa, foto e estoque) e devolvem itens e o XML. Nunca entram aqui custo, estoque exato nem produto inativo:
 * o estoque vira apenas "in stock" / "out of stock".
 */

/** Produtos por arquivo. Lojas maiores têm mais de um link (`?pagina=2`). */
export const FEED_PAGE_SIZE = 2000;
/** Teto de páginas: impede alguém de pedir `?pagina=999999` e fazer o servidor varrer o catálogo. */
export const FEED_MAX_PAGES = 50;

const TITLE_MAX = 150;
const DESCRIPTION_MAX = 5000;
const EXTRA_IMAGES_MAX = 9;
export const NO_BRAND = "sem marca";

export interface FeedInventoryRow {
  stock_quantity: number;
  variant_id: string | null;
}

export interface FeedVariantRow {
  id: string;
  sku: string | null;
  price: number;
  promotional_price: number | null;
  option_value_ids: string[];
  barcode: string | null;
}

export interface FeedProductRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  price: number;
  promotional_price: number | null;
  sku: string | null;
  barcode: string | null;
  main_image: string | null;
  categoryName: string | null;
  inventory: FeedInventoryRow[];
  /** Só variantes ativas (a RLS pública já esconde as inativas). */
  variants: FeedVariantRow[];
  /** O produto tem opções cadastradas (com ou sem variante ativa). */
  hasOptions: boolean;
  /** Caminhos no bucket de imagens, na ordem da galeria. */
  imagePaths: string[];
}

export interface FeedItem {
  id: string;
  itemGroupId: string | null;
  title: string;
  description: string;
  link: string;
  imageLink: string;
  additionalImageLinks: string[];
  /** Preço cheio, sempre (o Google exige `price` e trata `sale_price` como o preço de oferta). */
  price: number;
  salePrice: number | null;
  availability: "in stock" | "out of stock";
  brand: string;
  gtin: string | null;
  mpn: string | null;
  productType: string | null;
}

export interface FeedBuildOptions {
  /** `https://dominio` (domínio próprio ativo) ou `https://site/loja/<slug>`: sem barra final. */
  storeBaseUrl: string;
  /** Monta a URL pública de uma imagem a partir do caminho no bucket. */
  imageUrl: (path: string) => string;
  /** id do valor de opção → texto ("P", "Azul"). Usado no título das variantes. */
  optionValueLabels: ReadonlyMap<string, string>;
}

export type SkipReason = "no_image" | "no_price";

export interface FeedBuildResult {
  items: FeedItem[];
  /** Produtos ativos que ficaram de fora por falta de foto ou de preço: é o "(corrigir)" da tela. */
  skipped: { productId: string; name: string; reason: SkipReason }[];
}

/** Remove caracteres que o XML 1.0 não aceita e escapa os cinco reservados. */
export function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** "99.90 BRL": duas casas, ponto decimal, moeda no final (formato do Google). */
export function formatFeedPrice(value: number): string {
  return `${(Math.round(value * 100) / 100).toFixed(2)} BRL`;
}

function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max - 1).join("").trimEnd() + "…";
}

/** Nome e descrição do lojista são texto puro (o "<" dele é dele): só normaliza espaços; o escape fica por conta do XML. */
function plain(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** GTIN válido para o Google: só dígitos, com 8, 12, 13 ou 14 posições. Qualquer outro valor é ignorado. */
export function normalizeGtin(barcode: string | null | undefined): string | null {
  const digits = (barcode ?? "").replace(/[\s-]/g, "");
  return /^\d+$/.test(digits) && [8, 12, 13, 14].includes(digits.length) ? digits : null;
}

function salePriceOf(price: number, promotional: number | null): number | null {
  return promotional !== null && promotional > 0 && promotional < price ? promotional : null;
}

/** Mesmo critério da vitrine: sem linha de estoque = não controlado = disponível; só 0 é "out of stock". */
function availabilityOf(rows: FeedInventoryRow[], variantId: string | null): "in stock" | "out of stock" {
  const row = rows.find((candidate) => candidate.variant_id === variantId);
  return !row || row.stock_quantity > 0 ? "in stock" : "out of stock";
}

export function buildFeedItems(products: FeedProductRow[], options: FeedBuildOptions): FeedBuildResult {
  const items: FeedItem[] = [];
  const skipped: FeedBuildResult["skipped"] = [];

  for (const product of products) {
    const [first, ...rest] = product.imagePaths.length > 0 ? product.imagePaths : product.main_image ? [product.main_image] : [];
    const link = `${options.storeBaseUrl}/produto/${encodeURIComponent(product.slug)}`;
    const description = truncate(plain(product.description ?? "") || plain(product.name), DESCRIPTION_MAX);
    const common = {
      description,
      link,
      imageLink: first ? options.imageUrl(first) : "",
      additionalImageLinks: rest.slice(0, EXTRA_IMAGES_MAX).map(options.imageUrl),
      brand: NO_BRAND,
      productType: product.categoryName,
    };

    // Produto com opções e nenhuma variante ativa não é vendável (a vitrine mostra "Esgotado" e não tem preço único).
    if (product.hasOptions && product.variants.length === 0) continue;

    const sellable = product.variants.length > 0
      ? product.variants.map((variant) => ({
          id: variant.id,
          itemGroupId: product.id,
          title: variantTitle(product.name, variant.option_value_ids, options.optionValueLabels),
          price: variant.price,
          salePrice: salePriceOf(variant.price, variant.promotional_price),
          availability: availabilityOf(product.inventory, variant.id),
          gtin: normalizeGtin(variant.barcode) ?? normalizeGtin(product.barcode),
          mpn: variant.sku ?? product.sku,
        }))
      : [
          {
            id: product.id,
            itemGroupId: null,
            title: truncate(plain(product.name), TITLE_MAX),
            price: product.price,
            salePrice: salePriceOf(product.price, product.promotional_price),
            availability: availabilityOf(product.inventory, null),
            gtin: normalizeGtin(product.barcode),
            mpn: product.sku,
          },
        ];

    if (!first) {
      skipped.push({ productId: product.id, name: product.name, reason: "no_image" });
      continue;
    }
    if (!sellable.some((entry) => entry.price > 0)) {
      skipped.push({ productId: product.id, name: product.name, reason: "no_price" });
      continue;
    }
    for (const entry of sellable) {
      if (!(entry.price > 0)) continue;
      items.push({ ...common, ...entry });
    }
  }
  return { items, skipped };
}

function variantTitle(name: string, optionValueIds: string[], labels: ReadonlyMap<string, string>): string {
  const parts = optionValueIds.map((id) => labels.get(id)).filter((label): label is string => Boolean(label));
  return truncate(plain(parts.length > 0 ? `${name} - ${parts.join(" / ")}` : name), TITLE_MAX);
}

function tag(name: string, value: string): string {
  return `      <${name}>${escapeXml(value)}</${name}>\n`;
}

export function renderFeedXml(input: { storeName: string; storeUrl: string; description: string; items: FeedItem[] }): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n',
    "  <channel>\n",
    `    <title>${escapeXml(input.storeName)}</title>\n`,
    `    <link>${escapeXml(input.storeUrl)}</link>\n`,
    `    <description>${escapeXml(input.description)}</description>\n`,
  ];
  for (const item of input.items) {
    let xml = "    <item>\n";
    xml += tag("g:id", item.id);
    xml += tag("g:title", item.title);
    xml += tag("g:description", item.description);
    xml += tag("g:link", item.link);
    xml += tag("g:image_link", item.imageLink);
    for (const extra of item.additionalImageLinks) xml += tag("g:additional_image_link", extra);
    xml += tag("g:availability", item.availability);
    xml += tag("g:price", formatFeedPrice(item.price));
    if (item.salePrice !== null) xml += tag("g:sale_price", formatFeedPrice(item.salePrice));
    xml += tag("g:condition", "new");
    xml += tag("g:brand", item.brand);
    if (item.gtin) xml += tag("g:gtin", item.gtin);
    else xml += tag("g:identifier_exists", "no");
    if (item.mpn) xml += tag("g:mpn", item.mpn);
    if (item.itemGroupId) xml += tag("g:item_group_id", item.itemGroupId);
    if (item.productType) xml += tag("g:product_type", item.productType);
    xml += "    </item>\n";
    lines.push(xml);
  }
  lines.push("  </channel>\n", "</rss>\n");
  return lines.join("");
}

/** `?pagina=` do pedido: inteiro entre 1 e o teto; qualquer outra coisa vira 1. */
export function parseFeedPage(raw: string | null): number {
  if (!raw || !/^\d{1,3}$/.test(raw)) return 1;
  const page = Number(raw);
  return page >= 1 && page <= FEED_MAX_PAGES ? page : 1;
}

export function feedPageCount(totalProducts: number): number {
  return Math.max(1, Math.min(FEED_MAX_PAGES, Math.ceil(totalProducts / FEED_PAGE_SIZE)));
}
