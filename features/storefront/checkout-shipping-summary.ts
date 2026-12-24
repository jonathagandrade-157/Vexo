/**
 * JON-222 visual 1 — o que o resumo do checkout diz sobre o frete.
 *
 * Antes, `selectedOption?.price ?? 0` virava "Frete: Grátis" e um total
 * sem frete antes mesmo do CEP, numa loja que cobra frete. Agora cada
 * estado diz só o que se sabe; enquanto o frete não é conhecido, a linha
 * final é "Total sem frete". Só UI: o valor cobrado continua vindo da
 * opção escolhida e o servidor revalida o preço no envio do pedido.
 */
export type CheckoutShippingStatus =
  | { kind: "not_configured" } // loja sem frete no checkout (shipping_settings desligado)
  | { kind: "no_zip" }
  | { kind: "calculating" }
  | { kind: "needs_choice" } // há opções, nenhuma escolhida
  | { kind: "unavailable" } // sem opção, CEP inválido, erro ou limite de tentativas
  | { kind: "chosen"; price: number };

export interface CheckoutShippingSummary {
  /** Texto da linha "Frete". */
  shippingText: string;
  /** Rótulo da linha final. */
  totalLabel: "Total" | "Total sem frete";
  /** Frete que entra no total (0 enquanto não for conhecido). */
  shippingTotal: number;
}

const UNKNOWN_TEXT: Record<Exclude<CheckoutShippingStatus["kind"], "chosen">, string> = {
  not_configured: "A combinar com a loja",
  no_zip: "Informe o CEP",
  calculating: "Calculando…",
  needs_choice: "Escolha a entrega",
  unavailable: "Indisponível",
};

export function checkoutShippingSummary(status: CheckoutShippingStatus, formatPrice: (value: number) => string): CheckoutShippingSummary {
  if (status.kind === "chosen") {
    return { shippingText: status.price === 0 ? "Grátis" : formatPrice(status.price), totalLabel: "Total", shippingTotal: status.price };
  }
  return { shippingText: UNKNOWN_TEXT[status.kind], totalLabel: "Total sem frete", shippingTotal: 0 };
}
