/**
 * K3 — feed de catálogo (Google Merchant Center e Catálogo da Meta) a partir de dados PÚBLICOS da vitrine.
 *
 * Só funções puras: recebem linhas já lidas com o cliente público (RLS `anon`: só produto ativo de loja publicada,
 * variante ativa, foto e estoque) e devolvem itens e o XML. Nunca entram aqui custo, estoque exato nem produto inativo:
 * o estoque vira apenas "in stock" / "out of stock".
 */

/** Produtos por arquivo. Lojas maiores têm mais de um link (`?pagina=2`). */
export const FEED_PAGE_SIZE = 2000;
/**
 * Linhas por leitura. O banco devolve no máximo 1000 linhas por pedido (`max_rows`): pedir 2000 de uma vez trazia só as
 * 1000 primeiras e as outras sumiam do arquivo sem aviso. Cada arquivo é lido em pedaços deste tamanho.
 */
export const FEED_READ_CHUNK = 1000;
/** Ids por filtro `in (...)`: muitos ids de uma vez estouram o tamanho do endereço do pedido. */
export const FEED_ID_BATCH = 100;
/** Teto de páginas: impede alguém de pedir `?pagina=999999` e fazer o servidor varrer o catálogo. */
export const FEED_MAX_PAGES = 50;

const TITLE_MAX = 150;
const DESCRIPTION_MAX = 5000;
const EXTRA_IMAGES_MAX = 9;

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
  /**
   * Só marca real. Hoje o cadastro não tem campo de marca, então fica vazio: o Google recusa valores como "sem marca" ou
   * "genérico" e pede para não inventar marca (support.google.com/merchants/answer/6324351).
   */
  brand: string | null;
  /** Cor e tamanho da variação, quando a opção se chama assim ("Cor", "Tamanho"...). */
  color: string | null;
  size: string | null;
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
  /** id do valor de opção → nome da opção dele ("Cor", "Tamanho"). Sem o nome, a variação sai sem cor e tamanho. */
  optionValueOptionNames?: ReadonlyMap<string, string>;
}

export type OptionKind = "color" | "size";

function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

/** Qual atributo do feed uma opção representa, pelo nome que o lojista deu. Outro nome qualquer não vira cor nem tamanho. */
export function optionKind(optionName: string): OptionKind | null {
  const name = fold(optionName);
  if (/^(cor|cores|color|colour)$/.test(name)) return "color";
  if (/^(tamanho|tamanhos|tam|size|numeracao|numero)$/.test(name)) return "size";
  return null;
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

/**
 * GTIN válido para o Google: só dígitos, com 8, 12, 13 ou 14 posições e o dígito verificador certo (módulo 10 do GS1).
 * Código digitado errado não vai: um GTIN inválido faz o Google recusar o produto; sem GTIN ele só pede `identifier_exists`.
 */
export function normalizeGtin(barcode: string | null | undefined): string | null {
  const digits = (barcode ?? "").replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return null;
  return gtinCheckDigitOk(digits) ? digits : null;
}

function gtinCheckDigitOk(digits: string): boolean {
  const body = digits.slice(0, -1);
  let sum = 0;
  for (let index = 0; index < body.length; index += 1) {
    // Da direita para a esquerda, sem o verificador: pesos 3, 1, 3, 1...
    const weight = index % 2 === 0 ? 3 : 1;
    sum += Number(body[body.length - 1 - index]) * weight;
  }
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1]);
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
      imageLink: first ? options.imageUrl(first) : "",
      additionalImageLinks: rest.slice(0, EXTRA_IMAGES_MAX).map(options.imageUrl),
      brand: null,
      productType: product.categoryName,
    };

    // Produto com opções e nenhuma variante ativa não é vendável (a vitrine mostra "Esgotado" e não tem preço único).
    if (product.hasOptions && product.variants.length === 0) continue;

    const sellable = product.variants.length > 0
      ? product.variants.map((variant) => ({
          id: variant.id,
          itemGroupId: product.id,
          title: variantTitle(product.name, variant.option_value_ids, options.optionValueLabels),
          // Abre a página já com esta variação escolhida (a página lê `?variante=`).
          link: `${link}?variante=${encodeURIComponent(variant.id)}`,
          price: variant.price,
          salePrice: salePriceOf(variant.price, variant.promotional_price),
          availability: availabilityOf(product.inventory, variant.id),
          ...variantAttributes(variant.option_value_ids, options),
          // Cada variação tem o seu código: o do produto não serve para a variação (seria o mesmo GTIN em itens diferentes).
          gtin: normalizeGtin(variant.barcode),
          mpn: variant.sku ?? product.sku,
        }))
      : [
          {
            id: product.id,
            itemGroupId: null,
            title: truncate(plain(product.name), TITLE_MAX),
            link,
            price: product.price,
            salePrice: salePriceOf(product.price, product.promotional_price),
            availability: availabilityOf(product.inventory, null),
            color: null,
            size: null,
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

function variantAttributes(optionValueIds: string[], options: FeedBuildOptions): { color: string | null; size: string | null } {
  const found: { color: string | null; size: string | null } = { color: null, size: null };
  for (const id of optionValueIds) {
    const optionName = options.optionValueOptionNames?.get(id);
    const label = options.optionValueLabels.get(id);
    const kind = optionName ? optionKind(optionName) : null;
    if (kind && label && found[kind] === null) found[kind] = truncate(plain(label), 100);
  }
  return found;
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
    if (item.brand) xml += tag("g:brand", item.brand);
    if (item.color) xml += tag("g:color", item.color);
    if (item.size) xml += tag("g:size", item.size);
    // Sem GTIN válido e sem marca, o item não tem identificador de fabricante (o código da loja sozinho não conta):
    // o Google pede `identifier_exists` = no e, mesmo assim, os códigos que houver (support.google.com/merchants/answer/7052112).
    if (item.gtin) xml += tag("g:gtin", item.gtin);
    else if (!(item.brand && item.mpn)) xml += tag("g:identifier_exists", "no");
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
