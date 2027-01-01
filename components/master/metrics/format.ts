import { variationText, type Variation } from "@/features/master/attention";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const BRL_COMPACT = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", notation: "compact", maximumFractionDigits: 1 });
const INT = new Intl.NumberFormat("pt-BR");
const DECIMAL = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** R$ com vírgula decimal; o espaço "duro" do Intl vira espaço comum para o texto quebrar e o teste comparar. */
export const formatMoney = (cents: number) => BRL.format(cents / 100).replace(/\u00a0/g, " ");
export const formatMoneyCompact = (cents: number) => BRL_COMPACT.format(cents / 100).replace(/\u00a0/g, " ");
export const formatInt = (n: number) => INT.format(n);
export const formatPercent = (n: number | null) => (n === null ? "sem dado" : `${INT.format(n)}%`);
export const formatPercentDecimal = (n: number | null) => (n === null ? "sem dado" : `${DECIMAL.format(n)}%`);
export const formatDays = (n: number | null) => (n === null ? "sem dado" : `${DECIMAL.format(n)} dias`);

export function formatVariation(v: Variation, days: number): string {
  return variationText(v, days);
}

export type Tone = "up-good" | "up-bad";
/** Para "churn" e "falhas", subir é ruim; para receita, subir é bom. Só decide a cor; o texto sempre diz a direção. */
export function variationTone(v: Variation, tone: Tone): "good" | "bad" | "neutral" {
  if (v.kind !== "change" && v.kind !== "new") return "neutral";
  const up = v.kind === "new" || v.direction === "up";
  return up === (tone === "up-good") ? "good" : "bad";
}
