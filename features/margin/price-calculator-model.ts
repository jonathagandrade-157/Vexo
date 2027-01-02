/**
 * Calculadora de preço (JON-273 B): ponte entre o que a pessoa digita (texto) e a conta pura em centavos, mais as predefinições
 * de faixa e a guarda das cotações no navegador. Puro: nada de React, rede nem `window` aqui (o armazenamento recebe o `Storage`).
 *
 * As predefinições NÃO são a "tabela oficial" de nenhum marketplace: são um ponto de partida com data e fonte, e o lojista corrige.
 * As fontes divergem e mudam (o custo fixo do Mercado Livre abaixo de R$ 79 passou a depender de peso e dimensões em mar/2026),
 * então onde não há número confiável o campo fica em branco e a tela avisa, em vez de inventar.
 */
import { parseAmountToCents } from "@/features/finance/finance-schema";
import { parsePercentToBps, type MarginChannel } from "@/features/margin/margin-schema";
import type { CalcCosts, ChannelConfig, PriceBand } from "@/features/margin/price-calculator";

export const REFERENCE_DATE_LABEL = "31/12/2026";
export const DEFAULT_MINIMUM_MARGIN_BPS = 1000;
export const MAX_SAVED_QUOTES = 10;

export interface BandInput {
  /** Preço (R$) a partir do qual a faixa vale, inclusive. */
  from: string;
  commission: string;
  fixedFee: string;
  shipping: string;
}

export type ChannelSource = "rule" | "reference" | "empty";

export interface ChannelInput {
  key: MarginChannel;
  label: string;
  commission: string;
  fixedFee: string;
  shipping: string;
  bands: BandInput[];
  source: ChannelSource;
  /** Texto curto sobre a origem dos números (regra de Margem com a data, ou referência com a data e a fonte). */
  note: string;
}

const MARKETPLACES: readonly MarginChannel[] = ["mercadolivre", "shopee", "tiktokshop"];

export function isMarketplace(channel: MarginChannel): boolean {
  return MARKETPLACES.includes(channel);
}

/** Centavos a partir de texto em reais; vazio = 0; negativo ou inválido = null. */
export function parseMoneyField(raw: string): number | null {
  if (!raw.trim()) return 0;
  const cents = parseAmountToCents(raw);
  return cents === null || cents < 0 ? null : cents;
}

/** Pontos-base a partir de "14", "14,5%"; vazio = 0; inválido = null. */
export function parsePercentField(raw: string): number | null {
  if (!raw.trim()) return 0;
  return parsePercentToBps(raw);
}

/** Campo opcional da faixa: vazio herda o valor do canal (undefined); inválido = null. */
function optionalMoney(raw: string): number | undefined | null {
  return raw.trim() ? parseMoneyField(raw) : undefined;
}
function optionalPercent(raw: string): number | undefined | null {
  return raw.trim() ? parsePercentField(raw) : undefined;
}

export function centsToInput(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
}

export function bpsToInput(bps: number): string {
  return (bps / 100).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 2, useGrouping: false });
}

export interface CostsParse {
  ok: true;
  costs: CalcCosts;
}
export type ParseResult<T> = { ok: true; value: T } | { ok: false; field: string };

export interface CostsInput {
  cost: string;
  packaging: string;
  other: string;
  tax: string;
  ads: string;
}

export function parseCosts(input: CostsInput): ParseResult<CalcCosts> {
  const costCents = parseMoneyField(input.cost);
  if (costCents === null) return { ok: false, field: "cost" };
  const packagingCents = parseMoneyField(input.packaging);
  if (packagingCents === null) return { ok: false, field: "packaging" };
  const otherCents = parseMoneyField(input.other);
  if (otherCents === null) return { ok: false, field: "other" };
  const taxBps = parsePercentField(input.tax);
  if (taxBps === null) return { ok: false, field: "tax" };
  const adsBps = parsePercentField(input.ads);
  if (adsBps === null) return { ok: false, field: "ads" };
  return { ok: true, value: { costCents, packagingCents, otherCents, taxBps, adsBps } };
}

/** Canal digitado → configuração da conta. Faixas ordenadas; cada uma termina onde a próxima começa. */
export function parseChannel(input: ChannelInput): ParseResult<ChannelConfig> {
  const commissionBps = parsePercentField(input.commission);
  if (commissionBps === null) return { ok: false, field: "commission" };
  const fixedFeeCents = parseMoneyField(input.fixedFee);
  if (fixedFeeCents === null) return { ok: false, field: "fixedFee" };
  const shippingCents = parseMoneyField(input.shipping);
  if (shippingCents === null) return { ok: false, field: "shipping" };

  const parsed: { fromCents: number; commissionBps?: number; fixedFeeCents?: number; shippingCents?: number }[] = [];
  for (const band of input.bands) {
    const fromCents = parseMoneyField(band.from);
    const commission = optionalPercent(band.commission);
    const fixedFee = optionalMoney(band.fixedFee);
    const shipping = optionalMoney(band.shipping);
    if (fromCents === null || commission === null || fixedFee === null || shipping === null) return { ok: false, field: "bands" };
    parsed.push({ fromCents, commissionBps: commission, fixedFeeCents: fixedFee, shippingCents: shipping });
  }
  parsed.sort((a, b) => a.fromCents - b.fromCents);
  if (parsed.some((band, index) => index > 0 && band.fromCents === parsed[index - 1]!.fromCents)) return { ok: false, field: "bands" };
  const bands: PriceBand[] = parsed.map((band, index) => ({ ...band, toCents: parsed[index + 1]?.fromCents ?? null }));
  return { ok: true, value: { key: input.key, label: input.label, params: { commissionBps, fixedFeeCents, shippingCents }, bands } };
}

/** Marketplace sem nenhuma taxa preenchida: o lucro daria alto demais, então a tela pede o preenchimento em vez de mostrar. */
export function isChannelIncomplete(input: ChannelInput): boolean {
  if (!isMarketplace(input.key)) return false;
  const empty = (value: string) => !value.trim() || parseMoneyField(value) === 0;
  const bandsEmpty = input.bands.every((band) => empty(band.commission) && empty(band.fixedFee) && empty(band.shipping));
  return empty(input.commission) && empty(input.fixedFee) && empty(input.shipping) && bandsEmpty;
}

const band = (from: string, commission: string, fixedFee: string, shipping = ""): BandInput => ({ from, commission, fixedFee, shipping });

/**
 * Faixas de referência (só estrutura e, onde houve número publicado consistente, o número). Conferir sempre no painel do
 * marketplace. Shopee: tabela citada por blogs e calculadoras de terceiros, vigente desde 01/10/2026, que diverge entre as fontes
 * e entre CPF e CNPJ. Mercado Livre: só a divisa de R$ 79 (custo fixo abaixo, frete grátis a partir), sem valores.
 */
export function referenceBands(channel: MarginChannel): BandInput[] {
  if (channel === "shopee") return [band("0", "20", "4,50"), band("80", "14", "16"), band("100", "14", "20"), band("200", "14", "26")];
  if (channel === "mercadolivre") return [band("0", "", ""), band("79", "", "", "")];
  return [];
}

export function referenceNote(channel: MarginChannel): string {
  if (channel === "shopee") {
    return `Valores de referência de ${REFERENCE_DATE_LABEL} (tabela de blogs e calculadoras, vigente desde 01/10/2026; as fontes divergem e mudam). Confira no painel da Shopee, inclusive CPF ou CNPJ.`;
  }
  if (channel === "mercadolivre") {
    return `Só a divisa de R$ 79 é referência (${REFERENCE_DATE_LABEL}). O custo fixo abaixo dela passou a depender de peso e dimensões em mar/2026 e o frete grátis a partir dela depende da reputação: preencha com o Simulador de Custos do Mercado Livre.`;
  }
  return `Sem valores de referência para este canal (${REFERENCE_DATE_LABEL}). Preencha com o painel do canal.`;
}

export interface RuleInput {
  channel: MarginChannel;
  commissionBps: number;
  fixedFeeCents: number;
  shippingCostCents: number;
  validFrom: string;
}

/** Canal inicial: a regra do lojista em Margem, se houver; senão a referência (marketplaces) ou nada (site e balcão). */
export function initialChannel(key: MarginChannel, label: string, rule: RuleInput | null, formatDate: (iso: string) => string): ChannelInput {
  if (rule) {
    return {
      key,
      label,
      commission: bpsToInput(rule.commissionBps),
      fixedFee: centsToInput(rule.fixedFeeCents),
      shipping: centsToInput(rule.shippingCostCents),
      bands: [],
      source: "rule",
      note: `Sua regra de Margem, vigente desde ${formatDate(rule.validFrom)}. Mudar aqui só vale para esta simulação.`,
    };
  }
  if (isMarketplace(key)) {
    const reference = referenceBands(key);
    const first = key === "shopee";
    return { key, label, commission: first ? "14" : "", fixedFee: "", shipping: "", bands: reference, source: "reference", note: referenceNote(key) };
  }
  return { key, label, commission: "", fixedFee: "", shipping: "", bands: [], source: "empty", note: "Sem regra cadastrada em Margem para este canal: a conta não tem comissão nem taxa." };
}

/* ------------------------------ cotações no navegador ------------------------------ */

export interface SavedQuote {
  id: string;
  savedAt: string;
  label: string;
  costs: CostsInput;
  mode: "price" | "margin";
  price: string;
  margin: string;
  rounding: "none" | "90" | "99";
  channel: MarginChannel;
  summary: { priceCents: number; profitCents: number; marginBps: number | null };
}

export const quotesStorageKey = (tenantId: string) => `os:calc:quotes:${tenantId}`;
export const minimumStorageKey = (tenantId: string) => `os:calc:minimum:${tenantId}`;
const quotesKey = quotesStorageKey;
const minimumKey = minimumStorageKey;

function isString(value: unknown): value is string {
  return typeof value === "string" && value.length <= 200;
}

function isQuote(value: unknown): value is SavedQuote {
  if (!value || typeof value !== "object") return false;
  const q = value as Record<string, unknown>;
  const costs = q.costs as Record<string, unknown> | undefined;
  const summary = q.summary as Record<string, unknown> | undefined;
  return (
    isString(q.id) &&
    isString(q.savedAt) &&
    isString(q.label) &&
    (q.mode === "price" || q.mode === "margin") &&
    isString(q.price) &&
    isString(q.margin) &&
    (q.rounding === "none" || q.rounding === "90" || q.rounding === "99") &&
    isString(q.channel) &&
    !!costs &&
    [costs.cost, costs.packaging, costs.other, costs.tax, costs.ads].every(isString) &&
    !!summary &&
    Number.isSafeInteger(summary.priceCents) &&
    Number.isSafeInteger(summary.profitCents)
  );
}

/** Lê as cotações guardadas; lixo, JSON quebrado ou armazenamento indisponível viram lista vazia. */
export function loadQuotes(storage: Pick<Storage, "getItem"> | null, tenantId: string): SavedQuote[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(quotesKey(tenantId));
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(isQuote).slice(0, MAX_SAVED_QUOTES) : [];
  } catch {
    return [];
  }
}

/** Guarda a cotação no topo e mantém só as últimas 10. Devolve a lista nova. */
export function saveQuote(storage: Pick<Storage, "getItem" | "setItem"> | null, tenantId: string, quote: SavedQuote): SavedQuote[] {
  const next = [quote, ...loadQuotes(storage, tenantId).filter((existing) => existing.id !== quote.id)].slice(0, MAX_SAVED_QUOTES);
  try {
    storage?.setItem(quotesKey(tenantId), JSON.stringify(next));
  } catch {
    /* cota cheia ou modo privado: a lista da tela continua valendo nesta visita */
  }
  return next;
}

export function deleteQuote(storage: Pick<Storage, "getItem" | "setItem"> | null, tenantId: string, id: string): SavedQuote[] {
  const next = loadQuotes(storage, tenantId).filter((quote) => quote.id !== id);
  try {
    storage?.setItem(quotesKey(tenantId), JSON.stringify(next));
  } catch {
    /* idem */
  }
  return next;
}

/** Margem mínima do lojista (semáforo). Padrão 10%. */
export function loadMinimumBps(storage: Pick<Storage, "getItem"> | null, tenantId: string): number {
  try {
    const value = Number(storage?.getItem(minimumKey(tenantId)));
    return Number.isInteger(value) && value >= 0 && value < 10000 && storage?.getItem(minimumKey(tenantId)) !== null ? value : DEFAULT_MINIMUM_MARGIN_BPS;
  } catch {
    return DEFAULT_MINIMUM_MARGIN_BPS;
  }
}

export function saveMinimumBps(storage: Pick<Storage, "setItem"> | null, tenantId: string, bps: number): void {
  try {
    storage?.setItem(minimumKey(tenantId), String(bps));
  } catch {
    /* idem */
  }
}
