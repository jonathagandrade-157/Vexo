import type { ImportMode } from "./validate";

/**
 * K1 — arquivos que SAEM da importação (modelo para baixar e relatório de erros). Uma célula que começa com
 * `= + - @` (ou tabulação/retorno de carro) vira fórmula quando a pessoa abre o arquivo no Excel/Sheets; como o
 * relatório repete texto que veio da planilha de quem importou, toda célula é neutralizada com um apóstrofo à frente.
 */
export function csvCell(value: string | number): string {
  let text = String(value).replace(/\r\n|\r|\n/g, " ");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[";]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export interface ReportRow {
  line: number;
  label: string;
  status: "ok" | "skip" | "error";
  messages: string[];
  warnings: string[];
}

const STATUS_LABEL = { ok: "Vai entrar", skip: "Pulada", error: "Com erro" } as const;

/** Relatório das linhas que não entram (erro e puladas), com `;` e BOM: abre certo no Excel brasileiro. */
export function errorReportCsv(rows: ReportRow[]): string {
  const lines = [["Linha", "Produto", "Situação", "O que ajustar"].map(csvCell).join(";")];
  for (const row of rows) {
    if (row.status === "ok") continue;
    lines.push([row.line, row.label, STATUS_LABEL[row.status], row.messages.join(" ")].map(csvCell).join(";"));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

const TEMPLATE_HEADERS: Record<ImportMode, string[]> = {
  products: ["Nome", "Preço", "SKU", "Estoque", "Categoria", "Descrição", "Código de barras"],
  stock: ["SKU", "Estoque", "Estoque mínimo"],
};
const TEMPLATE_EXAMPLE: Record<ImportMode, (string | number)[][]> = {
  products: [
    ["Camiseta básica preta", "59,90", "CAM-001", 12, "Roupas", "Algodão, modelagem reta", ""],
    ["Caneca de cerâmica", "24,00", "CAN-001", 30, "Casa", "", ""],
  ],
  stock: [["CAM-001", 20, 3], ["CAN-001", 45, 5]],
};

export function templateCsv(mode: ImportMode): string {
  const rows = [TEMPLATE_HEADERS[mode], ...TEMPLATE_EXAMPLE[mode]];
  return `\uFEFF${rows.map((r) => r.map(csvCell).join(";")).join("\r\n")}\r\n`;
}

export const TEMPLATE_FILE_NAME: Record<ImportMode, string> = {
  products: "modelo-produtos.csv",
  stock: "modelo-estoque.csv",
};
