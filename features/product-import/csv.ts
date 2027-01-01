/**
 * K1 — leitor de CSV (RFC 4180) para a importação de produtos e estoque. Puro, sem I/O e sem dependência.
 * Aceita BOM, `;` (Excel em português), `,` ou tabulação, aspas com `""`, quebra de linha `\r\n`, `\n` ou `\r`.
 * Tem tetos de tamanho, de linhas e de colunas: um arquivo grande ou malicioso nunca trava o servidor.
 */
/** 4 MB: cabe no corpo padrão de 4,5 MB de uma Function da Vercel (acima disso ela recusa antes do código rodar). */
export const IMPORT_MAX_BYTES = 4 * 1024 * 1024;
export const IMPORT_MAX_ROWS_HARD = 5000;
export const IMPORT_MAX_COLUMNS = 60;
export const IMPORT_MAX_CELL_CHARS = 2000;

export class ImportFileError extends Error {}

export type RawSheet = string[][];

function detectDelimiter(text: string): string {
  // Conta só na primeira linha fora de aspas: é o cabeçalho.
  let inQuotes = false;
  const counts: Record<string, number> = { ";": 0, ",": 0, "\t": 0 };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    else if (!inQuotes && ch in counts) counts[ch] = (counts[ch] ?? 0) + 1;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]!;
  return best[1] > 0 ? best[0] : ",";
}

export function parseCsv(input: string): RawSheet {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.includes("\u0000")) throw new ImportFileError("O arquivo não parece ser um CSV de texto.");
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let touched = false;

  const pushCell = () => {
    if (cell.length > IMPORT_MAX_CELL_CHARS) throw new ImportFileError("Há uma célula muito grande. Confira o arquivo.");
    row.push(cell);
    cell = "";
    if (row.length > IMPORT_MAX_COLUMNS) throw new ImportFileError("Colunas demais. Confira se o arquivo é a planilha certa.");
  };
  const pushRow = () => {
    pushCell();
    if (row.some((value) => value.trim() !== "")) rows.push(row);
    row = [];
    touched = false;
    if (rows.length > IMPORT_MAX_ROWS_HARD + 1) throw new ImportFileError("Linhas demais para uma importação só. Divida o arquivo em partes menores.");
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else inQuotes = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
      touched = true;
    } else if (ch === delimiter) {
      pushCell();
      touched = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      pushRow();
    } else {
      cell += ch;
      touched = true;
    }
  }
  if (inQuotes) throw new ImportFileError("O arquivo tem aspas abertas e não fechadas.");
  if (touched || cell !== "" || row.length > 0) pushRow();
  return rows;
}
