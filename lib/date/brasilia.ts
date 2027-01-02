/**
 * Datas do VEXO sempre no horário de Brasília (America/Sao_Paulo).
 *
 * O servidor roda em UTC: `toLocaleString("pt-BR")` sem `timeZone`
 * mostrava a hora 3 horas adiantada e, depois das 21h, o dia seguinte.
 * Todo texto de data/hora para a pessoa passa por `formatBrasilia`; todo
 * início de período ("hoje", "últimos 7 dias") por `brasiliaPeriodStartISO`.
 * Um teste (`tests/unit/brasilia-date-guard.test.ts`) e o lint impedem
 * formatação de data fora daqui.
 *
 * O banco usa a mesma referência (`private.finance_today()`,
 * `sales_summary`).
 */
export const BRASILIA_TIME_ZONE = "America/Sao_Paulo";

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const ISO_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: BRASILIA_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const DATE = new Intl.DateTimeFormat("pt-BR", { timeZone: BRASILIA_TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric" });
const DATE_LONG = new Intl.DateTimeFormat("pt-BR", { timeZone: BRASILIA_TIME_ZONE, day: "2-digit", month: "long", year: "numeric" });
const TIME = new Intl.DateTimeFormat("pt-BR", { timeZone: BRASILIA_TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const TIME_SECONDS = new Intl.DateTimeFormat("pt-BR", {
  timeZone: BRASILIA_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const OFFSET = new Intl.DateTimeFormat("en-US", { timeZone: BRASILIA_TIME_ZONE, timeZoneName: "longOffset" });

/** Data civil de Brasília em AAAA-MM-DD. `toISOString()` dá a data UTC, que das 21h à meia-noite já é o dia seguinte. */
export function brasiliaDateISO(now: Date = new Date()): string {
  return ISO_DAY.format(now);
}

export type BrasiliaDateStyle = "date" | "dateLong" | "dateTime" | "dateTimeSeconds" | "time";

/**
 * Instante a formatar. Data pura (AAAA-MM-DD: vencimento, validade,
 * previsão) é um dia do calendário, não um instante: vira o meio-dia de
 * Brasília desse dia e nunca muda de dia, qualquer que seja o fuso do
 * servidor ou do navegador.
 */
function toInstant(value: string | Date): Date {
  if (value instanceof Date) return value;
  const day = DATE_ONLY.exec(value);
  if (day) return new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 15));
  return new Date(value);
}

/**
 * Formata data/hora em Brasília. `dateTime` = "24/12/2026 às 22:30";
 * `dateTimeSeconds` acrescenta os segundos; `date` = "24/12/2026";
 * `dateLong` = "24 de dezembro de 2026"; `time` = "22:30".
 * Valor inválido vira "—" (nunca "Invalid Date" na tela).
 */
export function formatBrasilia(value: string | Date, style: BrasiliaDateStyle = "dateTime"): string {
  const instant = toInstant(value);
  if (Number.isNaN(instant.getTime())) return "—";
  switch (style) {
    case "date":
      return DATE.format(instant);
    case "dateLong":
      return DATE_LONG.format(instant);
    case "time":
      return TIME.format(instant);
    case "dateTimeSeconds":
      return `${DATE.format(instant)} às ${TIME_SECONDS.format(instant)}`;
    default:
      return `${DATE.format(instant)} às ${TIME.format(instant)}`;
  }
}

/** Valor para <input type="datetime-local"> no horário de Brasília (AAAA-MM-DDTHH:mm); vazio sem data. */
export function brasiliaLocalInput(value: string | null): string {
  if (!value) return "";
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return "";
  return `${ISO_DAY.format(instant)}T${TIME.format(instant)}`;
}

/** Diferença de Brasília para UTC, em minutos, no instante dado (hoje -180; sem horário de verão desde 2019, mas lido do fuso, não fixo). */
function brasiliaOffsetMinutes(instant: Date): number {
  const name = OFFSET.formatToParts(instant).find((p) => p.type === "timeZoneName")?.value ?? "GMT-03:00";
  const match = /GMT([+-])(\d{2}):?(\d{2})?/.exec(name);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3] ?? 0);
  return match[1] === "-" ? -minutes : minutes;
}

/**
 * Início (00:00 de Brasília, em ISO UTC) de um período de `calendarDays`
 * dias que termina hoje: 1 = hoje, 7 = hoje e os 6 dias anteriores (a
 * mesma janela do `sales_summary`), 30 = hoje e os 29 anteriores.
 */
export function brasiliaPeriodStartISO(calendarDays: number, now: Date = new Date()): string {
  const [y, m, d] = brasiliaDateISO(now).split("-").map(Number) as [number, number, number];
  const midnightAsUtc = Date.UTC(y, m - 1, d - (Math.max(1, calendarDays) - 1));
  const offset = brasiliaOffsetMinutes(new Date(midnightAsUtc + 12 * 3600_000));
  return new Date(midnightAsUtc - offset * 60_000).toISOString();
}
