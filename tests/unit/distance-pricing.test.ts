import { describe, expect, it } from "vitest";

import { DEFAULT_PLATFORM_LIMITS, haversineKm, quoteByDistance, roundUpToStep, validateDistanceConfig, type DistanceConfig, type GeoPoint } from "@/features/shipping/distance-pricing";

const SE: GeoPoint = { lat: -23.55052, lng: -46.633308 }; // Praça da Sé, SP (ponto público)
const PAULISTA: GeoPoint = { lat: -23.56135, lng: -46.65589 };
const CAMPINAS: GeoPoint = { lat: -22.90556, lng: -47.06083 };

const cfg = (over: Partial<DistanceConfig> = {}): DistanceConfig => ({ baseKm: 3, basePrice: 8, perKmPrice: 2, maxRadiusKm: 30, routeFactor: 1.3, rounding: 0, minPrice: null, maxPrice: null, ...over });
const km = (routeKm: number): GeoPoint => ({ lat: SE.lat + routeKm / 1.3 / 111.19492664455873, lng: SE.lng }); // ponto ao norte a `routeKm` de rota

describe("haversineKm", () => {
  it("mesmo ponto = 0", () => expect(haversineKm(SE, SE)).toBe(0));
  it("Sé → Paulista ≈ 2,3 km; simétrica", () => {
    expect(haversineKm(SE, PAULISTA)).toBeGreaterThan(2.2);
    expect(haversineKm(SE, PAULISTA)).toBeLessThan(2.6);
    expect(haversineKm(SE, PAULISTA)).toBeCloseTo(haversineKm(PAULISTA, SE), 9);
  });
  it("São Paulo → Campinas ≈ 83 km", () => {
    expect(haversineKm(SE, CAMPINAS)).toBeGreaterThan(81);
    expect(haversineKm(SE, CAMPINAS)).toBeLessThan(86);
  });
  it("1 grau de latitude ≈ 111,19 km", () => expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.195, 2));
});

describe("quoteByDistance — preço", () => {
  it("dentro do km incluído: só o preço base", () => {
    const q = quoteByDistance(cfg(), SE, km(2));
    expect(q).toMatchObject({ status: "ok", priceCents: 800 });
  });
  it("além do incluído: base + R$/km extra (7 km de rota = 800 + 4×200 = 1600)", () => {
    const q = quoteByDistance(cfg(), SE, km(7));
    expect(q.status).toBe("ok");
    if (q.status === "ok") {
      expect(q.routeKm).toBeCloseTo(7, 3);
      expect(q.priceCents).toBe(1600);
    }
  });
  it("o fator de rota encarece: mesma reta, fator 1,0 × 1,3 × 2,0", () => {
    const point = { lat: SE.lat + 10 / 111.19492664455873, lng: SE.lng }; // 10 km em reta
    const at = (routeFactor: number) => quoteByDistance(cfg({ routeFactor, maxRadiusKm: 40 }), SE, point);
    const price = (q: ReturnType<typeof at>) => (q.status === "ok" ? q.priceCents : -1);
    expect(price(at(1))).toBe(800 + 7 * 200);
    expect(price(at(1.3))).toBe(800 + 10 * 200); // 13 km de rota, 10 além dos 3
    expect(price(at(2))).toBe(800 + 17 * 200);
  });
});

describe("arredondamento", () => {
  it("sempre para cima ao degrau; sem degrau fica igual", () => {
    expect(roundUpToStep(1234, 0)).toBe(1234);
    expect(roundUpToStep(1234, 50)).toBe(1250);
    expect(roundUpToStep(1250, 50)).toBe(1250);
    expect(roundUpToStep(1201, 100)).toBe(1300);
    expect(roundUpToStep(1300, 100)).toBe(1300);
  });
  it("aplicado ao preço calculado, antes do mínimo e do máximo", () => {
    const q = quoteByDistance(cfg({ rounding: 100 }), SE, km(4.2)); // 800 + 1,2×200 = 1040 → 1100
    expect(q).toMatchObject({ status: "ok", priceCents: 1100 });
  });
});

describe("frete mínimo e máximo", () => {
  it("mínimo sobe o preço baixo; máximo segura o alto", () => {
    expect(quoteByDistance(cfg({ minPrice: 12 }), SE, km(1))).toMatchObject({ priceCents: 1200 });
    expect(quoteByDistance(cfg({ maxPrice: 20 }), SE, km(25))).toMatchObject({ priceCents: 2000 });
  });
  it("o máximo vale mesmo depois do arredondamento para cima", () => {
    expect(quoteByDistance(cfg({ rounding: 100, maxPrice: 10.5 }), SE, km(4.2))).toMatchObject({ priceCents: 1050 });
  });
  it("sem mínimo nem máximo, nada limita", () => expect(quoteByDistance(cfg(), SE, km(20))).toMatchObject({ priceCents: 800 + 17 * 200 }));
});

describe("raio e coordenadas ausentes: nunca um preço inventado", () => {
  it("rota acima do raio: fora", () => {
    expect(quoteByDistance(cfg({ maxRadiusKm: 10 }), SE, km(10.5))).toMatchObject({ status: "out_of_radius" });
    expect(quoteByDistance(cfg({ maxRadiusKm: 10 }), SE, km(9.9)).status).toBe("ok");
  });
  it("o raio conta a rota estimada, não a reta", () => {
    const point = { lat: SE.lat + 9 / 111.19492664455873, lng: SE.lng }; // 9 km em reta = 11,7 km de rota
    expect(quoteByDistance(cfg({ maxRadiusKm: 10 }), SE, point).status).toBe("out_of_radius");
  });
  it("CEP sem coordenada, loja sem coordenada, coordenada inválida", () => {
    expect(quoteByDistance(cfg(), SE, null)).toEqual({ status: "no_coordinates" });
    expect(quoteByDistance(cfg(), undefined, SE)).toEqual({ status: "no_coordinates" });
    expect(quoteByDistance(cfg(), SE, { lat: Number.NaN, lng: 0 })).toEqual({ status: "no_coordinates" });
    expect(quoteByDistance(cfg(), SE, { lat: 91, lng: 0 })).toEqual({ status: "no_coordinates" });
    expect(quoteByDistance(cfg(), SE, { lat: 0, lng: 181 })).toEqual({ status: "no_coordinates" });
  });
  it("coordenada 0,0 é um ponto válido (não vira 'sem coordenada')", () => {
    expect(quoteByDistance(cfg({ maxRadiusKm: 99999 }), { lat: 0, lng: 0 }, { lat: 0, lng: 0.01 }).status).toBe("ok");
  });
});

describe("validateDistanceConfig (limites da plataforma)", () => {
  it("configuração boa não tem problema", () => expect(validateDistanceConfig(cfg())).toEqual([]));
  it("raio acima do teto da plataforma; fator fora da faixa", () => {
    expect(validateDistanceConfig(cfg({ maxRadiusKm: 51 }))).toContain("radius_above_platform_limit");
    expect(validateDistanceConfig(cfg({ maxRadiusKm: 80 }), { ...DEFAULT_PLATFORM_LIMITS, maxRadiusKm: 100 })).toEqual([]);
    expect(validateDistanceConfig(cfg({ routeFactor: 0.9 }))).toContain("route_factor_out_of_range");
    expect(validateDistanceConfig(cfg({ routeFactor: 2.6 }))).toContain("route_factor_out_of_range");
  });
  it("valores inválidos", () => {
    const codes = validateDistanceConfig(cfg({ baseKm: -1, basePrice: -5, perKmPrice: 1.234, maxRadiusKm: 0, rounding: 25 as never, minPrice: 30, maxPrice: 20 }));
    expect(codes).toEqual(expect.arrayContaining(["base_km_invalid", "base_price_invalid", "per_km_invalid", "radius_invalid", "rounding_invalid", "min_above_max"]));
  });
  it("km incluído maior que o raio não faz sentido", () => expect(validateDistanceConfig(cfg({ baseKm: 40, maxRadiusKm: 30 }))).toContain("base_km_above_radius"));
});
