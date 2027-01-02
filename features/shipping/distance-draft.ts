import {
  DEFAULT_PLATFORM_LIMITS,
  validateDistanceConfig,
  type DistanceConfig,
  type DistanceConfigIssue,
  type PlatformDistanceLimits,
  type RoundingStep,
} from "./distance-pricing";

/**
 * F-1d — o que o lojista (ou o MASTER) digita no editor do preço por distância. Tudo TEXTO no formulário ("8,50", "1,3"); a
 * conversão e a validação (com os tetos da plataforma) são aqui, e o banco confere de novo ao gravar.
 */

export type DistanceField = "baseKm" | "basePrice" | "perKmPrice" | "maxRadiusKm" | "routeFactor" | "rounding" | "minPrice" | "maxPrice" | "estimatedDays";

export interface DraftDistance {
  enabled: boolean;
  baseKm: string;
  basePrice: string;
  perKmPrice: string;
  maxRadiusKm: string;
  routeFactor: string;
  rounding: "0" | "50" | "100";
  minPrice: string;
  maxPrice: string;
  estimatedDays: string;
}

export interface DistanceIssue {
  field: DistanceField | null;
  message: string;
}

/** O que vai ao RPC `save_own_delivery_distance`. */
export interface DistancePayload extends DistanceConfig {
  enabled: boolean;
  estimatedDays: number | null;
}

/** Texto mostrado ao lojista na tela (pedido do CEO, sem prometer precisão). */
export const DISTANCE_SCOPE_NOTE = "O preço por km vale para outras cidades. Dentro da sua cidade, use zonas por bairro ou CEP.";

export const FALLBACK_DISTANCE_LIMITS: PlatformDistanceLimits = DEFAULT_PLATFORM_LIMITS;

/** "8,50" / "8.50" / "8" → número; qualquer outra coisa (vazio, letra, milhar com ponto) → NaN. `decimals` = casas máximas. */
export function parseDecimal(text: string, decimals = 2): number {
  const t = text.trim().replace(",", ".");
  const fraction = decimals > 0 ? `(\\.\\d{1,${decimals}})?` : "";
  if (!new RegExp(`^\\d{1,6}${fraction}$`).test(t)) return Number.NaN;
  return Number(t);
}

const FIELD_OF_ISSUE: Record<DistanceConfigIssue, DistanceField> = {
  base_km_invalid: "baseKm",
  base_price_invalid: "basePrice",
  per_km_invalid: "perKmPrice",
  radius_invalid: "maxRadiusKm",
  radius_above_platform_limit: "maxRadiusKm",
  route_factor_out_of_range: "routeFactor",
  rounding_invalid: "rounding",
  min_invalid: "minPrice",
  max_invalid: "maxPrice",
  min_above_max: "minPrice",
  base_km_above_radius: "baseKm",
};

function messageOf(issue: DistanceConfigIssue, limits: PlatformDistanceLimits): string {
  switch (issue) {
    case "base_km_invalid":
      return "Informe os quilômetros incluídos no preço base (pode ser 0).";
    case "base_price_invalid":
      return "Informe o preço base em reais, com até 2 casas (ex.: 8,50).";
    case "per_km_invalid":
      return "Informe o valor por km extra em reais, com até 2 casas (ex.: 1,50).";
    case "radius_invalid":
      return "Informe o raio máximo em km, maior que zero.";
    case "radius_above_platform_limit":
      return `O raio máximo passa do limite da plataforma (${limits.maxRadiusKm} km).`;
    case "route_factor_out_of_range":
      return `O fator de rota precisa ficar entre ${limits.minRouteFactor.toString().replace(".", ",")} e ${limits.maxRouteFactor.toString().replace(".", ",")}.`;
    case "rounding_invalid":
      return "Escolha um arredondamento válido.";
    case "min_invalid":
      return "O frete mínimo precisa ser um valor em reais, com até 2 casas.";
    case "max_invalid":
      return "O frete máximo precisa ser um valor em reais, com até 2 casas.";
    case "min_above_max":
      return "O frete mínimo não pode ser maior que o máximo.";
    case "base_km_above_radius":
      return "Os km incluídos no preço base não podem passar do raio máximo.";
  }
}

export function configFromDraft(draft: DraftDistance, limits: PlatformDistanceLimits = FALLBACK_DISTANCE_LIMITS): { payload: DistancePayload | null; issues: DistanceIssue[] } {
  const issues: DistanceIssue[] = [];
  const optional = (text: string, field: DistanceField): number | null => {
    if (text.trim() === "") return null;
    const n = parseDecimal(text);
    if (Number.isNaN(n)) issues.push({ field, message: field === "minPrice" ? messageOf("min_invalid", limits) : messageOf("max_invalid", limits) });
    return Number.isNaN(n) ? null : n;
  };

  const config: DistanceConfig = {
    baseKm: parseDecimal(draft.baseKm),
    basePrice: parseDecimal(draft.basePrice),
    perKmPrice: parseDecimal(draft.perKmPrice),
    maxRadiusKm: parseDecimal(draft.maxRadiusKm),
    routeFactor: parseDecimal(draft.routeFactor),
    rounding: Number(draft.rounding) as RoundingStep,
    minPrice: optional(draft.minPrice, "minPrice"),
    maxPrice: optional(draft.maxPrice, "maxPrice"),
  };
  // Um campo opcional escrito errado já ganhou o aviso acima; não repete o do validador para o mesmo campo.
  const seen = new Set(issues.map((i) => i.field));
  for (const code of validateDistanceConfig(config, limits)) {
    const field = FIELD_OF_ISSUE[code];
    if (seen.has(field)) continue;
    seen.add(field);
    issues.push({ field, message: messageOf(code, limits) });
  }

  let estimatedDays: number | null = null;
  if (draft.estimatedDays.trim() !== "") {
    const d = parseDecimal(draft.estimatedDays, 0);
    if (Number.isNaN(d) || d > 30) issues.push({ field: "estimatedDays", message: "O prazo precisa ser um número inteiro de dias, de 0 a 30." });
    else estimatedDays = d;
  }

  if (issues.length > 0) return { payload: null, issues };
  return { payload: { ...config, enabled: draft.enabled, estimatedDays }, issues: [] };
}

const text = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n).replace(".", ","));

export function draftFromPayload(p: DistancePayload): DraftDistance {
  return {
    enabled: p.enabled,
    baseKm: text(p.baseKm),
    basePrice: text(p.basePrice),
    perKmPrice: text(p.perKmPrice),
    maxRadiusKm: text(p.maxRadiusKm),
    routeFactor: text(p.routeFactor),
    rounding: String(p.rounding) as DraftDistance["rounding"],
    minPrice: text(p.minPrice),
    maxPrice: text(p.maxPrice),
    estimatedDays: text(p.estimatedDays),
  };
}

/** Loja que nunca configurou: desligado, com os padrões da plataforma (raio até 30 km ou o teto, se menor). */
export function draftFromDefaults(limits: PlatformDistanceLimits = FALLBACK_DISTANCE_LIMITS): DraftDistance {
  return {
    enabled: false,
    baseKm: "5",
    basePrice: "",
    perKmPrice: "",
    maxRadiusKm: String(Math.min(30, limits.maxRadiusKm)),
    routeFactor: text(limits.defaultRouteFactor),
    rounding: "0",
    minPrice: "",
    maxPrice: "",
    estimatedDays: "",
  };
}

/** O que chega do navegador (JSON) é tratado como suspeito: só texto curto nos campos conhecidos. */
export function normalizeDistanceDraft(raw: unknown): DraftDistance {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string).slice(0, 20) : "");
  const rounding = s("rounding");
  return {
    enabled: o.enabled === true,
    baseKm: s("baseKm"),
    basePrice: s("basePrice"),
    perKmPrice: s("perKmPrice"),
    maxRadiusKm: s("maxRadiusKm"),
    routeFactor: s("routeFactor"),
    rounding: rounding === "50" || rounding === "100" ? rounding : "0",
    minPrice: s("minPrice"),
    maxPrice: s("maxPrice"),
    estimatedDays: s("estimatedDays"),
  };
}
