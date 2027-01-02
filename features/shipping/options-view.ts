import type { OwnDeliveryNotice, ShippingQuoteOption } from "@/lib/shipping/provider";

/**
 * F-1a — como a vitrine descreve cada opção de entrega (produto, carrinho e checkout usam a MESMA descrição). Puro: só formata
 * o que o servidor já calculou; nenhum preço é calculado aqui.
 */

const brl = (value: number) => value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Prazo da entrega própria em linguagem de cliente: "hoje", "amanhã", "em 3 dias". */
export function ownDeliveryTimeLabel(days: number): string {
  if (days <= 0) return "hoje";
  if (days === 1) return "amanhã";
  return `em ${days} dias`;
}

export interface ShippingOptionView {
  /** Primeira linha: o nome da modalidade ("Motoboy"). */
  title: string;
  /** Segunda linha: prazo e zona ("amanhã · Centro"), quando há. */
  detail: string | null;
  /** Preço à direita: "R$ 8,00" ou "Grátis". */
  priceLabel: string;
  /** Frete grátis atingido: a vitrine destaca. */
  highlightFree: boolean;
  /** "Faltam R$ 49,90 para frete grátis", quando a zona tem frete grátis e ele ainda não foi atingido. */
  hint: string | null;
}

export function describeOption(option: ShippingQuoteOption, businessDays: (days: number) => string): ShippingOptionView {
  const price = option.price === 0 ? "Grátis" : brl(option.price);
  if (option.type === "own_delivery") {
    const time = option.estimatedDays === null || option.estimatedDays === undefined ? null : ownDeliveryTimeLabel(option.estimatedDays);
    const parts = [time, option.zoneName?.trim() || null].filter((p): p is string => Boolean(p));
    return {
      title: option.name,
      detail: parts.length > 0 ? parts.join(" · ") : null,
      priceLabel: price,
      highlightFree: option.free === true,
      hint: option.missingForFree !== null && option.missingForFree !== undefined && option.missingForFree > 0 ? `Faltam ${brl(option.missingForFree)} para frete grátis` : null,
    };
  }
  if (option.type === "pickup") return { title: option.name, detail: "Retirada em: endereço da loja", priceLabel: price, highlightFree: false, hint: null };
  return { title: option.name, detail: option.estimatedDays ? `Até ${businessDays(option.estimatedDays)}` : null, priceLabel: price, highlightFree: false, hint: null };
}

/** Linha neutra quando a loja tem entrega própria mas ela não serve este CEP/carrinho. Sem botão, sem preço. */
export function ownDeliveryNoticeText(notice: OwnDeliveryNotice): string {
  return notice.kind === "out_of_area" ? "Entrega própria não atende este CEP" : `Entrega própria a partir de ${brl(notice.minOrder)} em produtos`;
}

/** Mais barata primeiro; empate mantém a ordem da loja. */
export function sortByPrice<T extends { price: number }>(options: T[]): T[] {
  return options.map((o, i) => ({ o, i })).sort((a, b) => a.o.price - b.o.price || a.i - b.i).map(({ o }) => o);
}
