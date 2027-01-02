/**
 * JON-266 G — exportação CSV de cada gráfico do painel de métricas.
 *
 * Padrão do Excel em português: separador `;`, vírgula decimal, BOM no início (acentos) e quebra de linha CRLF.
 * Nome de loja e de plano é texto de terceiro: o que começar com `=`, `+`, `-`, `@`, tab ou CR é lido como fórmula pelo
 * Excel/Sheets, então ganha um apóstrofo na frente (o mesmo cuidado da importação de planilhas, K1). Número nunca recebe
 * apóstrofo: vai puro, com vírgula decimal.
 */

export type CsvValue = string | number | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value).replace(".", ",") : "";
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function buildCsv(header: readonly string[], rows: ReadonlyArray<readonly CsvValue[]>): string {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(";"));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
