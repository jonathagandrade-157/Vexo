/**
 * F-1a — entrega própria por região. Regras PURAS (sem servidor, sem banco): faixas de CEP, bairros, sobreposição, zona de um
 * CEP, preço e frete grátis. O banco (supabase/migrations/20270102140000_own_delivery_zones.sql) refaz a mesma conta e é quem decide no checkout;
 * aqui ficam a validação do formulário do lojista/master e o teste de "deriva" (tests/sql-drafts) que prova que as duas
 * implementações respondem igual.
 */

export const MAX_ZONES = 20;
export const MAX_RANGES_PER_ZONE = 30;
export const MAX_NEIGHBORHOODS_PER_ZONE = 100;
export const MAX_PRICE = 99999.99;

export interface ZipRange {
  /** CEP inicial, 8 dígitos como número (01000-000 → 1000000). */
  from: number;
  to: number;
}

export interface DeliveryZone {
  id?: string;
  name: string;
  price: number;
  estimatedDays: number | null;
  /** Pedido mínimo da zona (soma dos produtos). `null` = sem mínimo. */
  minOrder: number | null;
  /** Frete grátis quando a soma dos produtos chega a este valor. `null` = nunca grátis. */
  freeAbove: number | null;
  zipRanges: ZipRange[];
  /** Bairros já normalizados (ver normalizeText). Só valem junto de `city` e `state`. */
  neighborhoods: string[];
  city: string | null;
  state: string | null;
  active: boolean;
}

/** "01310-100", " 01310100 " → "01310100"; qualquer outra coisa → null. */
export function normalizeZip(raw: string | null | undefined): string | null {
  const digits = (raw ?? "").replace(/\D/g, "");
  return digits.length === 8 ? digits : null;
}

/** Minúsculas, sem acento, espaços colapsados. Mesmo resultado que `private.own_delivery_norm` no banco. */
export function normalizeText(raw: string | null | undefined): string {
  return (raw ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** "01000-000 a 01999-999", "01000000-01999999", "01310-100" (um CEP só) → faixa, ou null se não for válida. */
export function parseZipRange(raw: string): ZipRange | null {
  const tokens = raw.match(/\d{5}-?\d{3}/g) ?? [];
  // O que sobra depois de tirar os CEPs só pode ser o conector ("a", "até", "-") — nenhum outro texto.
  const rest = raw.replace(/\d{5}-?\d{3}/g, " ").replace(/(?<![\p{L}])(?:a|ate|até)(?![\p{L}])|[-–—]/giu, " ").trim();
  if (rest !== "" || tokens.length < 1 || tokens.length > 2) return null;
  const zips = tokens.map((t) => normalizeZip(t));
  if (zips.some((z) => z === null)) return null;
  const from = Number(zips[0]);
  const to = Number(zips[zips.length - 1]);
  return from <= to ? { from, to } : null;
}

export function formatZip(value: number): string {
  const s = String(value).padStart(8, "0");
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

export function formatZipRange(range: ZipRange): string {
  return range.from === range.to ? formatZip(range.from) : `${formatZip(range.from)} a ${formatZip(range.to)}`;
}

/** Uma faixa por linha (ou separadas por ponto e vírgula). Devolve as faixas e as linhas que não deu para ler. */
export function parseZipRanges(text: string): { ranges: ZipRange[]; invalid: string[] } {
  const ranges: ZipRange[] = [];
  const invalid: string[] = [];
  for (const line of text.split(/[\n;]+/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const range = parseZipRange(trimmed);
    if (range) ranges.push(range);
    else invalid.push(trimmed);
  }
  return { ranges, invalid };
}

/** Um bairro por linha (ou separados por ponto e vírgula), normalizados, sem repetir. */
export function parseNeighborhoods(text: string): string[] {
  const seen = new Set<string>();
  for (const line of text.split(/[\n;]+/)) {
    const n = normalizeText(line);
    if (n) seen.add(n);
  }
  return [...seen];
}

const rangesOverlap = (a: ZipRange, b: ZipRange) => a.from <= b.to && b.from <= a.to;

export type ZoneIssueCode =
  | "name_required"
  | "price_invalid"
  | "days_invalid"
  | "min_order_invalid"
  | "free_above_invalid"
  | "area_required"
  | "range_invalid"
  | "neighborhood_needs_city"
  | "too_many_ranges"
  | "too_many_neighborhoods"
  | "zip_overlap"
  | "neighborhood_overlap"
  | "too_many_zones";

export interface ZoneIssue {
  /** Posição da zona na lista (0...), ou `null` para um problema da lista toda. */
  zoneIndex: number | null;
  code: ZoneIssueCode;
  message: string;
}

const money = (v: number) => Number.isFinite(v) && v >= 0 && v <= MAX_PRICE && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

/**
 * Valida a lista toda: cada zona e a sobreposição entre as ATIVAS (uma faixa de CEP ou um bairro não pode estar em duas zonas,
 * senão o preço do cliente dependeria da ordem). Zona desativada não entra na conta de sobreposição.
 */
export function validateZones(zones: DeliveryZone[]): ZoneIssue[] {
  const issues: ZoneIssue[] = [];
  const add = (zoneIndex: number | null, code: ZoneIssueCode, message: string) => issues.push({ zoneIndex, code, message });

  if (zones.length > MAX_ZONES) add(null, "too_many_zones", `No máximo ${MAX_ZONES} zonas.`);

  zones.forEach((zone, i) => {
    if (!zone.name.trim()) add(i, "name_required", "Informe o nome da zona.");
    if (!money(zone.price)) add(i, "price_invalid", "Preço inválido.");
    if (zone.estimatedDays !== null && (!Number.isInteger(zone.estimatedDays) || zone.estimatedDays < 0 || zone.estimatedDays > 60)) add(i, "days_invalid", "Prazo inválido (0 a 60 dias).");
    if (zone.minOrder !== null && !(money(zone.minOrder) && zone.minOrder > 0)) add(i, "min_order_invalid", "Pedido mínimo inválido.");
    if (zone.freeAbove !== null && !(money(zone.freeAbove) && zone.freeAbove > 0)) add(i, "free_above_invalid", "Valor do frete grátis inválido.");
    if (zone.zipRanges.length === 0 && zone.neighborhoods.length === 0) add(i, "area_required", "Informe ao menos uma faixa de CEP ou um bairro.");
    if (zone.zipRanges.length > MAX_RANGES_PER_ZONE) add(i, "too_many_ranges", `No máximo ${MAX_RANGES_PER_ZONE} faixas de CEP por zona.`);
    if (zone.neighborhoods.length > MAX_NEIGHBORHOODS_PER_ZONE) add(i, "too_many_neighborhoods", `No máximo ${MAX_NEIGHBORHOODS_PER_ZONE} bairros por zona.`);
    for (const r of zone.zipRanges) {
      if (!Number.isInteger(r.from) || !Number.isInteger(r.to) || r.from < 0 || r.to > 99999999 || r.from > r.to) add(i, "range_invalid", "Faixa de CEP inválida.");
    }
    if (zone.neighborhoods.length > 0 && (!zone.city || !zone.state || !/^[a-z]{2}$/.test(normalizeText(zone.state)))) {
      add(i, "neighborhood_needs_city", "Para usar bairros, informe a cidade e o estado (UF).");
    }
  });

  const active = zones.map((zone, index) => ({ zone, index })).filter(({ zone }) => zone.active);
  for (let a = 0; a < active.length; a++) {
    for (let b = a + 1; b < active.length; b++) {
      const za = active[a]!;
      const zb = active[b]!;
      if (za.zone.zipRanges.some((ra) => zb.zone.zipRanges.some((rb) => rangesOverlap(ra, rb)))) {
        add(zb.index, "zip_overlap", `As faixas de CEP desta zona se sobrepõem às de "${za.zone.name.trim() || `zona ${za.index + 1}`}".`);
      }
      const sameCity = normalizeText(za.zone.city) === normalizeText(zb.zone.city) && normalizeText(za.zone.state) === normalizeText(zb.zone.state);
      if (sameCity && za.zone.neighborhoods.some((n) => zb.zone.neighborhoods.includes(n))) {
        add(zb.index, "neighborhood_overlap", `Há bairro repetido com a zona "${za.zone.name.trim() || `zona ${za.index + 1}`}".`);
      }
    }
  }
  return issues;
}

export interface ZipLocation {
  zip: string;
  /** Vindo de uma fonte confiável no servidor (cache da consulta de CEP), nunca do formulário do cliente. */
  city?: string | null;
  state?: string | null;
  neighborhood?: string | null;
}

/**
 * Zona que atende o CEP. A faixa de CEP decide primeiro; o bairro só vale quando o servidor conhece cidade, estado e bairro do
 * CEP. Sem faixa e sem bairro conhecido: `null` (fora da área — nunca um palpite).
 */
export function matchZone(zones: DeliveryZone[], location: ZipLocation): DeliveryZone | null {
  const zip = normalizeZip(location.zip);
  if (!zip) return null;
  const n = Number(zip);
  const candidates = zones.filter((z) => z.active);
  const byRange = candidates.find((z) => z.zipRanges.some((r) => n >= r.from && n <= r.to));
  if (byRange) return byRange;
  const city = normalizeText(location.city);
  const state = normalizeText(location.state);
  const hood = normalizeText(location.neighborhood);
  if (!city || !state || !hood) return null;
  return candidates.find((z) => normalizeText(z.city) === city && normalizeText(z.state) === state && z.neighborhoods.includes(hood)) ?? null;
}

export interface ZoneQuote {
  price: number;
  free: boolean;
  /** Quanto falta para o frete grátis; `null` quando a zona não tem frete grátis ou ele já foi atingido. */
  missingForFree: number | null;
  /** Pedido mínimo da zona e se o carrinho ainda está abaixo dele (a zona não vende abaixo do mínimo). */
  minOrder: number | null;
  belowMinimum: boolean;
}

const cents = (v: number) => Math.round(v * 100);

export function quoteZone(zone: DeliveryZone, subtotal: number): ZoneQuote {
  const free = zone.freeAbove !== null && cents(subtotal) >= cents(zone.freeAbove);
  const missing = zone.freeAbove !== null && !free ? (cents(zone.freeAbove) - cents(subtotal)) / 100 : null;
  return {
    price: free ? 0 : zone.price,
    free,
    missingForFree: missing,
    minOrder: zone.minOrder,
    belowMinimum: zone.minOrder !== null && cents(subtotal) < cents(zone.minOrder),
  };
}
