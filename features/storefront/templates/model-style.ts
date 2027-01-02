import type { StorefrontTemplate } from "@/features/settings/appearance-schema";

/**
 * JON-266 parte C — o que cada modelo muda além da página inicial. Um registro
 * por modelo, no mesmo padrão de `registry.ts` (tabela de lookup, nunca lógica
 * espalhada): cartão, página do produto e carrinho leem daqui. Tudo derivado de
 * dados que já existem (descrição, opções do produto, segmento da loja): sem
 * coluna nova, sem migration, sem número inventado.
 */

/** Segmentos de `features/settings/schema.ts` (Configurações gerais). */
export type StoreSegment = "apparel" | "electronics" | "beauty" | "home" | "other";

export interface TemplateRecommendation {
  template: StorefrontTemplate;
  /** Frase curta, no tom do painel, que diz por que este modelo. */
  reason: string;
}

const RECOMMENDATION_BY_SEGMENT: Record<StoreSegment, TemplateRecommendation> = {
  apparel: { template: "fashion", reason: "Foto grande em 3:4, segunda foto ao passar o mouse e tamanho em destaque: feito para roupas." },
  electronics: { template: "tecnologia", reason: "Ficha técnica, preço e disponibilidade à vista: feito para quem compara." },
  beauty: { template: "beleza", reason: "Cada categoria vira uma coleção com fotos para deslizar." },
  home: { template: "commerce", reason: "Categorias em destaque, foto de ambiente nos banners e variações em amostras." },
  other: { template: "commerce", reason: "O mais completo, bom para qualquer catálogo." },
};

/** Modelo sugerido para o segmento que a loja escolheu em Configurações. Sem segmento (ou valor desconhecido): Commerce. */
export function recommendTemplate(segment: string | null | undefined): TemplateRecommendation {
  const known = segment && Object.prototype.hasOwnProperty.call(RECOMMENDATION_BY_SEGMENT, segment) ? (segment as StoreSegment) : "other";
  return RECOMMENDATION_BY_SEGMENT[known];
}

/** Moda e Editorial mostram a segunda foto ao passar o mouse (só em tela com mouse). */
const SECOND_PHOTO_TEMPLATES: ReadonlySet<StorefrontTemplate> = new Set(["fashion", "editorial"]);

export function usesSecondPhoto(template: StorefrontTemplate | string | null | undefined): boolean {
  return SECOND_PHOTO_TEMPLATES.has(template as StorefrontTemplate);
}

/** Como as opções do produto aparecem na página: tamanho em destaque (moda), amostras de cor (commerce) ou o padrão. */
export type OptionStyle = "default" | "size-emphasis" | "swatch";

const OPTION_STYLE_BY_TEMPLATE: Record<StorefrontTemplate, OptionStyle> = {
  commerce: "swatch",
  premium: "default",
  minimal: "default",
  editorial: "size-emphasis",
  fashion: "size-emphasis",
  mercado: "default",
  tecnologia: "default",
  beleza: "swatch",
};

export function optionStyleFor(template: StorefrontTemplate | string | null | undefined): OptionStyle {
  return OPTION_STYLE_BY_TEMPLATE[(template ?? "commerce") as StorefrontTemplate] ?? "default";
}

const SIZE_OPTION_NAMES = /^(tamanho|tam\.?|numero|número|numeracao|numeração|size)$/i;
const COLOR_OPTION_NAMES = /^(cor|cores|color|colour|tom)$/i;

export function isSizeOption(name: string): boolean {
  return SIZE_OPTION_NAMES.test(name.trim());
}

export function isColorOption(name: string): boolean {
  return COLOR_OPTION_NAMES.test(name.trim());
}

/** Nome de cor em português (ou inglês comum) → cor da amostra. Nome que não é reconhecido não ganha amostra: nunca chutamos a cor. */
const COLOR_SWATCHES: Record<string, string> = {
  preto: "#111111",
  branco: "#FFFFFF",
  cinza: "#8A8F98",
  grafite: "#3C4047",
  prata: "#C0C4CC",
  vermelho: "#D32F2F",
  vinho: "#6D1F2F",
  rosa: "#F06292",
  pink: "#E91E8C",
  roxo: "#7B1FA2",
  lilas: "#B39DDB",
  azul: "#1E66D0",
  marinho: "#14233F",
  turquesa: "#1FB5AD",
  verde: "#2E7D32",
  oliva: "#6B7A2A",
  amarelo: "#F4C20D",
  dourado: "#C9A227",
  laranja: "#F57C00",
  marrom: "#6D4C41",
  caramelo: "#B8743D",
  bege: "#D9C7A1",
  nude: "#E3BFA4",
  creme: "#F3EAD3",
  black: "#111111",
  white: "#FFFFFF",
  gray: "#8A8F98",
  red: "#D32F2F",
  blue: "#1E66D0",
  green: "#2E7D32",
};

function foldAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

export function swatchColorFor(valueName: string): string | null {
  return COLOR_SWATCHES[foldAccents(valueName)] ?? null;
}

/** Só vira amostra a opção de cor cujos valores são TODOS cores reconhecidas; uma opção mista fica como botões de texto. */
export function optionUsesSwatches(optionName: string, valueNames: readonly string[]): boolean {
  return isColorOption(optionName) && valueNames.length > 0 && valueNames.every((value) => swatchColorFor(value) !== null);
}

export interface ProductSpec {
  label: string;
  value: string;
}

export interface ProductDetails {
  /** Linhas "Rótulo: valor" da descrição do lojista, na ordem em que foram escritas. */
  specs: ProductSpec[];
  /** Linha "Garantia: ..." da descrição, quando o lojista escreveu. */
  warranty: string | null;
  /** Linha "Medidas: ..." (ou "Medida:") da descrição, quando o lojista escreveu. */
  measures: string | null;
}

const MAX_SPECS = 12;
const SPEC_LINE = /^\s*([^:\n]{2,32}):\s*(\S[^\n]{0,159})\s*$/;

/**
 * Ficha técnica e destaques a partir da descrição que o lojista já escreve: cada
 * linha "Rótulo: valor" vira uma linha da ficha (nunca texto inventado). Linha com
 * endereço (http), sem rótulo curto ou longa demais continua só na descrição.
 */
export function parseProductDetails(description: string | null | undefined): ProductDetails {
  const specs: ProductSpec[] = [];
  let warranty: string | null = null;
  let measures: string | null = null;
  for (const line of (description ?? "").split(/\r?\n/)) {
    const match = SPEC_LINE.exec(line);
    if (!match) continue;
    const label = (match[1] ?? "").trim();
    const value = (match[2] ?? "").trim();
    if (/https?:|www\./i.test(`${label}:${value}`) || /^\/\//.test(value)) continue;
    if (/^garantia$/i.test(label)) {
      warranty ??= value;
    } else if (/^medidas?$/i.test(label)) {
      measures ??= value;
    }
    if (specs.length < MAX_SPECS) specs.push({ label, value });
  }
  return { specs, warranty, measures };
}

export interface SpecOption {
  name: string;
  values: readonly string[];
}

/** Ficha técnica: as opções do produto (Cor, Armazenamento...) mais as linhas da descrição; rótulo repetido só aparece uma vez (a opção ganha). */
export function buildTechSheet(options: readonly SpecOption[], details: ProductDetails): ProductSpec[] {
  const rows: ProductSpec[] = options
    .filter((option) => option.values.length > 0)
    .map((option) => ({ label: option.name, value: option.values.join(", ") }));
  const taken = new Set(rows.map((row) => foldAccents(row.label)));
  for (const spec of details.specs) {
    if (taken.has(foldAccents(spec.label))) continue;
    taken.add(foldAccents(spec.label));
    rows.push(spec);
  }
  return rows;
}

export interface CartStyle {
  /** Lista de itens (o cartão que envolve as linhas). */
  list: string;
  /** Foto do item. */
  thumb: string;
  thumbSize: string;
  /** Nome do item. */
  name: string;
  /** Título "Seu carrinho". */
  title: string;
}

const CART_DEFAULT: CartStyle = {
  list: "rounded-xl border border-outline-variant/20 bg-surface-container-low px-4 md:col-span-2 md:px-6",
  thumb: "rounded-lg",
  thumbSize: "h-16 w-16",
  name: "font-label text-label-md text-on-surface",
  title: "font-headline text-headline-md text-on-surface",
};

/** Carrinho por modelo: foto em 3:4 na moda, títulos com serifa no editorial, lista densa na tecnologia e no mercado. */
const CART_STYLES: Record<StorefrontTemplate, CartStyle> = {
  commerce: CART_DEFAULT,
  premium: { ...CART_DEFAULT, list: "rounded-2xl border border-outline-variant/20 bg-surface-container-low px-5 md:col-span-2 md:px-8", title: "font-display text-display-lg-mobile text-on-surface md:text-display-lg" },
  minimal: { ...CART_DEFAULT, list: "border-y border-outline-variant/40 px-1 md:col-span-2", thumb: "rounded-none", title: "font-headline text-headline-md font-normal text-on-surface" },
  editorial: {
    ...CART_DEFAULT,
    list: "border-y border-outline-variant/40 px-1 md:col-span-2",
    thumb: "rounded-none",
    thumbSize: "h-20 w-16",
    name: "font-display text-lg italic text-on-surface",
    title: "font-display text-display-lg-mobile text-on-surface md:text-display-lg",
  },
  fashion: {
    ...CART_DEFAULT,
    list: "rounded-none border-y border-outline-variant/40 px-1 md:col-span-2 md:px-2",
    thumb: "rounded-none",
    thumbSize: "h-24 w-[4.5rem]",
    title: "font-display text-display-lg-mobile text-on-surface md:text-display-lg",
  },
  mercado: { ...CART_DEFAULT, list: "rounded-lg border border-outline-variant/30 bg-surface-container-lowest px-3 md:col-span-2 md:px-4", thumbSize: "h-14 w-14" },
  tecnologia: { ...CART_DEFAULT, list: "rounded-lg border border-outline-variant/40 bg-surface-container-lowest px-3 md:col-span-2 md:px-4", thumbSize: "h-14 w-14", name: "font-label text-label-md font-semibold text-on-surface" },
  beleza: { ...CART_DEFAULT, list: "rounded-2xl border border-outline-variant/20 bg-surface-container-low px-4 md:col-span-2 md:px-6", thumb: "rounded-xl", thumbSize: "h-20 w-16" },
};

export function cartStyleFor(template: StorefrontTemplate | string | null | undefined): CartStyle {
  return CART_STYLES[(template ?? "commerce") as StorefrontTemplate] ?? CART_DEFAULT;
}

/** Destaques logo abaixo do preço: o que o comprador quer saber antes de rolar a página. Cada um só aparece se existir o dado. */
export type ProductHighlight = "payment" | "warranty" | "measures";

const HIGHLIGHTS_BY_TEMPLATE: Record<StorefrontTemplate, readonly ProductHighlight[]> = {
  commerce: ["measures"],
  premium: ["measures"],
  minimal: [],
  editorial: ["measures"],
  fashion: ["measures"],
  mercado: [],
  tecnologia: ["payment", "warranty"],
  beleza: [],
};

export function highlightsFor(template: StorefrontTemplate | string | null | undefined): readonly ProductHighlight[] {
  return HIGHLIGHTS_BY_TEMPLATE[(template ?? "commerce") as StorefrontTemplate] ?? [];
}

/** Só a Tecnologia tem ficha técnica na página do produto (opções + linhas "Rótulo: valor" da descrição). */
export function showsTechSheet(template: StorefrontTemplate | string | null | undefined): boolean {
  return template === "tecnologia";
}

export interface HighlightLine {
  key: ProductHighlight;
  label: string;
  value: string;
}

/** Linhas de destaque do modelo, na ordem do registro, só com dado real (pagamento vem da configuração da loja; garantia e medidas, da descrição). */
export function buildHighlights(template: StorefrontTemplate | string | null | undefined, details: ProductDetails, payment: string | null): HighlightLine[] {
  const lines: HighlightLine[] = [];
  for (const key of highlightsFor(template)) {
    if (key === "payment" && payment) lines.push({ key, label: "Pagamento", value: payment });
    if (key === "warranty" && details.warranty) lines.push({ key, label: "Garantia", value: details.warranty });
    if (key === "measures" && details.measures) lines.push({ key, label: "Medidas", value: details.measures });
  }
  return lines;
}
