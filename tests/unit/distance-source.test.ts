import { describe, expect, it } from "vitest";

import type { DistanceConfig } from "@/features/shipping/distance-pricing";
import { parseSourceCoordinates, quoteInterCity, sameCity } from "@/features/shipping/distance-source";

const CONFIG: DistanceConfig = { baseKm: 5, basePrice: 10, perKmPrice: 2, maxRadiusKm: 50, routeFactor: 1.3, rounding: 100, minPrice: null, maxPrice: null };
// Campinas e Valinhos: coordenadas medidas na fonte (ponto único por cidade).
const CAMPINAS = { city: "Campinas", state: "SP", point: { lat: -22.90556, lng: -47.06083 } };
const VALINHOS = { city: "Valinhos", state: "SP", point: { lat: -22.97083, lng: -46.99583 } };

describe("parseSourceCoordinates", () => {
  it("converte o texto da fonte em números", () => {
    expect(parseSourceCoordinates({ latitude: "-23.5475", longitude: "-46.63611" })).toEqual({ lat: -23.5475, lng: -46.63611 });
    expect(parseSourceCoordinates({ latitude: -23.5, longitude: -46.6 })).toEqual({ lat: -23.5, lng: -46.6 });
  });
  it.each([
    ["vazio", {}],
    ["nulo", null],
    ["texto", { latitude: "abc", longitude: "-46" }],
    ["notação científica", { latitude: "1e1", longitude: "-46" }],
    ["lat fora (norte)", { latitude: "6.01", longitude: "-46" }],
    ["lat fora (sul)", { latitude: "-35.01", longitude: "-46" }],
    ["lng fora (oeste)", { latitude: "-23", longitude: "-75.01" }],
    ["lng fora (leste)", { latitude: "-23", longitude: "-29.99" }],
    ["Lisboa", { latitude: "38.72", longitude: "-9.14" }],
    ["só um lado", { latitude: "-23" }],
  ])("descarta %s", (_n, raw) => expect(parseSourceCoordinates(raw)).toBeNull());
  it("aceita os limites exatos", () => {
    expect(parseSourceCoordinates({ latitude: "6", longitude: "-30" })).toEqual({ lat: 6, lng: -30 });
    expect(parseSourceCoordinates({ latitude: "-35", longitude: "-75" })).toEqual({ lat: -35, lng: -75 });
  });
});

describe("sameCity", () => {
  it("ignora caixa, acento e espaços", () => {
    expect(sameCity({ city: "São  Paulo", state: "sp" }, { city: "sao paulo", state: "SP" })).toBe(true);
  });
  it("mesma cidade em outra UF não é a mesma", () => {
    expect(sameCity({ city: "Santa Cruz", state: "RN" }, { city: "Santa Cruz", state: "PE" })).toBe(false);
  });
});

describe("quoteInterCity (opção A: só entre cidades)", () => {
  it("dentro da cidade da loja o preço por km não vale", () => {
    expect(quoteInterCity(CONFIG, CAMPINAS, { ...CAMPINAS, city: "campinas" })).toEqual({ status: "same_city" });
  });
  it("outra cidade com coordenadas: preço por distância", () => {
    const q = quoteInterCity(CONFIG, CAMPINAS, VALINHOS);
    expect(q.status).toBe("ok");
    if (q.status === "ok") {
      expect(q.straightKm).toBeGreaterThan(8);
      expect(q.straightKm).toBeLessThan(12);
      expect(q.priceCents % 100).toBe(0); // arredondado ao real
    }
  });
  it("sem coordenada do destino (fonte não conhece / erro) ou da loja: sem preço, nada inventado", () => {
    expect(quoteInterCity(CONFIG, CAMPINAS, { ...VALINHOS, point: null })).toEqual({ status: "no_coordinates" });
    expect(quoteInterCity(CONFIG, { ...CAMPINAS, point: null }, VALINHOS)).toEqual({ status: "no_coordinates" });
    expect(quoteInterCity(CONFIG, CAMPINAS, null)).toEqual({ status: "no_coordinates" });
    expect(quoteInterCity(CONFIG, null, VALINHOS)).toEqual({ status: "no_coordinates" });
  });
  it("cidade em branco não é 'mesma cidade': sem preço", () => {
    expect(quoteInterCity(CONFIG, { ...CAMPINAS, city: " " }, { ...VALINHOS, city: " " })).toEqual({ status: "no_coordinates" });
  });
  it("além do raio: fora, com a distância estimada", () => {
    const far = { city: "Curitiba", state: "PR", point: { lat: -25.42778, lng: -49.27306 } };
    expect(quoteInterCity(CONFIG, CAMPINAS, far).status).toBe("out_of_radius");
  });
});
