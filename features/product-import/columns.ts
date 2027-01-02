/** K1 — reconhecimento dos cabeçalhos da planilha (português e inglês), sem depender da ordem das colunas. */
export type ImportField =
  | "name" | "price" | "promotionalPrice" | "sku" | "barcode" | "stockQuantity" | "lowStockThreshold"
  | "category" | "description" | "weight" | "height" | "width" | "length";

/** Colunas que reconhecemos mas NÃO usamos: a importação nunca busca endereço de imagem na internet. */
export const IGNORED_ON_PURPOSE = ["image"] as const;

const ALIASES: Record<ImportField | "image", string[]> = {
  name: ["nome", "produto", "nome do produto", "titulo", "name", "title"],
  price: ["preco", "preco de venda", "valor", "preco venda", "price"],
  promotionalPrice: ["preco promocional", "promocional", "preco promo", "promo", "promotional price", "sale price"],
  sku: ["sku", "codigo", "codigo sku", "referencia", "ref"],
  barcode: ["codigo de barras", "cod barras", "ean", "gtin", "barcode"],
  stockQuantity: ["estoque", "quantidade", "qtd", "qtde", "saldo", "stock", "quantity"],
  lowStockThreshold: ["estoque minimo", "minimo", "estoque baixo", "low stock"],
  category: ["categoria", "category"],
  description: ["descricao", "description"],
  weight: ["peso", "peso kg", "weight"],
  height: ["altura", "altura cm", "height"],
  width: ["largura", "largura cm", "width"],
  length: ["comprimento", "comprimento cm", "length"],
  image: ["imagem", "foto", "url da imagem", "url imagem", "image", "image url", "foto url"],
};

export function normalizeHeader(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export interface ColumnMap {
  fields: Partial<Record<ImportField, number>>;
  /** Cabeçalhos que não reconhecemos (mostrados à pessoa: ficam de fora, nada é perdido em silêncio). */
  unknown: string[];
  /** Colunas reconhecidas e ignoradas de propósito. */
  ignored: string[];
}

export function mapColumns(headers: string[]): ColumnMap {
  const fields: ColumnMap["fields"] = {};
  const unknown: string[] = [];
  const ignored: string[] = [];
  headers.forEach((header, index) => {
    const norm = normalizeHeader(header);
    if (!norm) return;
    const hit = (Object.keys(ALIASES) as Array<ImportField | "image">).find((key) => ALIASES[key].includes(norm));
    if (!hit) unknown.push(header.trim());
    else if (hit === "image") ignored.push(header.trim());
    else if (fields[hit] === undefined) fields[hit] = index;
    else unknown.push(header.trim());
  });
  return { fields, unknown, ignored };
}
