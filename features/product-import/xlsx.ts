import { inflateRawSync } from "node:zlib";

import { IMPORT_MAX_CELL_CHARS, IMPORT_MAX_COLUMNS, IMPORT_MAX_ROWS_HARD, ImportFileError, type RawSheet } from "./csv";

/**
 * K1 — leitor mínimo de .xlsx (primeira planilha) sem dependência nova. Um .xlsx é um ZIP de XMLs; lemos só
 * `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/sharedStrings.xml` e a primeira planilha. Defesas:
 * teto de bytes descompactados (bomba de zip), teto de entradas, só entradas conhecidas, nada de macros, vínculos
 * externos ou fórmulas executadas (lemos o valor em cache; células de fórmula sem valor viram vazias).
 */
const MAX_UNCOMPRESSED = 16 * 1024 * 1024;
const MAX_ENTRIES = 200;

interface Entry { method: number; compressedSize: number; offset: number }

function readEntries(buf: Buffer): Map<string, Entry> {
  // Fim do diretório central (EOCD): assinatura 0x06054b50 nos últimos 22 + 65535 bytes.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ImportFileError("O arquivo .xlsx está corrompido.");
  const total = buf.readUInt16LE(eocd + 10);
  if (total > MAX_ENTRIES) throw new ImportFileError("O arquivo .xlsx tem itens demais.");
  let pos = buf.readUInt32LE(eocd + 16);
  const map = new Map<string, Entry>();
  for (let n = 0; n < total; n += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new ImportFileError("O arquivo .xlsx está corrompido.");
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const offset = buf.readUInt32LE(pos + 42);
    const name = buf.toString("utf8", pos + 46, pos + 46 + nameLen);
    if (flags & 1) throw new ImportFileError("O arquivo .xlsx está protegido por senha.");
    map.set(name, { method, compressedSize, offset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return map;
}

function readEntry(buf: Buffer, entries: Map<string, Entry>, name: string): string | null {
  const entry = entries.get(name);
  if (!entry) return null;
  const p = entry.offset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== 0x04034b50) throw new ImportFileError("O arquivo .xlsx está corrompido.");
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const raw = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) {
    if (raw.length > MAX_UNCOMPRESSED) throw new ImportFileError("O arquivo .xlsx é grande demais.");
    return raw.toString("utf8");
  }
  if (entry.method !== 8) throw new ImportFileError("O arquivo .xlsx usa uma compactação que não aceitamos.");
  try {
    return inflateRawSync(raw, { maxOutputLength: MAX_UNCOMPRESSED }).toString("utf8");
  } catch {
    throw new ImportFileError("O arquivo .xlsx é grande demais ou está corrompido.");
  }
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" };
function decodeXml(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#\d+);/g, (m) => {
    if (m.startsWith("&#x")) return String.fromCodePoint(parseInt(m.slice(3, -1), 16));
    if (m.startsWith("&#")) return String.fromCodePoint(parseInt(m.slice(2, -1), 10));
    return ENTITIES[m] ?? m;
  });
}

function textOf(fragment: string): string {
  // <t> de strings simples e ricas (<r><t>…</t></r>); ignora fonética (<rPh>).
  const clean = fragment.replace(/<rPh[\s\S]*?<\/rPh>/g, "");
  return [...clean.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXml(m[1]!)).join("");
}

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/[^A-Z]/gi, "").toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function isXlsx(buf: Buffer): boolean {
  return buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
}

export function parseXlsx(buf: Buffer): RawSheet {
  const entries = readEntries(buf);
  const shared: string[] = [];
  const sharedXml = readEntry(buf, entries, "xl/sharedStrings.xml");
  if (sharedXml) for (const m of sharedXml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]!));

  // Primeira planilha na ordem do workbook; cai em sheet1.xml se os vínculos não resolverem.
  let sheetPath = "xl/worksheets/sheet1.xml";
  const workbook = readEntry(buf, entries, "xl/workbook.xml");
  const rels = readEntry(buf, entries, "xl/_rels/workbook.xml.rels");
  const firstRid = workbook?.match(/<sheet\b[^>]*\br:id="([^"]+)"/)?.[1];
  if (firstRid && rels) {
    for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      if (m[1]!.includes(`Id="${firstRid}"`)) {
        const target = m[1]!.match(/Target="([^"]+)"/)?.[1];
        if (target && !/^[a-z]+:/i.test(target)) sheetPath = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
      }
    }
  }
  const sheet = readEntry(buf, entries, sheetPath);
  if (!sheet) throw new ImportFileError("Não encontramos a planilha dentro do arquivo .xlsx.");

  const rows: string[][] = [];
  for (const rowMatch of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const c of rowMatch[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const idx = columnIndex(attrs.match(/\br="([A-Z]+)\d+"/i)?.[1] ?? "");
      if (idx < 0 || idx >= IMPORT_MAX_COLUMNS) {
        if (idx >= IMPORT_MAX_COLUMNS) throw new ImportFileError("Colunas demais. Confira se o arquivo é a planilha certa.");
        continue;
      }
      const body = c[2] ?? "";
      const type = attrs.match(/\bt="([^"]+)"/)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(body.match(/<v>(\d+)<\/v>/)?.[1])] ?? "";
      else if (type === "inlineStr") value = textOf(body);
      else value = decodeXml(body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "");
      if (value.length > IMPORT_MAX_CELL_CHARS) throw new ImportFileError("Há uma célula muito grande. Confira o arquivo.");
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
    }
    if (cells.some((v) => v.trim() !== "")) rows.push(cells);
    if (rows.length > IMPORT_MAX_ROWS_HARD + 1) throw new ImportFileError("Linhas demais para uma importação só. Divida o arquivo em partes menores.");
  }
  return rows;
}
