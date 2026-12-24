import { readFileSync } from "node:fs";

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { OrderSummary } from "@/components/storefront/order-summary";
import type { OrderConfirmation } from "@/features/checkout/order-confirmation";
import { formatPrice } from "@/features/products/format-price";
import { buildOrderConfirmationEmail } from "@/lib/email/templates/order-confirmation";
import { recordedShippingDisplay } from "@/lib/orders/recorded-shipping";
import { buildOrderWhatsappMessage, type WhatsappOrderData } from "@/lib/whatsapp/message";

/**
 * JON-222 visual 1 — frete de pedido gravado: os três casos em cada saída
 * (confirmação, painel, e-mail e WhatsApp). Só apresentação.
 */
const CASES = {
  paid: { shippingTotal: 19.9, shippingMethod: "Correio padrão" },
  free: { shippingTotal: 0, shippingMethod: "Retirada na loja" },
  toAgree: { shippingTotal: 0, shippingMethod: null },
} as const;

describe("recordedShippingDisplay", () => {
  it("valor > 0: o preço gravado e 'Total'", () => {
    const d = recordedShippingDisplay(CASES.paid, "buyer", formatPrice);
    expect(d.shippingText).toMatch(/^R\$\s?19,90$/);
    expect(d.totalLabel).toBe("Total");
  });

  it("0 com modalidade gravada: 'Grátis' e 'Total'", () => {
    expect(recordedShippingDisplay(CASES.free, "buyer", formatPrice)).toEqual({ shippingText: "Grátis", totalLabel: "Total" });
  });

  it("sem modalidade gravada: a combinar (loja para o comprador, cliente para o lojista) e 'Total sem frete'", () => {
    expect(recordedShippingDisplay(CASES.toAgree, "buyer", formatPrice)).toEqual({ shippingText: "A combinar com a loja", totalLabel: "Total sem frete" });
    expect(recordedShippingDisplay(CASES.toAgree, "merchant", formatPrice)).toEqual({ shippingText: "A combinar com o cliente", totalLabel: "Total sem frete" });
    expect(recordedShippingDisplay({ shippingTotal: 0, shippingMethod: "  " }, "buyer", formatPrice).shippingText).toBe("A combinar com a loja");
  });
});

const items = [{ name: "Tênis", quantity: 1, unitPrice: 100, subtotal: 100 }];

describe("confirmação do pedido (OrderSummary com o pedido gravado)", () => {
  const render = (c: (typeof CASES)[keyof typeof CASES]) =>
    renderToStaticMarkup(
      <OrderSummary
        discountTotal={0}
        items={items}
        shippingTotal={c.shippingTotal}
        subtotal={100}
        total={100 + c.shippingTotal}
        {...recordedShippingDisplay(c, "buyer", formatPrice)}
      />,
    );

  it("três casos", () => {
    expect(render(CASES.paid)).toMatch(/R\$\s?19,90/);
    expect(render(CASES.paid)).toMatch(/>Total</);
    expect(render(CASES.free)).toContain("Grátis");
    const toAgree = render(CASES.toAgree);
    expect(toAgree).toContain("A combinar com a loja");
    expect(toAgree).toContain("Total sem frete");
    expect(toAgree).not.toContain("Grátis");
  });

  it("a página do pedido passa o pedido gravado à função única", () => {
    const page = readFileSync("app/loja/[slug]/pedido/[orderId]/page.tsx", "utf8");
    expect(page).toContain('recordedShippingDisplay(order, "buyer", formatPrice)');
  });
});

describe("painel do pedido", () => {
  it("usa a função única com o texto do lojista, sem 'Grátis' fixo", () => {
    const page = readFileSync("app/painel/pedidos/[id]/page.tsx", "utf8");
    expect(page).toMatch(/recordedShippingDisplay\(\{ shippingTotal: order\.shipping_total, shippingMethod: order\.shipping_method \}, "merchant", formatPrice\)/);
    expect(page).not.toMatch(/shipping_total === 0 \? "Grátis"/);
    expect(page).toContain("{shippingDisplay.totalLabel}");
  });
});

const BASE_EMAIL_ORDER: OrderConfirmation = {
  orderNumber: "1001",
  status: "confirmed",
  paymentStatus: "PENDING",
  orderSource: "vexo_checkout",
  requestedPaymentMethod: null,
  cashChangeFor: null,
  customerName: "Maria",
  shippingAddress: {
    zip: "01310100",
    street: "Av. Paulista",
    number: "1000",
    neighborhood: "Bela Vista",
    city: "São Paulo",
    state: "SP",
  },
  shippingMethod: "Entrega padrão",
  shippingProvider: "flat_rate",
  shippingEstimatedDays: 5,
  subtotal: 100,
  shippingTotal: 10,
  discountTotal: 0,
  total: 110,
  createdAt: new Date().toISOString(),
  items: [
    {
      productName: "Camiseta Básica",
      productSlug: "camiseta-basica",
      quantity: 2,
      unitPrice: 50,
      subtotal: 100,
      variantId: null,
      variantSku: null,
      variantLabel: null,
      variantOptions: null,
    },
  ],
};


describe("e-mail de confirmação", () => {
  const ctx = { storeName: "Loja Teste", orderUrl: "https://example.test/loja/x/pedido/1" };
  const html = (c: (typeof CASES)[keyof typeof CASES]) =>
    buildOrderConfirmationEmail({ ...BASE_EMAIL_ORDER, shippingTotal: c.shippingTotal, shippingMethod: c.shippingMethod, total: BASE_EMAIL_ORDER.subtotal + c.shippingTotal }, ctx).html;

  it("três casos", () => {
    expect(html(CASES.paid)).toMatch(/R\$\s?19,90/);
    expect(html(CASES.free)).toContain(">Grátis<");
    const toAgree = html(CASES.toAgree);
    expect(toAgree).toContain(">A combinar com a loja<");
    expect(toAgree).toContain(">Total sem frete<");
    expect(toAgree).not.toMatch(/>R\$\s?0,00</);
  });
});

describe("mensagem do WhatsApp (do cliente para a loja)", () => {
  const base: WhatsappOrderData = {
    orderNumber: "PED1",
    customerName: "Cliente",
    customerPhone: "11999999999",
    items: [{ productName: "Tênis", quantity: 1, unitPrice: 100, subtotal: 100 }],
    subtotal: 100,
    shippingTotal: 0,
    shippingMethod: null,
    total: 100,
    delivery: { kind: "pickup", storeAddress: null },
    requestedPaymentMethod: "pix",
    cashChangeFor: null,
  };
  const msg = (c: (typeof CASES)[keyof typeof CASES]) => buildOrderWhatsappMessage({ ...base, ...c, total: 100 + c.shippingTotal });

  it("três casos", () => {
    expect(msg(CASES.paid)).toMatch(/Entrega: R\$\s?19,90/);
    expect(msg(CASES.paid)).toMatch(/💰 TOTAL: R\$\s?119,90/);
    expect(msg(CASES.free)).toContain("Entrega: Grátis");
    expect(msg(CASES.toAgree)).toContain("Entrega: A combinar com a loja");
    expect(msg(CASES.toAgree)).toMatch(/💰 TOTAL SEM FRETE: R\$\s?100,00/);
    expect(msg(CASES.toAgree)).not.toMatch(/Entrega: R\$\s?0,00/);
  });
});
