export const SALES_PERIODS = ["today", "7d", "month"] as const;
export type SalesPeriod = (typeof SALES_PERIODS)[number];

export type SalesChannelKey = "online" | "pdv" | "mercadolivre" | "shopee" | "tiktokshop";

export interface SalesChannelSummary {
  channel: SalesChannelKey;
  soldCents: number;
  soldCount: number;
  reviewCents: number;
  reviewCount: number;
  otherCurrencyCount: number;
  lastSaleAt: string | null;
}

export interface SalesSummary {
  period: SalesPeriod;
  totalCents: number;
  totalCount: number;
  reviewCents: number;
  reviewCount: number;
  otherCurrencyCount: number;
  lastSaleAt: string | null;
  channels: SalesChannelSummary[];
  /** Marketplaces ligados à loja (conexão que não foi desfeita). Sem leitura: vazio, e o canal só aparece com venda. */
  connected: SalesChannelKey[];
  failed: boolean;
}

/**
 * Linhas do card: a loja online sempre (é a própria loja); PDV e
 * marketplaces só quando estão ligados ou venderam no período. O total do
 * card continua somando todos os canais.
 */
export function visibleSalesChannels(summary: Pick<SalesSummary, "channels" | "connected">): SalesChannelSummary[] {
  return summary.channels.filter(
    (c) => c.channel === "online" || c.soldCount > 0 || c.reviewCount > 0 || c.otherCurrencyCount > 0 || summary.connected.includes(c.channel),
  );
}

export const SALES_PERIOD_LABELS: Record<SalesPeriod, string> = {
  today: "Hoje",
  "7d": "7 dias",
  month: "Este mês",
};

export const SALES_CHANNEL_LABELS: Record<SalesChannelKey, string> = {
  online: "Loja online",
  pdv: "PDV (balcão)",
  mercadolivre: "Mercado Livre",
  shopee: "Shopee",
  tiktokshop: "TikTok Shop",
};

/** Aceita "hoje", "7d" e "mes" na URL; qualquer outra coisa vira "hoje". */
export function parseSalesPeriod(raw: string | string[] | undefined): SalesPeriod {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "7d") return "7d";
  if (value === "mes") return "month";
  return "today";
}

export function salesPeriodParam(period: SalesPeriod): string {
  return period === "month" ? "mes" : period === "7d" ? "7d" : "hoje";
}

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function formatCents(cents: number): string {
  return BRL.format(cents / 100);
}
