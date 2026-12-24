import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { OrderSummary, OrderSummaryItems } from "@/components/storefront/order-summary";
import { checkoutItemCount, itemCountLabel } from "@/features/storefront/checkout-mini-summary";

describe("resumo recolhido do checkout (JON-222 visual 2)", () => {
  it("conta unidades, não linhas", () => {
    expect(checkoutItemCount([{ quantity: 2 }, { quantity: 1 }])).toBe(3);
    expect(checkoutItemCount([])).toBe(0);
  });

  it("singular e plural", () => {
    expect(itemCountLabel(1)).toBe("1 item");
    expect(itemCountLabel(0)).toBe("0 itens");
    expect(itemCountLabel(3)).toBe("3 itens");
  });
});

describe("miniaturas do resumo", () => {
  beforeAll(() => vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321"));
  const items = [
    { name: "Tênis", quantity: 1, unitPrice: 100, subtotal: 100, imagePath: "t/products/tenis.jpg", variantId: "v1" },
    { name: "Boné", quantity: 2, unitPrice: 30, subtotal: 60, imagePath: null, variantId: "v2" },
  ];

  it("com foto: imagem decorativa (o nome está ao lado); sem foto: substituto", () => {
    const html = renderToStaticMarkup(<OrderSummaryItems items={items} showThumbnails />);
    expect(html.match(/data-testid="order-summary-thumb"/g)).toHaveLength(2);
    expect(html.match(/data-testid="order-summary-thumb-empty"/g)).toHaveLength(1);
    expect(html).toMatch(/<img[^>]*alt=""/);
    expect(html).toContain("Tênis");
    expect(html).toContain("Boné");
  });

  it("pedido gravado (sem showThumbnails) continua sem miniatura", () => {
    const html = renderToStaticMarkup(<OrderSummary discountTotal={0} items={items} shippingTotal={0} subtotal={160} total={160} />);
    expect(html).not.toContain("order-summary-thumb");
  });
});
