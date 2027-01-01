/**
 * JON-266 K4 — nota de saúde da loja (0 a 100), conta pura e testada.
 *
 * Só usa dado que o MASTER já lê pela RLS (pedidos do site e de marketplace, produtos, canais, cobranças, cadastro).
 * Vendas do BALCÃO (`pos_sales`) NÃO entram: a tabela não tem política de leitura para a plataforma. Isso é dito na tela
 * ("precisa de RPC na janela") e a frase do motivo fala em "pedidos online", nunca em "vendas", para não acusar de parada
 * uma loja que só vende no balcão. Último acesso também fica de fora (exigiria ler `auth.users`).
 *
 * FÓRMULA. Cada sinal tem um peso (somam 100) e devolve uma perda entre 0 e o peso. Nota = 100 − perdas.
 * Sinal sem dado (`null`) não perde nada e sai da conta: a nota é reescalada pelos pesos que tinham dado, então "não sei"
 * nunca esconde problema nem inventa um.
 *
 *   sinal                              peso   perda
 *   vendas 30d contra 30d anteriores    25    25 × min(1, queda ÷ 50%)   (queda = (anterior − atual) ÷ anterior; alta = 0)
 *                                              sem venda nos dois períodos: 25 se a loja tem 30 dias ou mais, senão 0
 *   dias desde o último pedido          20    20 × clamp((dias − 7) ÷ 23, 0, 1)   (7 dias ou menos = 0; 30 ou mais = 20)
 *                                              sem pedido algum: conta os dias desde o cadastro (loja nova tem carência)
 *   pedidos atrasados sem envio         15    15 × min(n, 5) ÷ 5
 *   produtos ativos                     15    0 → 15; 1–2 → 8; 3–4 → 4; 5 ou mais → 0
 *   canal com erro                      10    10 se algum canal precisa reconectar ou falhou ao sincronizar
 *   cobrança falhada                    10    10 se há cobrança que falhou nos últimos 30 dias ou assinatura em atraso
 *   cadastro incompleto                  5    5 se o onboarding não terminou e a loja tem 7 dias ou mais
 *
 * Faixas: 75 a 100 Saudável · 50 a 74 Atenção · 0 a 49 Em risco.
 */

export const HEALTH_BANDS = ["healthy", "attention", "risk"] as const;
export type HealthBand = (typeof HEALTH_BANDS)[number];

export const HEALTH_BAND_LABELS: Record<HealthBand, string> = {
  healthy: "Saudável",
  attention: "Atenção",
  risk: "Em risco",
};

/** Valores usados na URL (`?saude=`). */
export const HEALTH_BAND_SLUGS: Record<HealthBand, string> = { healthy: "saudavel", attention: "atencao", risk: "risco" };

export function healthBandFromSlug(value: string | undefined | null): HealthBand | null {
  return HEALTH_BANDS.find((band) => HEALTH_BAND_SLUGS[band] === value) ?? null;
}

export const HEALTH_SIGNALS = ["sales_trend", "recency", "overdue_orders", "active_products", "channel_error", "failed_billing", "onboarding"] as const;
export type HealthSignal = (typeof HEALTH_SIGNALS)[number];

export const HEALTH_WEIGHTS: Record<HealthSignal, number> = {
  sales_trend: 25,
  recency: 20,
  overdue_orders: 15,
  active_products: 15,
  channel_error: 10,
  failed_billing: 10,
  onboarding: 5,
};

export const HEALTH_SIGNAL_LABELS: Record<HealthSignal, string> = {
  sales_trend: "Pedidos online: últimos 30 dias contra os 30 anteriores",
  recency: "Dias desde o último pedido online",
  overdue_orders: "Pedidos atrasados sem envio",
  active_products: "Produtos ativos",
  channel_error: "Canal com erro",
  failed_billing: "Cobrança falhada ou em atraso",
  onboarding: "Cadastro completo",
};

/** Limites da conta, em um lugar só (o teste e a tela leem daqui). */
export const HEALTH_RULES = {
  newStoreGraceDays: 7,
  salesFullPenaltyDrop: 0.5,
  matureStoreDays: 30,
  recencyFreeDays: 7,
  recencyFullDays: 30,
  overdueMaxOrders: 5,
  /** Pedido pago há mais de N dias que ainda não foi enviado conta como atrasado. */
  overdueAfterDays: 3,
  /** Janela de pedidos lida por loja. Sem pedido nela, a recência fala em "mais de 60 dias". */
  lookbackDays: 60,
  bandHealthyFrom: 75,
  bandAttentionFrom: 50,
} as const;

export interface HealthInput {
  /** Dias desde o cadastro da loja (`tenants.created_at`). */
  ageDays: number;
  /** Valor vendido (site + marketplace, sem cancelados) nos últimos 30 dias, em centavos; `null` = sem dado. */
  salesCurrentCents: number | null;
  /** Idem, nos 30 dias anteriores a esses. */
  salesPreviousCents: number | null;
  /** Dias desde o último pedido online; `null` quando não há pedido na janela lida (a conta usa a idade da loja, até 60 dias). */
  daysSinceLastOrder: number | null;
  /** `false` = não foi possível consultar os pedidos (leitura cortada): recência e vendas saem da conta. */
  ordersKnown: boolean;
  overdueOrders: number | null;
  activeProducts: number | null;
  channelError: boolean | null;
  failedBilling: boolean | null;
  onboardingComplete: boolean | null;
}

export interface HealthSignalResult {
  signal: HealthSignal;
  weight: number;
  /** Quanto da nota esse sinal tirou (0 a peso). `null` = sem dado, fora da conta. */
  penalty: number | null;
  /** Frase curta, pronta para a tela, só quando o sinal tirou nota. */
  reason: string | null;
}

export interface HealthResult {
  /** 0 a 100, inteiro. */
  score: number;
  band: HealthBand;
  /** Motivo principal (o sinal que mais tirou nota) ou `null` quando nada tirou. */
  mainReason: string | null;
  signals: HealthSignalResult[];
  /** Sinais que ficaram fora da conta por falta de dado. */
  missing: HealthSignal[];
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

export function healthBand(score: number): HealthBand {
  if (score >= HEALTH_RULES.bandHealthyFrom) return "healthy";
  if (score >= HEALTH_RULES.bandAttentionFrom) return "attention";
  return "risk";
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function salesSignal(input: HealthInput): HealthSignalResult {
  const weight = HEALTH_WEIGHTS.sales_trend;
  const { salesCurrentCents: current, salesPreviousCents: previous } = input;
  if (!input.ordersKnown || current === null || previous === null) return { signal: "sales_trend", weight, penalty: null, reason: null };
  if (previous === 0 && current === 0) {
    // Loja madura sem nenhum pedido nos 60 dias: perda cheia. Loja com menos de 30 dias ainda está começando.
    if (input.ageDays < HEALTH_RULES.matureStoreDays) return { signal: "sales_trend", weight, penalty: 0, reason: null };
    return { signal: "sales_trend", weight, penalty: weight, reason: "sem pedidos online nos últimos 60 dias" };
  }
  if (previous === 0 || current >= previous) return { signal: "sales_trend", weight, penalty: 0, reason: null };
  const drop = (previous - current) / previous;
  const penalty = weight * clamp01(drop / HEALTH_RULES.salesFullPenaltyDrop);
  return { signal: "sales_trend", weight, penalty, reason: `pedidos online caíram ${Math.round(drop * 100)}% contra os 30 dias anteriores` };
}

function recencySignal(input: HealthInput): HealthSignalResult {
  const weight = HEALTH_WEIGHTS.recency;
  if (!input.ordersKnown) return { signal: "recency", weight, penalty: null, reason: null };
  const beyondLookback = input.daysSinceLastOrder === null && input.ageDays > HEALTH_RULES.lookbackDays;
  const days = beyondLookback ? HEALTH_RULES.lookbackDays : (input.daysSinceLastOrder ?? input.ageDays);
  const span = HEALTH_RULES.recencyFullDays - HEALTH_RULES.recencyFreeDays;
  const penalty = weight * clamp01((days - HEALTH_RULES.recencyFreeDays) / span);
  const reason =
    penalty > 0
      ? beyondLookback
        ? `sem pedido online há mais de ${HEALTH_RULES.lookbackDays} dias`
        : input.daysSinceLastOrder === null
          ? `nenhum pedido online desde o cadastro, há ${plural(days, "dia", "dias")}`
          : `sem pedido online há ${plural(days, "dia", "dias")}`
      : null;
  return { signal: "recency", weight, penalty, reason };
}

function overdueSignal(input: HealthInput): HealthSignalResult {
  const weight = HEALTH_WEIGHTS.overdue_orders;
  if (input.overdueOrders === null) return { signal: "overdue_orders", weight, penalty: null, reason: null };
  const n = Math.max(0, input.overdueOrders);
  const penalty = (weight * Math.min(n, HEALTH_RULES.overdueMaxOrders)) / HEALTH_RULES.overdueMaxOrders;
  return { signal: "overdue_orders", weight, penalty, reason: n > 0 ? `${plural(n, "pedido atrasado", "pedidos atrasados")} sem envio` : null };
}

function productsSignal(input: HealthInput): HealthSignalResult {
  const weight = HEALTH_WEIGHTS.active_products;
  if (input.activeProducts === null) return { signal: "active_products", weight, penalty: null, reason: null };
  const n = Math.max(0, input.activeProducts);
  const penalty = n === 0 ? weight : n <= 2 ? 8 : n <= 4 ? 4 : 0;
  const reason = n === 0 ? "nenhum produto ativo" : penalty > 0 ? `só ${plural(n, "produto ativo", "produtos ativos")}` : null;
  return { signal: "active_products", weight, penalty, reason };
}

function flagSignal(signal: "channel_error" | "failed_billing", value: boolean | null, reason: string): HealthSignalResult {
  const weight = HEALTH_WEIGHTS[signal];
  if (value === null) return { signal, weight, penalty: null, reason: null };
  return { signal, weight, penalty: value ? weight : 0, reason: value ? reason : null };
}

function onboardingSignal(input: HealthInput): HealthSignalResult {
  const weight = HEALTH_WEIGHTS.onboarding;
  if (input.onboardingComplete === null) return { signal: "onboarding", weight, penalty: null, reason: null };
  const late = !input.onboardingComplete && input.ageDays >= HEALTH_RULES.newStoreGraceDays;
  return { signal: "onboarding", weight, penalty: late ? weight : 0, reason: late ? "cadastro da loja incompleto" : null };
}

export function computeHealth(input: HealthInput): HealthResult {
  const signals: HealthSignalResult[] = [
    salesSignal(input),
    recencySignal(input),
    overdueSignal(input),
    productsSignal(input),
    flagSignal("channel_error", input.channelError, "canal de venda com erro"),
    flagSignal("failed_billing", input.failedBilling, "cobrança da assinatura falhou ou está em atraso"),
    onboardingSignal(input),
  ];
  const known = signals.filter((s) => s.penalty !== null);
  const knownWeight = known.reduce((sum, s) => sum + s.weight, 0);
  const lost = known.reduce((sum, s) => sum + (s.penalty ?? 0), 0);
  // Sem nenhum sinal com dado não há o que avaliar: nota cheia seria mentira, então a nota sai neutra no limite do "Atenção".
  const score = knownWeight === 0 ? HEALTH_RULES.bandAttentionFrom : Math.round(100 - (100 * lost) / knownWeight);
  const worst = known.filter((s) => (s.penalty ?? 0) > 0 && s.reason).sort((a, b) => (b.penalty ?? 0) - (a.penalty ?? 0))[0];
  return {
    score,
    band: healthBand(score),
    mainReason: worst?.reason ?? null,
    signals,
    missing: signals.filter((s) => s.penalty === null).map((s) => s.signal),
  };
}

/** Ordem de "mais urgente primeiro": menor nota; empate pelo nome, para a lista nunca pular de lugar entre recargas. */
export function sortByHealth<T extends { score: number; name: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => a.score - b.score || a.name.localeCompare(b.name, "pt-BR"));
}

export function countBands(scores: readonly number[]): Record<HealthBand, number> {
  const out: Record<HealthBand, number> = { healthy: 0, attention: 0, risk: 0 };
  for (const score of scores) out[healthBand(score)] += 1;
  return out;
}
