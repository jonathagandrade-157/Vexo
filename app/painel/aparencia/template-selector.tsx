"use client";

import { useState } from "react";

import { STOREFRONT_TEMPLATES, STOREFRONT_TEMPLATE_LABELS, type StorefrontTemplate } from "@/features/settings/appearance-schema";
import { STORE_FORMAT_SEGMENTS, STORE_FORMATS, type StoreFormatSegment } from "@/features/settings/store-formats";
import { STOREFRONT_THEME_BY_TEMPLATE } from "@/features/storefront/store-identity";
import { recommendTemplate } from "@/features/storefront/templates/model-style";
import { Icon } from "@/components/ui/icon";

const TEMPLATE_DESCRIPTIONS: Record<StorefrontTemplate, string> = {
  commerce: "O mais completo, feito para vender mais. Ideal para lojas com muitos produtos e promoções.",
  premium: "Sofisticado e elegante. Ideal para produtos de alto valor e marcas de luxo.",
  minimal: "Limpo, simples e direto. Ideal para marcas autorais e lojas com catálogo reduzido.",
  editorial: "Mais espaço para fotos e textos que contam a história da marca.",
  fashion: "Moderno e visual, inspirado em moda. Ideal para roupas, perfumes e marcas de estilo de vida.",
  mercado: "Compra rápida e recorrente: categorias sempre à mão e cards compactos com quantidade.",
  tecnologia: "Feito para comparar: preço e disponibilidade em destaque, lista densa no computador.",
  beleza: "Descoberta por coleção: cada categoria vira uma seção com foto da loja e produtos para deslizar.",
};

/** Segmentos de cada modelo: os mesmos do catálogo de formatos (uma fonte só). */
function templatesFor(segment: StoreFormatSegment | null): readonly StorefrontTemplate[] {
  if (!segment) return STOREFRONT_TEMPLATES;
  const inSegment = new Set(STORE_FORMATS.filter((format) => format.segment === segment).map((format) => format.template));
  return STOREFRONT_TEMPLATES.filter((template) => inSegment.has(template));
}

/**
 * Miniatura do modelo: a estrutura de cada um (onde ficam destaque,
 * categorias, cards ou coleções), nas cores que estão no editor. A prévia fiel,
 * com os produtos da loja, é a da direita.
 */
function TemplateThumbnail({ template, primary, secondary }: { template: StorefrontTemplate; primary: string; secondary: string }) {
  const dark = STOREFRONT_THEME_BY_TEMPLATE[template] === "dark";
  const card = dark ? "bg-white/25" : "bg-neutral-300";
  const line = dark ? "bg-white/40" : "bg-neutral-400";
  const cards = (n: number, className = "h-3") => Array.from({ length: n }, (_, i) => <span className={`${className} flex-1 rounded-[2px] ${card}`} key={i} />);
  let body;
  switch (template) {
    case "mercado":
      body = (
        <span className="flex flex-1 gap-1">
          <span className="flex w-4 flex-col gap-0.5">{Array.from({ length: 4 }, (_, i) => <span className={`h-1 rounded-[1px] ${line}`} key={i} />)}</span>
          <span className="grid flex-1 grid-cols-3 gap-0.5">{Array.from({ length: 6 }, (_, i) => <span className={`rounded-[2px] ${card}`} key={i} />)}</span>
        </span>
      );
      break;
    case "tecnologia":
      body = (
        <span className="flex flex-1 flex-col gap-0.5">
          {Array.from({ length: 4 }, (_, i) => (
            <span className="flex items-center gap-1" key={i}>
              <span className={`h-2.5 w-3 rounded-[2px] ${card}`} />
              <span className={`h-1 flex-1 rounded-[1px] ${line}`} />
              <span className="h-1 w-2 rounded-[1px]" style={{ backgroundColor: primary }} />
            </span>
          ))}
        </span>
      );
      break;
    case "beleza":
      body = (
        <span className="flex flex-1 flex-col gap-1">
          <span className="h-5 rounded-[3px]" style={{ backgroundColor: secondary }} />
          <span className="flex gap-0.5">{cards(4, "h-4")}</span>
        </span>
      );
      break;
    case "editorial":
      body = (
        <span className="grid flex-1 grid-cols-3 grid-rows-2 gap-0.5">
          <span className="col-span-2 row-span-2 rounded-[2px]" style={{ backgroundColor: secondary }} />
          <span className={`rounded-[2px] ${card}`} />
          <span className={`rounded-[2px] ${card}`} />
        </span>
      );
      break;
    case "premium":
      body = (
        <span className="flex flex-1 flex-col items-center gap-1">
          <span className="h-5 w-full rounded-[2px]" style={{ backgroundColor: secondary }} />
          <span className="flex w-2/3 gap-1">{cards(2, "h-4")}</span>
        </span>
      );
      break;
    case "minimal":
      body = (
        <span className="flex flex-1 flex-col gap-1.5">
          <span className={`mx-auto h-0.5 w-2/3 ${line}`} />
          <span className="flex gap-1.5">{cards(3, "h-6")}</span>
        </span>
      );
      break;
    default:
      // commerce e fashion: destaque com botão e grade de cards.
      body = (
        <span className="flex flex-1 flex-col gap-1">
          <span className="flex h-4 items-center rounded-[2px] px-1" style={{ backgroundColor: dark ? "rgba(255,255,255,0.12)" : secondary }}>
            <span className="h-1.5 w-4 rounded-[1px]" style={{ backgroundColor: primary }} />
          </span>
          <span className="flex gap-0.5">{cards(4, "h-4")}</span>
        </span>
      );
  }
  return (
    <span
      aria-hidden
      className={`mt-1 flex h-16 w-24 shrink-0 flex-col gap-1 overflow-hidden rounded-lg border border-surface-container-highest p-1.5 ${dark ? "bg-neutral-900" : "bg-white"}`}
      data-testid="template-thumbnail"
    >
      <span className="flex items-center justify-between">
        <span className={`h-1 w-5 rounded-[1px] ${line}`} />
        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: primary }} />
      </span>
      {body}
    </span>
  );
}

/**
 * Modelos de Aparência. Clicar num card muda só a prévia da direita (loja
 * real, com os produtos do lojista); a loja publicada muda depois da
 * confirmação no editor. Filtro por segmento com os mesmos segmentos do
 * catálogo de formatos. Miniatura com a estrutura de cada modelo nas cores
 * do editor (antes, um retângulo cinza igual para todos).
 */
export function TemplateSelector({
  value,
  onChange,
  disabled,
  primaryColor,
  secondaryColor,
  segment,
  usingSamples = false,
}: {
  /** Segmento da loja (Configurações gerais): decide o modelo recomendado. */
  segment?: string | null;
  /** A loja ainda não tem produto: a prévia mostra exemplos. */
  usingSamples?: boolean;
  value: StorefrontTemplate;
  onChange: (template: StorefrontTemplate) => void;
  disabled?: boolean;
  primaryColor: string;
  secondaryColor: string;
}) {
  const [formatSegment, setSegment] = useState<StoreFormatSegment | null>(null);
  const recommendation = recommendTemplate(segment);
  // O recomendado vem primeiro; o resto segue a ordem de sempre.
  const templates = [...templatesFor(formatSegment)].sort((a, b) => Number(b === recommendation.template) - Number(a === recommendation.template));
  const chip = (active: boolean) =>
    active
      ? "inline-flex min-h-11 items-center rounded-full border-2 border-primary bg-primary/10 px-4 font-label text-label-sm text-on-surface"
      : "inline-flex min-h-11 items-center rounded-full border border-surface-container-highest px-4 font-label text-label-sm text-on-surface-variant hover:border-primary/40";
  return (
    <div className="flex flex-col gap-3" data-testid="template-selector">
      <p className="font-body text-body-sm text-on-surface-variant" data-testid="template-selector-note">
        {usingSamples
          ? "Sua loja ainda não tem produtos: a prévia usa exemplos, que nunca aparecem na loja publicada. "
          : "A prévia usa os produtos da sua loja. "}
        Trocar de modelo não apaga produtos, cores, logo nem banners.
      </p>
      <div aria-label="Filtrar modelos por segmento" className="flex flex-wrap gap-2" role="group">
        <button aria-pressed={formatSegment === null} className={chip(formatSegment === null)} onClick={() => setSegment(null)} type="button">
          Todos
        </button>
        {STORE_FORMAT_SEGMENTS.map((item) => (
          <button aria-pressed={formatSegment === item} className={chip(formatSegment === item)} key={item} onClick={() => setSegment(item)} type="button">
            {item}
          </button>
        ))}
      </div>
      {templates.map((template) => {
        const selected = template === value;
        return (
          <button
            className={
              selected
                ? "flex items-start gap-4 rounded-xl border-2 border-primary bg-primary/5 p-4 text-left transition-colors"
                : "flex items-start gap-4 rounded-xl border border-surface-container-highest bg-surface-container-lowest p-4 text-left transition-colors hover:border-primary/40"
            }
            aria-pressed={selected}
            data-template={template}
            disabled={disabled}
            key={template}
            onClick={() => onChange(template)}
            type="button"
          >
            <TemplateThumbnail primary={primaryColor} secondary={secondaryColor} template={template} />
            <span className="flex flex-1 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-label text-label-md text-on-surface">
                  {STOREFRONT_TEMPLATE_LABELS[template]}
                </span>
                {template === recommendation.template ? (
                  <span className="rounded-full bg-primary-container px-2 py-0.5 font-label text-label-sm text-on-primary-container" data-testid="template-recommended">
                    Recomendado para a sua loja
                  </span>
                ) : null}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant">{template === recommendation.template ? recommendation.reason : TEMPLATE_DESCRIPTIONS[template]}</span>
            </span>
            <span
              aria-hidden
              className={
                selected
                  ? "mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-on-primary"
                  : "mt-1 h-5 w-5 shrink-0 rounded-full border border-outline-variant"
              }
            >
              {selected ? <Icon name="check" size={14} /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
