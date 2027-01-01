import { slugify } from "@/lib/utils/slugify";
import { productSchema } from "@/features/products/schema";

import { mapColumns, normalizeHeader, type ColumnMap, type ImportField } from "./columns";
import type { RawSheet } from "./csv";

/**
 * K1 — validação por linha, pura. O servidor roda isto na prévia E de novo na confirmação (nunca confia no que o
 * navegador devolve). Regras: produtos novos entram INATIVOS; linha repetida ou já existente é pulada com motivo;
 * texto que começa com caractere de fórmula é recusado (proteção contra injeção de fórmula em planilha aberta depois).
 */
export type ImportMode = "products" | "stock";
export type RowStatus = "ok" | "skip" | "error";

export interface ExistingProduct {
  id: string;
  name: string;
  slug: string;
  sku: string | null;
  barcode: string | null;
  stockQuantity: number | null;
  lowStockThreshold: number | null;
  hasVariants: boolean;
}

export interface ValidationContext {
  mode: ImportMode;
  existing: ExistingProduct[];
  categories: { id: string; name: string }[];
  /** Quantos produtos ainda cabem no plano (null = sem limite). Só vale para o modo "products". */
  productSlotsLeft: number | null;
  /** Teto de linhas por importação no plano. */
  maxRows: number;
}

export interface ImportRow {
  line: number;
  status: RowStatus;
  /** Mensagens em português simples, para a pessoa. */
  messages: string[];
  warnings: string[];
  label: string;
  action: "create" | "update-stock" | null;
  /** Dados já validados, prontos para gravar (só quando status = ok). */
  product?: {
    name: string; slug: string; description?: string; price: number; promotionalPrice?: number; sku?: string; barcode?: string;
    categoryId?: string; weight?: number; height?: number; width?: number; length?: number;
    stockQuantity?: number; lowStockThreshold?: number;
  };
  stock?: { productId: string; before: number | null; beforeLow: number | null; after: number; lowStockThreshold?: number };
}

export interface ValidationResult {
  rows: ImportRow[];
  map: ColumnMap;
  fatal: string | null;
  counts: { ok: number; skip: number; error: number; total: number };
}

const REQUIRED: Record<ImportMode, ImportField[]> = { products: ["name", "price"], stock: ["stockQuantity"] };
const TEXT_LABEL: Record<"name" | "description" | "sku" | "barcode" | "category", string> = { name: "Nome", description: "Descrição", sku: "SKU", barcode: "Código de barras", category: "Categoria" };
const FIELD_LABEL: Record<string, string> = { name: "Nome", price: "Preço", stockQuantity: "Estoque", sku: "SKU", barcode: "Código de barras" };

/** `=`, `@`, tabulação e retorno de carro abrem fórmula; `+`/`-` só quando não é número. */
export function isFormulaLike(value: string): boolean {
  if (/^[\t\r]/.test(value)) return true;
  const v = value.trimStart();
  if (/^[=@]/.test(v)) return true;
  // `+`/`-` só valem como número ou telefone (dígitos, espaço, ponto, vírgula, parênteses, hífen); o resto abre fórmula.
  return /^[+-]/.test(v) && !/^[+-]\s*[\d\s().,-]+$/.test(v);
}

/** Preço/quantidade em formato brasileiro ou internacional → texto com ponto decimal. */
export function normalizeNumber(raw: string): string {
  let v = raw.trim().replace(/^R\$\s*/i, "").replace(/\s+/g, "");
  if (v === "") return "";
  const comma = v.lastIndexOf(",");
  const dot = v.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) v = comma > dot ? v.replace(/\./g, "").replace(",", ".") : v.replace(/,/g, "");
  else if (comma >= 0) v = v.replace(",", ".");
  else if (dot >= 0 && (v.match(/\./g)?.length ?? 0) > 1) v = v.replace(/\./g, "");
  return v;
}

const cellOf = (row: string[], map: ColumnMap, field: ImportField): string => {
  const idx = map.fields[field];
  return idx === undefined ? "" : (row[idx] ?? "").trim();
};

export function validateSheet(sheet: RawSheet, ctx: ValidationContext): ValidationResult {
  const empty = (fatal: string): ValidationResult => ({ rows: [], map: { fields: {}, unknown: [], ignored: [] }, fatal, counts: { ok: 0, skip: 0, error: 0, total: 0 } });
  if (sheet.length === 0) return empty("O arquivo está vazio.");
  const map = mapColumns(sheet[0]!);
  const missing = REQUIRED[ctx.mode].filter((f) => map.fields[f] === undefined);
  if (ctx.mode === "stock" && map.fields.sku === undefined && map.fields.barcode === undefined) missing.push("sku");
  if (missing.length > 0) {
    const names = ctx.mode === "stock" && missing.includes("sku") ? [...missing.filter((m) => m !== "sku").map((m) => FIELD_LABEL[m] ?? m), "SKU ou Código de barras"] : missing.map((m) => FIELD_LABEL[m] ?? m);
    return { ...empty(`Faltam colunas obrigatórias: ${names.join(", ")}. Baixe o modelo para ver os nomes certos.`), map };
  }
  const body = sheet.slice(1);
  if (body.length === 0) return { ...empty("O arquivo tem só o cabeçalho, sem linhas de dados."), map };
  if (body.length > ctx.maxRows) {
    return { ...empty(`O arquivo tem ${body.length} linhas e o seu plano aceita até ${ctx.maxRows} por importação. Divida em partes menores ou fale com a Only Seller.`), map };
  }

  const bySku = new Map<string, ExistingProduct>();
  const byBarcode = new Map<string, ExistingProduct>();
  const bySlug = new Set<string>();
  for (const p of ctx.existing) {
    if (p.sku) bySku.set(p.sku.toLowerCase(), p);
    if (p.barcode) byBarcode.set(p.barcode.toLowerCase(), p);
    bySlug.add(p.slug);
  }
  const categoryByName = new Map(ctx.categories.map((c) => [normalizeHeader(c.name), c.id]));
  const seenSku = new Map<string, number>();
  const seenBarcode = new Map<string, number>();
  const seenSlug = new Map<string, number>();
  let slotsLeft = ctx.productSlotsLeft;
  const rows: ImportRow[] = [];

  body.forEach((cells, i) => {
    const line = i + 2;
    const sku = cellOf(cells, map, "sku");
    const barcode = cellOf(cells, map, "barcode");
    const name = cellOf(cells, map, "name");
    const label = ctx.mode === "products" ? name || `Linha ${line}` : sku || barcode || `Linha ${line}`;
    const row: ImportRow = { line, status: "ok", messages: [], warnings: [], label, action: null };
    const fail = (message: string) => { row.status = "error"; row.messages.push(message); };
    const skip = (message: string) => { if (row.status === "ok") row.status = "skip"; row.messages.push(message); };

    for (const field of ["name", "description", "sku", "barcode", "category"] as const) {
      const v = cellOf(cells, map, field);
      if (v && isFormulaLike(v)) fail(`${TEXT_LABEL[field]}: começa com "${v.trimStart()[0]}", que abre fórmula em planilha. Tire esse caractere.`);
    }

    if (ctx.mode === "stock") {
      const found = (sku && bySku.get(sku.toLowerCase())) || (barcode && byBarcode.get(barcode.toLowerCase())) || null;
      if (!sku && !barcode) fail("Informe o SKU ou o código de barras.");
      else if (!found) fail("Não achamos produto com esse SKU ou código de barras na sua loja.");
      else if (found.hasVariants) fail("Esse produto tem variações (tamanho, cor). Ajuste o estoque dele pelo painel.");
      const qty = normalizeNumber(cellOf(cells, map, "stockQuantity"));
      const parsedQty = qty === "" ? NaN : Number(qty);
      if (!Number.isFinite(parsedQty)) fail("Estoque precisa ser um número.");
      else if (!Number.isInteger(parsedQty)) fail("O estoque precisa ser um número inteiro.");
      else if (parsedQty < 0) fail("O estoque não pode ser negativo.");
      else if (parsedQty > 1_000_000) fail("Estoque acima do limite aceito (1.000.000).");
      const keyId = found ? found.id : null;
      if (row.status === "ok" && found && keyId) {
        const previous = seenSku.get(keyId);
        if (previous !== undefined) fail(`Este produto já aparece na linha ${previous}.`);
        else seenSku.set(keyId, line);
      }
      if (row.status === "ok" && found) {
        const low = normalizeNumber(cellOf(cells, map, "lowStockThreshold"));
        row.label = found.name;
        row.action = "update-stock";
        row.stock = { productId: found.id, before: found.stockQuantity, beforeLow: found.lowStockThreshold, after: Number(qty), ...(low !== "" && Number.isInteger(Number(low)) && Number(low) >= 0 ? { lowStockThreshold: Number(low) } : {}) };
        if (found.stockQuantity === Number(qty)) row.warnings.push("O estoque já é esse; nada muda.");
      }
      rows.push(row);
      return;
    }

    const categoryName = cellOf(cells, map, "category");
    let categoryId: string | undefined;
    if (categoryName && row.status === "ok") {
      categoryId = categoryByNameLookup(categoryByName, categoryName);
      if (!categoryId) row.warnings.push(`A categoria "${categoryName}" não existe na loja; o produto entra sem categoria.`);
    }
    const parsed = productSchema.safeParse({
      name,
      description: cellOf(cells, map, "description"),
      price: normalizeNumber(cellOf(cells, map, "price")),
      promotionalPrice: normalizeNumber(cellOf(cells, map, "promotionalPrice")),
      sku,
      barcode,
      categoryId: categoryId ?? "",
      weight: normalizeNumber(cellOf(cells, map, "weight")),
      height: normalizeNumber(cellOf(cells, map, "height")),
      width: normalizeNumber(cellOf(cells, map, "width")),
      length: normalizeNumber(cellOf(cells, map, "length")),
      stockQuantity: normalizeNumber(cellOf(cells, map, "stockQuantity")),
      lowStockThreshold: normalizeNumber(cellOf(cells, map, "lowStockThreshold")),
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) fail(issue.message);
      if (cellOf(cells, map, "price") === "") row.messages = row.messages.map((m) => (m === "Preço inválido" ? "Informe o preço." : m));
    }
    // Preço é obrigatório na importação (o formulário aceita vazio para rascunho; uma planilha sem preço vira produto de R$ 0).
    if (cellOf(cells, map, "price") === "" && !row.messages.includes("Informe o preço.")) fail("Informe o preço.");
    if (parsed.success && row.status === "ok") {
      const data = parsed.data;
      const slug = slugify(data.name);
      const dupAt = (m: Map<string, number>, k: string | undefined) => (k ? m.get(k.toLowerCase()) : undefined);
      const reasons: string[] = [];
      if (data.sku && bySku.has(data.sku.toLowerCase())) reasons.push("já existe um produto com esse SKU");
      if (data.barcode && byBarcode.has(data.barcode.toLowerCase())) reasons.push("já existe um produto com esse código de barras");
      if (bySlug.has(slug)) reasons.push("já existe um produto com esse nome");
      if (reasons.length > 0) skip(`Pulado: ${reasons.join(" e ")}. Nada é alterado.`);
      else {
        const rep = dupAt(seenSku, data.sku) ?? dupAt(seenBarcode, data.barcode) ?? seenSlug.get(slug);
        if (rep !== undefined) fail(`Repete o SKU, o código de barras ou o nome da linha ${rep}.`);
        else if (slotsLeft !== null && slotsLeft <= 0) fail("Acima do limite de produtos do seu plano. Esta linha e as seguintes não entram.");
        else {
          if (data.sku) seenSku.set(data.sku.toLowerCase(), line);
          if (data.barcode) seenBarcode.set(data.barcode.toLowerCase(), line);
          seenSlug.set(slug, line);
          if (slotsLeft !== null) slotsLeft -= 1;
          row.action = "create";
          row.product = {
            name: data.name, slug, price: data.price,
            ...(data.description ? { description: data.description } : {}),
            ...(data.promotionalPrice !== undefined ? { promotionalPrice: data.promotionalPrice } : {}),
            ...(data.sku ? { sku: data.sku } : {}), ...(data.barcode ? { barcode: data.barcode } : {}),
            ...(data.categoryId ? { categoryId: data.categoryId } : {}),
            ...(data.weight !== undefined ? { weight: data.weight } : {}), ...(data.height !== undefined ? { height: data.height } : {}),
            ...(data.width !== undefined ? { width: data.width } : {}), ...(data.length !== undefined ? { length: data.length } : {}),
            ...(data.stockQuantity !== undefined ? { stockQuantity: data.stockQuantity } : {}),
            ...(data.lowStockThreshold !== undefined ? { lowStockThreshold: data.lowStockThreshold } : {}),
          };
        }
      }
    }
    rows.push(row);
  });

  const counts = { ok: 0, skip: 0, error: 0, total: rows.length };
  for (const r of rows) counts[r.status] += 1;
  return { rows, map, fatal: null, counts };
}

function categoryByNameLookup(map: Map<string, string>, name: string): string | undefined {
  return map.get(normalizeHeader(name));
}
