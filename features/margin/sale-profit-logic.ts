/**
 * Lucro de UMA venda (JON-259), a partir do que o banco já calcula.
 *
 * A conta é a do `margin_report`: o banco devolve, para a venda, os mesmos
 * componentes (`private.margin_rows`, via `margin_order`) e o valor final em
 * `contribution_cents`. Aqui nada é recalculado por conta própria: o valor
 * mostrado é o do banco, e a conta aberta só organiza os componentes na ordem
 * em que o lojista lê. Se os componentes não somarem o valor do banco, o
 * resultado é `inconsistent` e a tela se recusa a mostrar um número.
 *
 * Tudo em centavos inteiros.
 */
import { CHANNEL_LABELS, type MarginChannel } from "./margin-schema";

/** Resposta de `margin_order` (um item de `margin_rows` com linhas, devoluções e regra). */
export interface MarginOrderPayload {
  margin_id: string;
  source_type: string;
  channel: MarginChannel;
  reference: string;
  sold_at: string;
  status: string;
  captured_late: boolean;
  has_rule: boolean;
  withheld: boolean;
  gross_cents: number;
  discount_cents: number;
  shipping_charged_cents: number;
  returned_cents: number;
  net_revenue_cents: number;
  cost_cents: number;
  missing_cost_lines: number;
  commission_cents: number;
  fixed_fee_cents: number;
  shipping_cost_cents: number;
  contribution_cents: number;
  lines: Array<{
    id: string;
    position: number;
    origin: "sale" | "exchange";
    product_id: string | null;
    variant_id: string | null;
    label: string;
    sku: string | null;
    quantity: number;
    unit_price_cents: number;
    unit_cost_cents: number | null;
    returned_quantity: number;
    restocked_quantity: number;
  }> | null;
}

export type SaleProfitStatus = "active" | "cancelled" | "refunded";

export interface MissingCostItem {
  lineId: string;
  label: string;
  sku: string | null;
  /** Quantidade que ainda conta para o custo (vendida menos a que voltou ao estoque). */
  quantity: number;
  productId: string | null;
}

export interface ProfitRow {
  key: "items" | "discount" | "shipping_charged" | "returned" | "net_revenue" | "cost" | "fees" | "shipping_cost" | "profit";
  label: string;
  /** Sinal mostrado ao lado do valor: o que entra (+), o que sai (−) e o resultado (=). */
  sign: "+" | "−" | "=";
  cents: number;
  /** Linha que só aparece quando há valor (desconto, devolução). */
  hideWhenZero: boolean;
}

export interface SaleProfit {
  state: "ok";
  status: SaleProfitStatus;
  channelLabel: string;
  reference: string;
  profitCents: number;
  /** "profit" quando sobrou, "loss" quando faltou, "even" quando fechou no zero. */
  outcome: "profit" | "loss" | "even";
  rows: ProfitRow[];
  /** Itens sem custo: o lucro mostrado está acima do real. */
  missingCostItems: MissingCostItem[];
  missingCostCount: number;
  lateCapture: boolean;
  withoutFeeRule: boolean;
  /** Margem sobre a receita líquida, só quando há receita. */
  marginPercent: string | null;
}

export type SaleProfitResult =
  | SaleProfit
  | { state: "inconsistent" };

const int = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

export function isSaleProfitStatus(value: string): value is SaleProfitStatus {
  return value === "active" || value === "cancelled" || value === "refunded";
}

/**
 * Organiza o que o banco devolveu em conta aberta.
 * Receita líquida = itens − desconto + frete cobrado − devoluções
 * Sobrou = receita líquida − custo − taxas do canal − frete pago pela loja
 */
export function buildSaleProfit(payload: MarginOrderPayload): SaleProfitResult {
  const items = int(payload.gross_cents);
  const discount = int(payload.discount_cents);
  const shippingCharged = int(payload.shipping_charged_cents);
  const returned = int(payload.returned_cents);
  const netRevenue = int(payload.net_revenue_cents);
  const cost = int(payload.cost_cents);
  const fees = int(payload.commission_cents) + int(payload.fixed_fee_cents);
  const shippingCost = int(payload.shipping_cost_cents);
  const profit = int(payload.contribution_cents);

  // O banco é a fonte da verdade; se os componentes não fecham, melhor não mostrar número.
  if (items - discount + shippingCharged - returned !== netRevenue || netRevenue - cost - fees - shippingCost !== profit) {
    return { state: "inconsistent" };
  }
  if (!isSaleProfitStatus(payload.status)) return { state: "inconsistent" };

  const missingCostItems: MissingCostItem[] = (payload.lines ?? [])
    .filter((l) => l.unit_cost_cents === null && l.quantity > l.restocked_quantity)
    .map((l) => ({
      lineId: l.id,
      label: l.label,
      sku: l.sku,
      quantity: l.quantity - l.restocked_quantity,
      productId: l.product_id,
    }));

  const rows: ProfitRow[] = [
    { key: "items", label: "Itens vendidos", sign: "+", cents: items, hideWhenZero: false },
    { key: "discount", label: "Desconto dado", sign: "−", cents: discount, hideWhenZero: true },
    { key: "shipping_charged", label: "Frete cobrado do cliente", sign: "+", cents: shippingCharged, hideWhenZero: true },
    { key: "returned", label: "Devolvido pelo cliente", sign: "−", cents: returned, hideWhenZero: true },
    { key: "net_revenue", label: "Receita líquida", sign: "=", cents: netRevenue, hideWhenZero: false },
    { key: "cost", label: "Custo dos itens", sign: "−", cents: cost, hideWhenZero: false },
    { key: "fees", label: "Taxas do canal", sign: "−", cents: fees, hideWhenZero: true },
    { key: "shipping_cost", label: "Frete que a loja paga", sign: "−", cents: shippingCost, hideWhenZero: true },
    { key: "profit", label: "Sobrou", sign: "=", cents: profit, hideWhenZero: false },
  ];

  return {
    state: "ok",
    status: payload.status,
    channelLabel: CHANNEL_LABELS[payload.channel] ?? payload.channel,
    reference: payload.reference,
    profitCents: profit,
    outcome: profit > 0 ? "profit" : profit < 0 ? "loss" : "even",
    rows,
    missingCostItems,
    // O banco conta linhas sem custo; a lista acima é a mesma regra, item a item.
    missingCostCount: int(payload.missing_cost_lines),
    lateCapture: Boolean(payload.captured_late),
    withoutFeeRule: !payload.has_rule,
    marginPercent: netRevenue > 0 ? `${((profit / netRevenue) * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : null,
  };
}

/** Frase da manchete, sempre com o valor em reais. */
export function profitHeadline(profit: SaleProfit, format: (cents: number) => string): string {
  if (profit.status === "cancelled") return "Venda cancelada: não entra no lucro";
  if (profit.status === "refunded") return "Venda estornada: não entra no lucro";
  if (profit.outcome === "loss") return `Nesta venda faltou ${format(-profit.profitCents)}`;
  if (profit.outcome === "even") return `Nesta venda sobrou ${format(0)}`;
  return `Nesta venda sobrou ${format(profit.profitCents)}`;
}

/** "Falta o custo de 1 item" / "Falta o custo de 3 itens". */
export function missingCostMessage(count: number): string | null {
  if (count <= 0) return null;
  return `Falta o custo de ${count} ${count === 1 ? "item" : "itens"}`;
}
