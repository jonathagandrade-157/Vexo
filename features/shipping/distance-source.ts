import { normalizeText } from "./own-delivery-zones";
import { quoteByDistance, validCoordinates, type DistanceConfig, type DistanceQuote, type GeoPoint } from "./distance-pricing";

/**
 * F-1d (opção A) — de onde vêm as coordenadas e onde o preço por distância vale.
 *
 * FONTE: BrasilAPI v2 (`GET /api/cep/v2/{cep}`, campo `location.coordinates`), sem chave, cadastro nem cobrança.
 * LIMITE MEDIDO: a coordenada devolvida é a da CIDADE, não a do CEP nem a do endereço (CEPs distintos da mesma cidade voltam
 * com o mesmo ponto). Por isso o preço por distância vale SÓ entre cidades; dentro da cidade da loja vale a zona por CEP/bairro.
 */

/** Faixa aceita para o Brasil (com ilhas): latitude −35..6, longitude −75..−30. Fora disso o valor é descartado. */
export const BRAZIL_LAT_RANGE: [number, number] = [-35, 6];
export const BRAZIL_LNG_RANGE: [number, number] = [-75, -30];

/** A fonte manda as coordenadas como TEXTO; converte e valida. Qualquer dúvida (vazio, não numérico, fora do Brasil): `null`. */
export function parseSourceCoordinates(raw: unknown): GeoPoint | null {
  if (!raw || typeof raw !== "object") return null;
  const c = raw as { latitude?: unknown; longitude?: unknown };
  const toNumber = (v: unknown): number => {
    if (typeof v === "number") return v;
    if (typeof v === "string" && /^-?\d{1,3}(\.\d+)?$/.test(v.trim())) return Number(v.trim());
    return Number.NaN;
  };
  const lat = toNumber(c.latitude);
  const lng = toNumber(c.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < BRAZIL_LAT_RANGE[0] || lat > BRAZIL_LAT_RANGE[1] || lng < BRAZIL_LNG_RANGE[0] || lng > BRAZIL_LNG_RANGE[1]) return null;
  return { lat, lng };
}

export interface PlacePoint {
  city: string;
  /** UF (2 letras). */
  state: string;
  point: GeoPoint | null;
}

export const sameCity = (a: { city: string; state: string }, b: { city: string; state: string }) =>
  normalizeText(a.city) === normalizeText(b.city) && normalizeText(a.state) === normalizeText(b.state);

export type InterCityQuote =
  /** Mesma cidade da loja: o preço por distância NÃO vale; vale a zona por CEP/bairro. */
  | { status: "same_city" }
  | DistanceQuote;

/** A conta do banco (`private.own_delivery_distance_quote`) em TypeScript: a mesma decisão, para a vitrine e para os testes de paridade. */
export function quoteInterCity(config: DistanceConfig, store: PlacePoint | null, destination: PlacePoint | null): InterCityQuote {
  if (!store || !destination || !store.city.trim() || !destination.city.trim()) return { status: "no_coordinates" };
  if (sameCity(store, destination)) return { status: "same_city" };
  return quoteByDistance(config, validCoordinates(store.point) ? store.point : null, validCoordinates(destination.point) ? destination.point : null);
}
