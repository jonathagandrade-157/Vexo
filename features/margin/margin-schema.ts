/** Rentabilidade e margem (JON-193): rótulos, conversões e mensagens. */
import { parseAmountToCents } from "@/features/finance/finance-schema";

export const MARGIN_CHANNELS = ["site", "pos", "mercadolivre", "shopee", "tiktokshop"] as const;
export type MarginChannel = (typeof MARGIN_CHANNELS)[number];

export const CHANNEL_LABELS: Record<MarginChannel, string> = {
  site: "Site",
  pos: "PDV (balcão)",
  mercadolivre: "Mercado Livre",
  shopee: "Shopee",
  tiktokshop: "TikTok Shop",
};

export const MARGIN_STATUS_LABELS: Record<string, string> = { active: "Ativa", cancelled: "Cancelada", refunded: "Estornada" };

export function isMarginChannel(value: unknown): value is MarginChannel {
  return typeof value === "string" && (MARGIN_CHANNELS as readonly string[]).includes(value);
}

/** "14", "14,5", "14.5%" → pontos-base (1450). null se inválido ou fora de 0–100%. */
export function parsePercentToBps(raw: string): number | null {
  const text = raw.trim().replace("%", "").replace(",", ".");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const bps = Math.round(Number(text) * 100);
  return bps >= 0 && bps <= 10000 ? bps : null;
}

export function formatBps(bps: number): string {
  return `${(bps / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;
}

/** Valor não negativo em reais → centavos. Vazio vale 0. */
export function parseNonNegativeCents(raw: string): number | null {
  if (!raw.trim()) return 0;
  const cents = parseAmountToCents(raw);
  return cents === null || cents < 0 ? null : cents;
}

/** Margem sobre a receita líquida, uma casa decimal. null quando não há receita. */
export function marginPercent(contribution: number, revenue: number): string | null {
  if (revenue <= 0) return null;
  return `${((contribution / revenue) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/** Período padrão: mês corrente até hoje, no fuso da loja. */
export function defaultPeriod(today: string): { from: string; to: string } {
  return { from: `${today.slice(0, 8)}01`, to: today };
}

export function validPeriod(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const fallback = defaultPeriod(today);
  if (!from || !to || !iso.test(from) || !iso.test(to)) return fallback;
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (!(days >= 0 && days <= 366)) return fallback;
  return { from, to };
}

export function describeMarginError(message: string | undefined): string {
  const m = message ?? "";
  if (m.includes("insufficient permission") || m.includes("42501")) return "Você não tem permissão para esta ação.";
  if (m.includes("invalid fee rule")) return "Confira os valores: comissão entre 0% e 100%, taxa e frete em reais.";
  if (m.includes("invalid cost")) return "Informe um custo válido em reais.";
  if (m.includes("invalid period")) return "Período inválido (até 12 meses).";
  if (m.includes("line not found")) return "Item não encontrado.";
  return "Não foi possível concluir. Tente de novo.";
}
