import { deflateRawSync } from "node:zlib";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { mapColumns } from "@/features/product-import/columns";
import { ImportFileError, parseCsv } from "@/features/product-import/csv";
import { isFormulaLike, normalizeNumber, validateSheet, type ValidationContext } from "@/features/product-import/validate";
import { isXlsx, parseXlsx } from "@/features/product-import/xlsx";

const ctx = (over: Partial<ValidationContext> = {}): ValidationContext => ({
  mode: "products",
  existing: [
    { id: "p1", name: "Camiseta Azul", slug: "camiseta-azul", sku: "CAM-AZ", barcode: "789", stockQuantity: 5, lowStockThreshold: null, hasVariants: false },
    { id: "p2", name: "Tênis", slug: "tenis", sku: "TEN-1", barcode: null, stockQuantity: null, lowStockThreshold: null, hasVariants: true },
  ],
  categories: [{ id: "c1", name: "Roupas" }],
  productSlotsLeft: null,
  maxRows: 500,
  ...over,
});

describe("csv", () => {
  it("lê ; com vírgula decimal, BOM e aspas com quebra de linha", () => {
    const rows = parseCsv('\uFEFFNome;Preço;Descrição\r\n"Bolsa; grande";12,90;"linha 1\nlinha 2"\r\nCinto;5,00;\r\n');
    expect(rows).toEqual([["Nome", "Preço", "Descrição"], ["Bolsa; grande", "12,90", "linha 1\nlinha 2"], ["Cinto", "5,00", ""]]);
  });
  it("detecta vírgula e tabulação, descarta linhas vazias e lê aspas duplas", () => {
    expect(parseCsv('a,b\n"x ""y""",2\n\n')).toEqual([["a", "b"], ['x "y"', "2"]]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });
  it("recusa binário, aspas abertas, colunas e linhas demais", () => {
    expect(() => parseCsv("a\u0000b")).toThrow(ImportFileError);
    expect(() => parseCsv('a,b\n"aberta,2')).toThrow(ImportFileError);
    expect(() => parseCsv(Array.from({ length: 70 }, (_, i) => `c${i}`).join(","))).toThrow(ImportFileError);
    expect(() => parseCsv("a\n" + "1\n".repeat(5100))).toThrow(ImportFileError);
  });
});

describe("números e fórmulas", () => {
  it("normaliza preço brasileiro e internacional", () => {
    expect(normalizeNumber("R$ 1.234,56")).toBe("1234.56");
    expect(normalizeNumber("12,90")).toBe("12.90");
    expect(normalizeNumber("1,234.56")).toBe("1234.56");
    expect(normalizeNumber("1.234.567")).toBe("1234567");
    expect(normalizeNumber("  ")).toBe("");
  });
  it("marca texto que abre fórmula", () => {
    for (const v of ["=1+1", "@SOMA(A1)", "+cmd|'/c calc'!A0", "-2+3", "\tx"]) expect(isFormulaLike(v), v).toBe(true);
    for (const v of ["Camiseta", "-5", "+55 11 99999", "Tênis 3-em-1", "100% algodão"]) expect(isFormulaLike(v), v).toBe(false);
  });
});

describe("colunas", () => {
  it("reconhece sinônimos em português, ignora imagem de propósito e lista o desconhecido", () => {
    const map = mapColumns(["Nome do produto", "Preço de venda", "EAN", "Qtd", "Foto", "Cor favorita"]);
    expect(map.fields).toMatchObject({ name: 0, price: 1, barcode: 2, stockQuantity: 3 });
    expect(map.ignored).toEqual(["Foto"]);
    expect(map.unknown).toEqual(["Cor favorita"]);
  });
});

describe("validação por linha (produtos)", () => {
  const sheet = [
    ["Nome", "Preço", "SKU", "Estoque", "Categoria"],
    ["Bolsa", "12,90", "B-1", "3", "Roupas"],
    ["Camiseta Azul", "10", "X", "", ""],
    ["Cinto", "abc", "", "", ""],
    ["=HYPERLINK(\"http://x\")", "5", "", "", ""],
    ["Bolsa", "9", "B-2", "", ""],
    ["Meia", "3", "B-1", "", "Calçados"],
    ["Luva", "4,00", "", "-2", ""],
  ];
  it("aceita, pula, recusa e explica cada linha; novos produtos levam o que a loja sabe gravar", () => {
    const r = validateSheet(sheet, ctx());
    expect(r.fatal).toBeNull();
    expect(r.rows.map((x) => x.status)).toEqual(["ok", "skip", "error", "error", "error", "error", "error"]);
    expect(r.rows[0]!.product).toMatchObject({ name: "Bolsa", slug: "bolsa", price: 12.9, sku: "B-1", categoryId: "c1", stockQuantity: 3 });
    expect(r.rows[1]!.messages[0]).toMatch(/já existe um produto com esse nome/);
    expect(r.rows[3]!.messages[0]).toMatch(/fórmula/);
    expect(r.rows[4]!.messages[0]).toMatch(/linha 2/);
    expect(r.rows[5]!.messages.join(" ")).toMatch(/linha 2/);
    expect(r.rows[6]!.messages.join(" ")).toMatch(/estoque/i);
    expect(r.counts).toEqual({ ok: 1, skip: 1, error: 5, total: 7 });
  });
  it("categoria desconhecida vira aviso, não erro", () => {
    const r = validateSheet([["Nome", "Preço", "Categoria"], ["Touca", "7", "Inexistente"]], ctx());
    expect(r.rows[0]!.status).toBe("ok");
    expect(r.rows[0]!.warnings[0]).toMatch(/sem categoria/);
  });
  it("respeita o limite de produtos do plano", () => {
    const r = validateSheet([["Nome", "Preço"], ["A1", "1"], ["A2", "1"], ["A3", "1"]], ctx({ productSlotsLeft: 2 }));
    expect(r.rows.map((x) => x.status)).toEqual(["ok", "ok", "error"]);
    expect(r.rows[2]!.messages[0]).toMatch(/limite de produtos/);
  });
  it("recusa arquivo sem colunas obrigatórias, vazio, só cabeçalho ou acima do teto de linhas do plano", () => {
    expect(validateSheet([["Nome"], ["x"]], ctx()).fatal).toMatch(/Preço/);
    expect(validateSheet([], ctx()).fatal).toMatch(/vazio/);
    expect(validateSheet([["Nome", "Preço"]], ctx()).fatal).toMatch(/só o cabeçalho/);
    expect(validateSheet([["Nome", "Preço"], ["a", "1"], ["b", "1"]], ctx({ maxRows: 1 })).fatal).toMatch(/até 1 por importação/);
  });
});

describe("validação por linha (estoque)", () => {
  const stock = (rows: string[][]) => validateSheet([["SKU", "Código de barras", "Estoque"], ...rows], ctx({ mode: "stock" }));
  it("acha por SKU ou código de barras, guarda o antes e recusa variações, desconhecidos, repetidos e negativos", () => {
    const r = stock([["CAM-AZ", "", "9"], ["", "789", "4"], ["TEN-1", "", "1"], ["NADA", "", "1"], ["", "", "1"], ["CAM-AZ", "", "2"], ["CAM-AZ", "", "x"]]);
    expect(r.rows.map((x) => x.status)).toEqual(["ok", "error", "error", "error", "error", "error", "error"]);
    expect(r.rows[0]!.stock).toEqual({ productId: "p1", before: 5, after: 9 });
    expect(r.rows[1]!.messages[0]).toMatch(/já aparece na linha 2/);
    expect(r.rows[2]!.messages[0]).toMatch(/variações/);
  });
  it("estoque negativo e decimal são recusados", () => {
    const r = stock([["CAM-AZ", "", "-1"]]);
    expect(r.rows[0]!.messages[0]).toMatch(/negativo/);
    expect(stock([["CAM-AZ", "", "1,5"]]).rows[0]!.messages[0]).toMatch(/inteiro/);
  });
  it("exige SKU ou código de barras e a coluna de estoque", () => {
    expect(validateSheet([["Estoque"], ["1"]], ctx({ mode: "stock" })).fatal).toMatch(/SKU ou Código de barras/);
    expect(validateSheet([["SKU"], ["a"]], ctx({ mode: "stock" })).fatal).toMatch(/Estoque/);
  });
});

// Monta um .xlsx mínimo (ZIP com deflate) para provar o leitor sem dependência.
function zip(files: Record<string, string>, method: 0 | 8 = 8): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8");
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(method, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

describe("xlsx", () => {
  const sheet = `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Estoque</t></is></c></row>
    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12.9</v></c><c r="D2"><v>7</v></c></row>
    <row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><f>1+1</f><v>2</v></c></row>
  </sheetData></worksheet>`;
  const shared = `<sst><si><t>Nome</t></si><si><t>Preço</t></si><si><r><t>Bolsa </t></r><r><t>&amp; cia</t></r></si><si><t>=2+2</t></si></sst>`;
  const files = {
    "xl/workbook.xml": `<workbook><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/sharedStrings.xml": shared,
    "xl/worksheets/sheet1.xml": sheet,
  };
  it("lê textos compartilhados, inline, números e lacunas de coluna (comprimido ou não)", () => {
    for (const method of [8, 0] as const) {
      const buf = zip(files, method);
      expect(isXlsx(buf)).toBe(true);
      expect(parseXlsx(buf)).toEqual([["Nome", "Preço", "", "Estoque"], ["Bolsa & cia", "12.9", "", "7"], ["=2+2", "2"]]);
    }
  });
  it("texto de fórmula vindo do xlsx cai na mesma recusa do CSV", () => {
    const r = validateSheet(parseXlsx(zip(files)), ctx());
    expect(r.rows[1]!.status).toBe("error");
    expect(r.rows[1]!.messages[0]).toMatch(/fórmula/);
  });
  it("recusa lixo, zip sem planilha e bomba de descompressão", () => {
    expect(() => parseXlsx(Buffer.from("isto não é um zip de jeito nenhum"))).toThrow(ImportFileError);
    expect(() => parseXlsx(zip({ "outra.txt": "x" }))).toThrow(/planilha/);
    const bomb = zip({ "xl/worksheets/sheet1.xml": "<worksheet>" + "a".repeat(20 * 1024 * 1024) + "</worksheet>" });
    expect(bomb.length).toBeLessThan(200_000);
    expect(() => parseXlsx(bomb)).toThrow(ImportFileError);
  });
});

describe("importação nunca busca endereço na internet (SSRF)", () => {
  it("nenhum arquivo do módulo usa fetch, http(s) ou rede", () => {
    const dir = "features/product-import";
    for (const f of readdirSync(dir)) {
      const src = readFileSync(`${dir}/${f}`, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(src, f).not.toMatch(/\bfetch\s*\(|node:https?|node:net|node:dns|XMLHttpRequest|axios|undici/);
    }
  });
});
