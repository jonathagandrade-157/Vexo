/**
 * Calculadora de preço e lucro por canal (JON-273 B). Funções puras, sem I/O, todas em centavos inteiros e pontos-base
 * (1% = 100 bps). Nada aqui é verdade "oficial" de marketplace: comissão, taxa fixa, frete e faixas vêm das regras que o
 * lojista cadastrou em Margem (ou das predefinições que ele edita) e sempre chegam como argumento.
 *
 *   lucro  = preço − custo − embalagem − outros − comissão − imposto − anúncios − taxa fixa − frete pago pelo vendedor
 *   margem = lucro ÷ preço          markup = preço ÷ custo
 *   preço para a margem m = (custo + embalagem + outros + taxa fixa + frete) ÷ (1 − comissão% − imposto% − anúncios% − m%)
 *
 * Cada item percentual é arredondado ao centavo (meio para cima) separadamente, para que a cascata mostrada some exatamente
 * o lucro. Por isso o preço sugerido passa por uma conferência: sobe centavo a centavo até a margem pedida ser de fato
 * atingida na conta arredondada.
 */

export interface CalcCosts {
  costCents: number;
  packagingCents: number;
  otherCents: number;
  taxBps: number;
  adsBps: number;
}

/** O que o canal cobra. `shippingCents` é o frete que o VENDEDOR paga por pedido. */
export interface ChannelParams {
  commissionBps: number;
  fixedFeeCents: number;
  shippingCents: number;
}

/** Faixa de preço de um canal: dentro dela, os campos informados substituem os do canal. `toCents` nulo = sem teto. */
export interface PriceBand {
  fromCents: number;
  toCents: number | null;
  commissionBps?: number;
  fixedFeeCents?: number;
  shippingCents?: number;
}

export interface Breakdown {
  priceCents: number;
  costCents: number;
  packagingCents: number;
  otherCents: number;
  commissionCents: number;
  taxCents: number;
  adsCents: number;
  fixedFeeCents: number;
  shippingCents: number;
  profitCents: number;
  /** lucro ÷ preço em pontos-base arredondados; nulo com preço zero. */
  marginBps: number | null;
  /** preço ÷ custo; nulo com custo zero. */
  markup: number | null;
  /** Parâmetros do canal realmente usados (já com a faixa aplicada). */
  params: ChannelParams;
}

export type PriceResult =
  | { ok: true; priceCents: number; breakdown: Breakdown }
  | { ok: false; reason: "impossible" | "no_cost" | "invalid" };

export type RoundingMode = "none" | "90" | "99";

const MAX_PRICE_CENTS = 100_000_000_000;

function percentOf(priceCents: number, bps: number): number {
  return Math.floor((priceCents * bps + 5000) / 10000);
}

/** Parâmetros do canal no preço dado: a faixa que contém o preço substitui os campos que ela define. */
export function paramsAt(base: ChannelParams, bands: readonly PriceBand[], priceCents: number): ChannelParams {
  const band = bands.find((candidate) => priceCents >= candidate.fromCents && (candidate.toCents === null || priceCents < candidate.toCents));
  return {
    commissionBps: band?.commissionBps ?? base.commissionBps,
    fixedFeeCents: band?.fixedFeeCents ?? base.fixedFeeCents,
    shippingCents: band?.shippingCents ?? base.shippingCents,
  };
}

/** Cascata completa para um preço, com a faixa já aplicada. */
export function computeBreakdown(priceCents: number, costs: CalcCosts, base: ChannelParams, bands: readonly PriceBand[] = []): Breakdown {
  const params = paramsAt(base, bands, priceCents);
  const commissionCents = percentOf(priceCents, params.commissionBps);
  const taxCents = percentOf(priceCents, costs.taxBps);
  const adsCents = percentOf(priceCents, costs.adsBps);
  const profitCents = priceCents - costs.costCents - costs.packagingCents - costs.otherCents - commissionCents - taxCents - adsCents - params.fixedFeeCents - params.shippingCents;
  return {
    priceCents,
    costCents: costs.costCents,
    packagingCents: costs.packagingCents,
    otherCents: costs.otherCents,
    commissionCents,
    taxCents,
    adsCents,
    fixedFeeCents: params.fixedFeeCents,
    shippingCents: params.shippingCents,
    profitCents,
    marginBps: priceCents > 0 ? Math.round((profitCents * 10000) / priceCents) : null,
    markup: costs.costCents > 0 ? priceCents / costs.costCents : null,
    params,
  };
}

function validCosts(costs: CalcCosts, params: ChannelParams): boolean {
  const values = [costs.costCents, costs.packagingCents, costs.otherCents, costs.taxBps, costs.adsBps, params.commissionBps, params.fixedFeeCents, params.shippingCents];
  return values.every((value) => Number.isSafeInteger(value) && value >= 0);
}

/** A margem pedida foi atingida na conta arredondada? (comparação inteira, sem ponto flutuante) */
function meets(breakdown: Breakdown, targetBps: number): boolean {
  return breakdown.profitCents * 10000 >= targetBps * breakdown.priceCents;
}

/**
 * Menor preço, em uma região de preços com parâmetros fixos, que atinge a margem. `null` se não couber na região.
 * A busca começa um pouco ABAIXO do valor contínuo: o arredondamento por item pode render até ~1,5 centavo a favor, o que
 * desloca o ponto de equilíbrio em no máximo 2 ÷ (denominador) reais; sem essa folga um preço menor, que também serve, ficaria de fora.
 */
function priceInRegion(costs: CalcCosts, params: ChannelParams, targetBps: number, fromCents: number, toCents: number | null): number | null {
  const denominator = 10000 - params.commissionBps - costs.taxBps - costs.adsBps - targetBps;
  if (denominator <= 0) return null;
  const fixed = costs.costCents + costs.packagingCents + costs.otherCents + params.fixedFeeCents + params.shippingCents;
  const slack = Math.ceil(20000 / denominator) + 1;
  let price = Math.max(fromCents, 1, Math.ceil((fixed * 10000) / denominator) - slack);
  const steps = 2 * slack + 100;
  for (let step = 0; step < steps; step += 1) {
    if (toCents !== null && price >= toCents) return null;
    if (price > MAX_PRICE_CENTS) return null;
    if (meets(computeBreakdown(price, costs, params), targetBps)) return price;
    price += 1;
  }
  return null;
}

/** Regiões de preço com os parâmetros de cada uma: o que vem antes da primeira faixa usa o canal puro. */
function regions(base: ChannelParams, bands: readonly PriceBand[]): { fromCents: number; toCents: number | null; params: ChannelParams }[] {
  const ordered = [...bands].sort((a, b) => a.fromCents - b.fromCents);
  const result: { fromCents: number; toCents: number | null; params: ChannelParams }[] = [];
  const firstFrom = ordered[0]?.fromCents ?? null;
  if (firstFrom === null || firstFrom > 0) result.push({ fromCents: 0, toCents: firstFrom, params: base });
  for (const band of ordered) result.push({ fromCents: band.fromCents, toCents: band.toCents, params: paramsAt(base, [band], band.fromCents) });
  return result;
}

/** Sobe o preço até o próximo que termina em ,90 ou ,99 (nunca desce: a margem pedida não pode cair). */
export function roundUpToEnding(priceCents: number, mode: RoundingMode): number {
  if (mode === "none") return priceCents;
  const ending = mode === "90" ? 90 : 99;
  const base = priceCents - (priceCents % 100);
  const candidate = base + ending;
  return candidate >= priceCents ? candidate : candidate + 100;
}

/**
 * Preço para a margem desejada (em pontos-base sobre o preço). Considera as faixas: escolhe o MENOR preço que atinge a margem
 * com os parâmetros da faixa em que ele cai. Com arredondamento, sobe para o próximo ,90 ou ,99 e confere de novo (o degrau
 * pode cair numa faixa mais cara).
 */
export function priceForMargin(
  costs: CalcCosts,
  base: ChannelParams,
  targetMarginBps: number,
  options: { bands?: readonly PriceBand[]; rounding?: RoundingMode } = {},
): PriceResult {
  const bands = options.bands ?? [];
  if (!validCosts(costs, base) || !Number.isSafeInteger(targetMarginBps) || targetMarginBps < 0 || targetMarginBps >= 10000) return { ok: false, reason: "invalid" };
  const fixedFloor = costs.costCents + costs.packagingCents + costs.otherCents + base.fixedFeeCents + base.shippingCents;
  if (fixedFloor === 0 && bands.length === 0) return { ok: false, reason: "no_cost" };

  let best: number | null = null;
  for (const region of regions(base, bands)) {
    const found = priceInRegion(costs, region.params, targetMarginBps, region.fromCents, region.toCents);
    if (found !== null && (best === null || found < best)) best = found;
  }
  if (best === null) return { ok: false, reason: "impossible" };

  let price = best;
  const rounding = options.rounding ?? "none";
  if (rounding !== "none") {
    price = roundUpToEnding(best, rounding);
    for (let step = 0; step < 100 && !meets(computeBreakdown(price, costs, base, bands), targetMarginBps); step += 1) price = roundUpToEnding(price + 1, rounding);
    if (!meets(computeBreakdown(price, costs, base, bands), targetMarginBps)) return { ok: false, reason: "impossible" };
  }
  return { ok: true, priceCents: price, breakdown: computeBreakdown(price, costs, base, bands) };
}

export type MarginLevel = "loss" | "low" | "good";

/** Semáforo: vermelho = prejuízo; amarelo = abaixo do mínimo do lojista; verde = a partir do mínimo. */
export function marginLevel(breakdown: Pick<Breakdown, "profitCents" | "marginBps">, minimumBps: number): MarginLevel {
  if (breakdown.profitCents < 0) return "loss";
  if (breakdown.marginBps === null || breakdown.marginBps < minimumBps) return "low";
  return "good";
}

export interface BandNotice {
  /** Início da faixa de preço que está logo acima ou abaixo do preço dado. */
  boundaryCents: number;
  side: "above" | "below";
  /** Um centavo antes da divisa e exatamente nela, cada um com os parâmetros da respectiva faixa. */
  justBelow: Breakdown;
  atBoundary: Breakdown;
}

/** Quão perto da divisa o preço precisa estar para o aviso aparecer (proporção do valor da divisa). */
export const BAND_NOTICE_RATIO = 0.05;

/** Aviso de "preço logo acima ou abaixo da faixa": mostra o resultado dos dois lados da divisa mais próxima. */
export function bandNotice(priceCents: number, costs: CalcCosts, base: ChannelParams, bands: readonly PriceBand[]): BandNotice | null {
  let nearest: number | null = null;
  for (const band of bands) {
    const boundary = band.fromCents;
    if (boundary <= 0) continue;
    const distance = Math.abs(priceCents - boundary);
    if (distance > Math.max(100, Math.round(boundary * BAND_NOTICE_RATIO))) continue;
    if (nearest === null || distance < Math.abs(priceCents - nearest)) nearest = boundary;
  }
  if (nearest === null) return null;
  return {
    boundaryCents: nearest,
    side: priceCents >= nearest ? "above" : "below",
    justBelow: computeBreakdown(nearest - 1, costs, base, bands),
    atBoundary: computeBreakdown(nearest, costs, base, bands),
  };
}

export type CalcMode = { kind: "price"; priceCents: number } | { kind: "margin"; marginBps: number; rounding: RoundingMode };

export interface ChannelConfig {
  key: string;
  label: string;
  params: ChannelParams;
  bands: readonly PriceBand[];
}

export interface ChannelComparison {
  key: string;
  label: string;
  result: PriceResult;
}

/** A mesma peça em cada canal: com o preço dado mostra o lucro; com a margem pedida, o preço sugerido e o lucro. */
export function compareChannels(costs: CalcCosts, channels: readonly ChannelConfig[], mode: CalcMode): ChannelComparison[] {
  return channels.map((channel) => {
    if (mode.kind === "price") {
      const valid = validCosts(costs, channel.params) && Number.isSafeInteger(mode.priceCents) && mode.priceCents > 0;
      return { key: channel.key, label: channel.label, result: valid ? { ok: true as const, priceCents: mode.priceCents, breakdown: computeBreakdown(mode.priceCents, costs, channel.params, channel.bands) } : { ok: false as const, reason: "invalid" as const } };
    }
    return { key: channel.key, label: channel.label, result: priceForMargin(costs, channel.params, mode.marginBps, { bands: channel.bands, rounding: mode.rounding }) };
  });
}
