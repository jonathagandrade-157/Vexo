import { formatZipRange, parseNeighborhoods, parseZipRanges, validateZones, type DeliveryZone, type ZoneIssue } from "./own-delivery-zones";

/**
 * F-1a — o que o editor de zonas (painel do lojista e ficha do master) manda: tudo em TEXTO, como a pessoa digitou. Este módulo
 * converte para `DeliveryZone`, aponta o que está errado e devolve a lista pronta para `save_own_delivery_zones`. Puro: o banco
 * valida tudo de novo (é ele quem manda).
 */

export interface DraftZone {
  id?: string;
  name: string;
  price: string;
  estimatedDays: string;
  minOrder: string;
  freeAbove: string;
  /** Uma faixa por linha: "01000-000 a 01999-999" ou um CEP só. */
  zipRanges: string;
  /** Um bairro por linha. */
  neighborhoods: string;
  city: string;
  state: string;
  active: boolean;
}

export const EMPTY_DRAFT_ZONE: DraftZone = { name: "", price: "", estimatedDays: "", minOrder: "", freeAbove: "", zipRanges: "", neighborhoods: "", city: "", state: "", active: true };

/** "8,50", "8.5", "1.250,00", " R$ 8 " → número; vazio → null; qualquer outra coisa → NaN (a validação recusa). */
export function parseMoneyText(raw: string): number | null {
  const text = raw.replace(/R\$/gi, "").trim();
  if (text === "") return null;
  const normalized = text.includes(",") ? text.replace(/\./g, "").replace(",", ".") : text;
  return /^\d+(\.\d+)?$/.test(normalized) ? Number(normalized) : Number.NaN;
}

function parseDays(raw: string): number | null {
  const text = raw.trim();
  if (text === "") return null;
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

export interface DraftParseResult {
  zones: DeliveryZone[];
  issues: ZoneIssue[];
}

export function zonesFromDrafts(drafts: DraftZone[]): DraftParseResult {
  const extra: ZoneIssue[] = [];
  const zones = drafts.map((d, index): DeliveryZone => {
    const { ranges, invalid } = parseZipRanges(d.zipRanges);
    if (invalid.length > 0) extra.push({ zoneIndex: index, code: "range_invalid", message: `Não entendi esta faixa de CEP: "${invalid[0]}". Use 01000-000 a 01999-999 ou um CEP só.` });
    const price = parseMoneyText(d.price);
    return {
      ...(d.id ? { id: d.id } : {}),
      name: d.name.trim(),
      // Preço vazio é erro (a zona sempre tem preço; "0" é frete grátis sempre).
      price: price === null ? Number.NaN : price,
      estimatedDays: parseDays(d.estimatedDays),
      minOrder: parseMoneyText(d.minOrder),
      freeAbove: parseMoneyText(d.freeAbove),
      zipRanges: ranges,
      neighborhoods: parseNeighborhoods(d.neighborhoods),
      city: d.city.trim() || null,
      state: d.state.trim().toUpperCase() || null,
      active: d.active,
    };
  });
  return { zones, issues: [...validateZones(zones), ...extra] };
}

const toText = (v: number | null) => (v === null ? "" : String(v).replace(".", ","));

/** Zona gravada → texto do editor. Bairros voltam como foram guardados (minúsculas, sem acento). */
export function draftFromZone(zone: DeliveryZone): DraftZone {
  return {
    ...(zone.id ? { id: zone.id } : {}),
    name: zone.name,
    price: toText(zone.price),
    estimatedDays: zone.estimatedDays === null ? "" : String(zone.estimatedDays),
    minOrder: toText(zone.minOrder),
    freeAbove: toText(zone.freeAbove),
    zipRanges: zone.zipRanges.map(formatZipRange).join("\n"),
    neighborhoods: zone.neighborhoods.join("\n"),
    city: zone.city ?? "",
    state: zone.state ?? "",
    active: zone.active,
  };
}

/** Formato que o RPC espera (camelCase, números). */
export function zonesToRpcPayload(zones: DeliveryZone[]) {
  return zones.map((z) => ({
    id: z.id ?? null,
    name: z.name,
    price: z.price,
    estimatedDays: z.estimatedDays,
    minOrder: z.minOrder,
    freeAbove: z.freeAbove,
    zipRanges: z.zipRanges.map((r) => ({ from: r.from, to: r.to })),
    neighborhoods: z.neighborhoods,
    city: z.city,
    state: z.state,
    active: z.active,
  }));
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Dado que chegou do navegador (JSON qualquer) → rascunho com só texto, com tamanho limitado. Nunca confia no formato. */
export function normalizeDraft(raw: unknown): DraftZone {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const id = typeof r.id === "string" && /^[0-9a-f-]{36}$/i.test(r.id) ? r.id : undefined;
  return {
    ...(id ? { id } : {}),
    name: str(r.name, 80),
    price: str(r.price, 20),
    estimatedDays: str(r.estimatedDays, 4),
    minOrder: str(r.minOrder, 20),
    freeAbove: str(r.freeAbove, 20),
    zipRanges: str(r.zipRanges, 2000),
    neighborhoods: str(r.neighborhoods, 5000),
    city: str(r.city, 80),
    state: str(r.state, 2),
    active: r.active !== false,
  };
}
