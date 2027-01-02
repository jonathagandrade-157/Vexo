/**
 * F-1d — preço da entrega própria por distância. Puro e em centavos inteiros (nunca ponto flutuante no dinheiro).
 *
 * Distância = linha reta (Haversine) entre a loja e o CEP do cliente × fator de rota (padrão 1,3; a rua nunca é reta).
 * Preço = base (já inclui até `baseKm`) + `perKmPrice` por km que passar; arredonda PARA CIMA ao degrau escolhido
 * (R$ 1 ou R$ 0,50, opcional) e só então aplica o mínimo e o máximo de frete. Acima do raio máximo, ou sem coordenada do
 * CEP, NÃO há preço: a modalidade não aparece e nada é inventado. O servidor refaz esta conta; o cliente nunca manda distância.
 */

export interface GeoPoint {
  lat: number;
  lng: number;
}

export type RoundingStep = 0 | 50 | 100; // 0 = sem arredondar; 50 = R$ 0,50; 100 = R$ 1,00 (em centavos)

export interface DistanceConfig {
  /** Quilômetros incluídos no preço base. */
  baseKm: number;
  /** Preço base em reais (cobrado até `baseKm`). */
  basePrice: number;
  /** Reais por km além de `baseKm`. */
  perKmPrice: number;
  /** Raio máximo atendido, em km de ROTA estimada (reta × fator). */
  maxRadiusKm: number;
  /** Fator de rota sobre a linha reta. */
  routeFactor: number;
  rounding: RoundingStep;
  /** Frete mínimo / máximo em reais (opcionais). */
  minPrice: number | null;
  maxPrice: number | null;
}

/** Limites da plataforma: o lojista não passa deles (o MASTER ajusta os padrões e os tetos). */
export interface PlatformDistanceLimits {
  maxRadiusKm: number;
  minRouteFactor: number;
  maxRouteFactor: number;
  defaultRouteFactor: number;
}

export const DEFAULT_PLATFORM_LIMITS: PlatformDistanceLimits = { maxRadiusKm: 50, minRouteFactor: 1, maxRouteFactor: 2.5, defaultRouteFactor: 1.3 };

const EARTH_RADIUS_KM = 6371.0088;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function validCoordinates(p: GeoPoint | null | undefined): p is GeoPoint {
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;
}

/** Distância em linha reta entre dois pontos, em km. */
export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const toCents = (reais: number) => Math.round(reais * 100);

/** Arredonda PARA CIMA ao degrau (em centavos); sem degrau, devolve igual. */
export function roundUpToStep(cents: number, step: RoundingStep): number {
  return step === 0 ? cents : Math.ceil(cents / step) * step;
}

export type DistanceQuote =
  | { status: "ok"; routeKm: number; straightKm: number; priceCents: number }
  | { status: "no_coordinates" }
  | { status: "out_of_radius"; routeKm: number };

export function quoteByDistance(config: DistanceConfig, store: GeoPoint | null | undefined, customer: GeoPoint | null | undefined): DistanceQuote {
  // Sem coordenada (da loja ou do CEP): nunca um preço inventado.
  if (!validCoordinates(store) || !validCoordinates(customer)) return { status: "no_coordinates" };
  const straightKm = haversineKm(store, customer);
  const routeKm = straightKm * config.routeFactor;
  if (routeKm > config.maxRadiusKm) return { status: "out_of_radius", routeKm };

  const extraKm = Math.max(0, routeKm - config.baseKm);
  let cents = toCents(config.basePrice) + Math.round(extraKm * toCents(config.perKmPrice));
  cents = roundUpToStep(cents, config.rounding);
  if (config.minPrice !== null) cents = Math.max(cents, toCents(config.minPrice));
  if (config.maxPrice !== null) cents = Math.min(cents, toCents(config.maxPrice));
  return { status: "ok", routeKm, straightKm, priceCents: cents };
}

export type DistanceConfigIssue =
  | "base_km_invalid"
  | "base_price_invalid"
  | "per_km_invalid"
  | "radius_invalid"
  | "radius_above_platform_limit"
  | "route_factor_out_of_range"
  | "rounding_invalid"
  | "min_invalid"
  | "max_invalid"
  | "min_above_max"
  | "base_km_above_radius";

export function validateDistanceConfig(config: DistanceConfig, limits: PlatformDistanceLimits = DEFAULT_PLATFORM_LIMITS): DistanceConfigIssue[] {
  const issues: DistanceConfigIssue[] = [];
  const money = (v: number) => Number.isFinite(v) && v >= 0 && v <= 99999.99 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
  if (!Number.isFinite(config.baseKm) || config.baseKm < 0) issues.push("base_km_invalid");
  if (!money(config.basePrice)) issues.push("base_price_invalid");
  if (!money(config.perKmPrice)) issues.push("per_km_invalid");
  if (!Number.isFinite(config.maxRadiusKm) || config.maxRadiusKm <= 0) issues.push("radius_invalid");
  else if (config.maxRadiusKm > limits.maxRadiusKm) issues.push("radius_above_platform_limit");
  if (!Number.isFinite(config.routeFactor) || config.routeFactor < limits.minRouteFactor || config.routeFactor > limits.maxRouteFactor) issues.push("route_factor_out_of_range");
  if (![0, 50, 100].includes(config.rounding)) issues.push("rounding_invalid");
  if (config.minPrice !== null && !money(config.minPrice)) issues.push("min_invalid");
  if (config.maxPrice !== null && !money(config.maxPrice)) issues.push("max_invalid");
  if (config.minPrice !== null && config.maxPrice !== null && money(config.minPrice) && money(config.maxPrice) && config.minPrice > config.maxPrice) issues.push("min_above_max");
  if (Number.isFinite(config.baseKm) && Number.isFinite(config.maxRadiusKm) && config.baseKm > config.maxRadiusKm) issues.push("base_km_above_radius");
  return issues;
}
