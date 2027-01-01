/**
 * JON-266 G — filtros do painel de métricas do MASTER (`/master/metricas`): URL ⇄ filtros ⇄ janelas de tempo.
 *
 * Puro (sem servidor nem banco). Tudo que vem da URL é entrada externa: só valor conhecido passa; o resto é ignorado e o
 * painel volta ao padrão, nunca vai ao banco. O recorte inteiro mora na URL, então o link compartilha o mesmo painel.
 *
 * Dia de Brasília: UTC−3 o ano todo (sem horário de verão desde 2019), então "00:00 de Brasília" é sempre 03:00 UTC.
 */

export const PERIOD_PRESETS = ["7d", "30d", "90d", "12m", "custom"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export const PERIOD_LABELS: Record<PeriodPreset, string> = {
  "7d": "7 dias",
  "30d": "30 dias",
  "90d": "90 dias",
  "12m": "12 meses",
  custom: "Personalizado",
};

export const DEFAULT_PERIOD: PeriodPreset = "30d";

export const CHANNEL_FILTERS = ["site", "balcao", "mercadolivre", "shopee", "tiktokshop"] as const;
export type ChannelFilter = (typeof CHANNEL_FILTERS)[number];
export const CHANNEL_FILTER_LABELS: Record<ChannelFilter, string> = {
  site: "Site",
  balcao: "Balcão",
  mercadolivre: "Mercado Livre",
  shopee: "Shopee",
  tiktokshop: "TikTok Shop",
};

export const STATUS_FILTERS = ["active", "past_due", "trialing", "cancelled"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export const STATUS_FILTER_LABELS: Record<StatusFilter, string> = {
  active: "Ativa",
  past_due: "Em atraso",
  trialing: "Em trial",
  cancelled: "Cancelada",
};

const DAY_MS = 86_400_000;
const BRASILIA_OFFSET_MS = 3 * 3_600_000;
/** Intervalo personalizado máximo (dias). Acima disso a leitura deixaria de caber sem view. */
export const MAX_CUSTOM_DAYS = 731;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Segmento (`business_type`): só letras, números e `_`/`-` curtos. O valor só é comparado em memória, nunca vai ao banco. */
const SEGMENT = /^[a-z0-9_-]{1,40}$/i;

export interface MetricsFilters {
  period: PeriodPreset;
  /** `AAAA-MM-DD` (dia de Brasília, inclusive); só com `period: "custom"`. */
  from?: string;
  to?: string;
  plan?: string;
  status?: StatusFilter;
  segment?: string;
  channel?: ChannelFilter;
  store?: string;
}

type RawParams = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Nomes dos parâmetros na URL (em português, como o resto do /master). */
export const FILTER_PARAM = {
  period: "periodo",
  from: "de",
  to: "ate",
  plan: "plano",
  status: "situacao",
  segment: "segmento",
  channel: "canal",
  store: "loja",
} as const;

function validDate(value: string | undefined): string | undefined {
  if (!value || !DATE.test(value)) return undefined;
  const parsed = new Date(`${value}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? undefined : value;
}

export function parseMetricsFilters(raw: RawParams): { filters: MetricsFilters; notice: string | null } {
  const periodParam = one(raw[FILTER_PARAM.period]);
  let period: PeriodPreset = (PERIOD_PRESETS as readonly string[]).includes(periodParam ?? "") ? (periodParam as PeriodPreset) : DEFAULT_PERIOD;
  let from: string | undefined;
  let to: string | undefined;
  let notice: string | null = null;
  if (period === "custom") {
    from = validDate(one(raw[FILTER_PARAM.from]));
    to = validDate(one(raw[FILTER_PARAM.to]));
    const span = from && to ? Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS) + 1 : 0;
    if (!from || !to || span < 1 || span > MAX_CUSTOM_DAYS) {
      notice = !from || !to ? "Informe as duas datas do intervalo. Mostrando os últimos 30 dias." : span < 1 ? "A data final vem antes da inicial. Mostrando os últimos 30 dias." : "Intervalo maior que dois anos. Mostrando os últimos 30 dias.";
      period = DEFAULT_PERIOD;
      from = undefined;
      to = undefined;
    }
  }
  const status = one(raw[FILTER_PARAM.status]);
  const channel = one(raw[FILTER_PARAM.channel]);
  const plan = one(raw[FILTER_PARAM.plan]);
  const store = one(raw[FILTER_PARAM.store]);
  const segment = one(raw[FILTER_PARAM.segment]);
  return {
    notice,
    filters: {
      period,
      ...(from && to ? { from, to } : {}),
      ...(plan && UUID.test(plan) ? { plan: plan.toLowerCase() } : {}),
      ...((STATUS_FILTERS as readonly string[]).includes(status ?? "") ? { status: status as StatusFilter } : {}),
      ...(segment && SEGMENT.test(segment) ? { segment } : {}),
      ...((CHANNEL_FILTERS as readonly string[]).includes(channel ?? "") ? { channel: channel as ChannelFilter } : {}),
      ...(store && UUID.test(store) ? { store: store.toLowerCase() } : {}),
    },
  };
}

/** Só o que difere do padrão vai para a URL (link curto e estável). */
export function filtersToSearchParams(filters: MetricsFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.period !== DEFAULT_PERIOD) params.set(FILTER_PARAM.period, filters.period);
  if (filters.period === "custom" && filters.from && filters.to) {
    params.set(FILTER_PARAM.from, filters.from);
    params.set(FILTER_PARAM.to, filters.to);
  }
  if (filters.plan) params.set(FILTER_PARAM.plan, filters.plan);
  if (filters.status) params.set(FILTER_PARAM.status, filters.status);
  if (filters.segment) params.set(FILTER_PARAM.segment, filters.segment);
  if (filters.channel) params.set(FILTER_PARAM.channel, filters.channel);
  if (filters.store) params.set(FILTER_PARAM.store, filters.store);
  return params;
}

export type CrossDimension = "plan" | "status" | "segment" | "channel" | "store";

/**
 * Filtro cruzado: clicar num item liga o filtro dele; clicar de novo no mesmo item desliga. Devolve o `href` relativo
 * (`?…`) do painel com a mudança aplicada e o mesmo recorte de tempo.
 */
export function crossFilterHref(filters: MetricsFilters, dimension: CrossDimension, value: string, base = "/master/metricas"): string {
  const next: MetricsFilters = { ...filters };
  if (next[dimension] === value) delete next[dimension];
  else (next as Record<CrossDimension, string | undefined>)[dimension] = value;
  const search = filtersToSearchParams(next).toString();
  return search ? `${base}?${search}` : base;
}

export function clearedFilters(filters: MetricsFilters): MetricsFilters {
  return { period: filters.period, ...(filters.from && filters.to ? { from: filters.from, to: filters.to } : {}) };
}

export function hasCrossFilters(filters: MetricsFilters): boolean {
  return Boolean(filters.plan || filters.status || filters.segment || filters.channel || filters.store);
}

export interface Window {
  /** Início inclusivo, ISO UTC. */
  from: string;
  /** Fim exclusivo, ISO UTC. */
  to: string;
}

export interface ResolvedPeriod {
  current: Window;
  previous: Window;
  /** Dias de cada janela (as duas têm o mesmo tamanho). */
  days: number;
  label: string;
}

/** 00:00 de Brasília do dia em que `instant` cai, como milissegundos UTC. */
export function startOfBrasiliaDay(instant: number): number {
  const local = instant - BRASILIA_OFFSET_MS;
  return Math.floor(local / DAY_MS) * DAY_MS + BRASILIA_OFFSET_MS;
}

function dateToStart(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) + BRASILIA_OFFSET_MS;
}

export function resolvePeriod(filters: MetricsFilters, now: Date): ResolvedPeriod {
  const iso = (ms: number) => new Date(ms).toISOString();
  const tomorrow = startOfBrasiliaDay(now.getTime()) + DAY_MS;
  let fromMs: number;
  let toMs = tomorrow;
  let label: string;
  if (filters.period === "custom" && filters.from && filters.to) {
    fromMs = dateToStart(filters.from);
    toMs = dateToStart(filters.to) + DAY_MS;
    label = `${filters.from.split("-").reverse().join("/")} a ${filters.to.split("-").reverse().join("/")}`;
  } else if (filters.period === "12m") {
    const local = new Date(now.getTime() - BRASILIA_OFFSET_MS);
    fromMs = Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 11, 1) + BRASILIA_OFFSET_MS;
    label = "Últimos 12 meses";
  } else {
    const days = filters.period === "7d" ? 7 : filters.period === "90d" ? 90 : 30;
    fromMs = tomorrow - days * DAY_MS;
    label = `Últimos ${days} dias`;
  }
  const length = toMs - fromMs;
  return {
    current: { from: iso(fromMs), to: iso(toMs) },
    previous: { from: iso(fromMs - length), to: iso(fromMs) },
    days: Math.round(length / DAY_MS),
    label,
  };
}

/** Chave `AAAA-MM` do mês de Brasília em que `iso` cai. */
export function monthKey(iso: string): string {
  const local = new Date(new Date(iso).getTime() - BRASILIA_OFFSET_MS);
  return `${local.getUTCFullYear()}-${String(local.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Início (ISO UTC) do mês de Brasília `AAAA-MM`. */
export function monthStartIso(key: string): string {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year!, month! - 1, 1) + BRASILIA_OFFSET_MS).toISOString();
}

export function nextMonthKey(key: string): string {
  const [year, month] = key.split("-").map(Number);
  const next = new Date(Date.UTC(year!, month!, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}`;
}

const MONTH_NAMES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"] as const;
export function monthLabel(key: string): string {
  const [year, month] = key.split("-").map(Number);
  return `${MONTH_NAMES[month! - 1]}/${String(year).slice(2)}`;
}

/**
 * Meses da evolução: os que o período cobre, com no mínimo 6 (até o mês atual) e no máximo 24, do mais antigo ao mais novo.
 * Assim "7 dias" ainda mostra uma linha do tempo útil, e "personalizado" de 2 anos não explode.
 */
export function seriesMonths(period: ResolvedPeriod, now: Date): string[] {
  const last = monthKey(new Date(Math.min(now.getTime(), Date.parse(period.current.to) - 1)).toISOString());
  const firstOfPeriod = monthKey(period.current.from);
  const months: string[] = [];
  let cursor = firstOfPeriod;
  while (cursor <= last && months.length < 60) {
    months.push(cursor);
    cursor = nextMonthKey(cursor);
  }
  while (months.length < 6) {
    const [year, month] = months[0]!.split("-").map(Number);
    const prev = new Date(Date.UTC(year!, month! - 2, 1));
    months.unshift(`${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return months.slice(-24);
}
