import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OrderSummary } from "@/components/storefront/order-summary";
import { formatPrice } from "@/features/products/format-price";
import { checkoutShippingSummary, type CheckoutShippingStatus } from "@/features/storefront/checkout-shipping-summary";

/** JON-222 visual 1 — o resumo do checkout nunca promete frete que não conhece. */
const summary = (status: CheckoutShippingStatus) => checkoutShippingSummary(status, formatPrice);

describe("frete no resumo do checkout, por estado", () => {
  it("sem CEP: pede o CEP e o total é sem frete", () => {
    expect(summary({ kind: "no_zip" })).toEqual({ shippingText: "Informe o CEP", totalLabel: "Total sem frete", shippingTotal: 0 });
  });

  it("calculando", () => {
    expect(summary({ kind: "calculating" })).toEqual({ shippingText: "Calculando…", totalLabel: "Total sem frete", shippingTotal: 0 });
  });

  it("opções sem escolha", () => {
    expect(summary({ kind: "needs_choice" })).toEqual({ shippingText: "Escolha a entrega", totalLabel: "Total sem frete", shippingTotal: 0 });
  });

  it("indisponível ou erro: não afirma preço", () => {
    const s = summary({ kind: "unavailable" });
    expect(s.shippingText).not.toMatch(/Grátis|R\$/);
    expect(s.totalLabel).toBe("Total sem frete");
  });

  it("loja sem frete configurado: a combinar", () => {
    expect(summary({ kind: "not_configured" })).toEqual({ shippingText: "A combinar com a loja", totalLabel: "Total sem frete", shippingTotal: 0 });
  });

  it("opção escolhida grátis: só aqui aparece 'Grátis'", () => {
    expect(summary({ kind: "chosen", price: 0 })).toEqual({ shippingText: "Grátis", totalLabel: "Total", shippingTotal: 0 });
  });

  it("opção escolhida com preço: valor e total definitivo", () => {
    const s = summary({ kind: "chosen", price: 19.9 });
    expect(s.shippingText).toMatch(/^R\$\s?19,90$/);
    expect(s).toMatchObject({ totalLabel: "Total", shippingTotal: 19.9 });
  });

  it("nenhum estado desconhecido diz 'Grátis'", () => {
    for (const kind of ["no_zip", "calculating", "needs_choice", "unavailable", "not_configured"] as const) {
      expect(summary({ kind }).shippingText, kind).not.toBe("Grátis");
    }
  });
});

describe("OrderSummary", () => {
  const items = [{ name: "Tênis", quantity: 1, unitPrice: 249.9, subtotal: 249.9 }];

  it("no checkout mostra o estado e 'Total sem frete'", () => {
    const html = renderToStaticMarkup(
      <OrderSummary discountTotal={0} items={items} shippingText="Informe o CEP" shippingTotal={0} subtotal={249.9} total={249.9} totalLabel="Total sem frete" />,
    );
    expect(html).toContain("Informe o CEP");
    expect(html).toContain("Total sem frete");
    expect(html).not.toContain("Grátis");
  });

  it("pedido já gravado (sem os textos do checkout) continua igual: valor gravado, 0 = Grátis, 'Total'", () => {
    const free = renderToStaticMarkup(<OrderSummary discountTotal={0} items={items} shippingTotal={0} subtotal={249.9} total={249.9} />);
    expect(free).toContain("Grátis");
    expect(free).toMatch(/>Total</);
    const paid = renderToStaticMarkup(<OrderSummary discountTotal={0} items={items} shippingTotal={19.9} subtotal={249.9} total={269.8} />);
    expect(paid).toMatch(/R\$\s?19,90/);
  });
});
