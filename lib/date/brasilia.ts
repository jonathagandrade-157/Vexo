/**
 * Data civil de Brasília (America/Sao_Paulo), em AAAA-MM-DD. O banco usa a
 * mesma referência (private.finance_today()). `toISOString()` dá a data UTC,
 * que das 21h à meia-noite de Brasília já é o dia seguinte.
 */
const FORMAT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" });

export function brasiliaDateISO(now: Date = new Date()): string {
  return FORMAT.format(now);
}
