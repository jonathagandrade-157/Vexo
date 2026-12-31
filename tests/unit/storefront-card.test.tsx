/**
 * JON-222 etapa 7 — card da vitrine.
 *
 * Disponibilidade com os dados públicos da listagem (mesmo critério da
 * página do produto) e a ação certa por estado: "Adicionar" só para produto
 * simples disponível, "Escolher opções" para produto com variantes,
 * "Esgotado" sem compra. Sem foto mostra o aviso; nome longo leva o nome
 * completo no título; abrir o produto e a ação ficam separados.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/storefront/quick-add-button", () => ({
  QuickAddButton: ({ productId, productName }: { productId: string; productName: string }) => (
    <button aria-label={`Adicionar ${productName} ao carrinho`} data-product={productId} type="submit">
      Adicionar
    </button>
  ),
}));
vi.mock("@/features/products/image-storage", () => ({ getProductImagePublicUrl: (path: string) => `https://cdn.test/${path}` }));

import { StorefrontProductCard } from "@/components/storefront/storefront-product-card";
import { cardAvailability } from "@/features/storefront/card-availability";
import type { PublicProductSummary } from "@/features/storefront/catalog";

describe("cardAvailability", () => {
  it("simples sem linha de estoque: não controlado, disponível", () => {
    expect(cardAvailability(null, [])).toEqual({ hasVariants: false, inStock: true });
  });
  it("simples com saldo e zerado", () => {
    expect(cardAvailability([{ stock_quantity: 4, variant_id: null }], null)).toEqual({ hasVariants: false, inStock: true });
    expect(cardAvailability({ stock_quantity: 0, variant_id: null }, null)).toEqual({ hasVariants: false, inStock: false });
  });
  it("produto simples com 1 a 3 unidades avisa as últimas; acima disso o número não sai", () => {
    expect(cardAvailability([{ stock_quantity: 3, variant_id: null }], null)).toEqual({ hasVariants: false, inStock: true, lastUnits: 3 });
    expect(cardAvailability([{ stock_quantity: 1, variant_id: null }], null)).toEqual({ hasVariants: false, inStock: true, lastUnits: 1 });
    expect(cardAvailability([{ stock_quantity: 4, variant_id: null }], null)).not.toHaveProperty("lastUnits");
    expect(cardAvailability({ stock_quantity: 0, variant_id: null }, null)).not.toHaveProperty("lastUnits");
    expect(cardAvailability(null, [])).not.toHaveProperty("lastUnits");
    // com variantes não há número único: nada de "últimas"
    expect(cardAvailability([{ stock_quantity: 1, variant_id: "v1" }], [{ id: "v1" }])).not.toHaveProperty("lastUnits");
  });
  it("com variantes: disponível se ao menos uma variante ativa tem saldo ou não controla estoque", () => {
    const variants = [{ id: "v1" }, { id: "v2" }];
    expect(cardAvailability([{ stock_quantity: 0, variant_id: "v1" }, { stock_quantity: 2, variant_id: "v2" }], variants)).toEqual({ hasVariants: true, inStock: true });
    expect(cardAvailability([{ stock_quantity: 0, variant_id: "v1" }], variants)).toEqual({ hasVariants: true, inStock: true });
    expect(cardAvailability([{ stock_quantity: 0, variant_id: "v1" }, { stock_quantity: 0, variant_id: "v2" }], variants)).toEqual({ hasVariants: true, inStock: false });
  });
  it("só variantes inativas (opções visíveis, nenhuma variante ativa): Esgotado, não Adicionar", () => {
    expect(cardAvailability(null, [], [{ id: "o1" }])).toEqual({ hasVariants: true, inStock: false });
    expect(cardAvailability([{ stock_quantity: 5, variant_id: null }], null, [{ id: "o1" }])).toEqual({ hasVariants: true, inStock: false });
    // Com variante ativa, as opções não mudam nada.
    expect(cardAvailability(null, [{ id: "v1" }], [{ id: "o1" }])).toEqual({ hasVariants: true, inStock: true });
  });
  it("com variantes, a linha do produto não decide (a compra é sempre por variante)", () => {
    expect(cardAvailability([{ stock_quantity: 9, variant_id: null }, { stock_quantity: 0, variant_id: "v1" }], [{ id: "v1" }])).toEqual({ hasVariants: true, inStock: false });
  });
});

function product(overrides: Partial<PublicProductSummary> = {}): PublicProductSummary {
  return { id: "p1", name: "Camiseta básica", slug: "camiseta", price: 50, promotional_price: null, main_image: "a.png", category: null, inStock: true, hasVariants: false, ...overrides };
}
const render = (p: PublicProductSummary, variant?: "fashion") => renderToStaticMarkup(<StorefrontProductCard product={p} storeSlug="loja" variant={variant} />);

describe("StorefrontProductCard (JON-222 etapa 7)", () => {
  it("simples disponível: Adicionar, separado do link do produto", () => {
    const html = render(product());
    expect(html).toContain('data-state="add"');
    expect(html).toContain('aria-label="Adicionar Camiseta básica ao carrinho"');
    expect(html).not.toContain("Escolher opções");
    // o botão não fica dentro do link (abrir e executar separados)
    const link = html.slice(html.indexOf("<a"), html.indexOf("</a>"));
    expect(link).not.toContain("<button");
  });

  it("com variantes: Escolher opções leva à página do produto", () => {
    const html = render(product({ hasVariants: true }));
    expect(html).toContain('data-state="options"');
    expect(html).toMatch(/<a[^>]*aria-label="Escolher opções de Camiseta básica"[^>]*href="\/loja\/loja\/produto\/camiseta"|<a[^>]*href="\/loja\/loja\/produto\/camiseta"[^>]*>Escolher opções/);
    expect(html).not.toContain("ao carrinho");
  });

  it("esgotado (simples ou com variantes): sem compra, marcado no card e no botão desabilitado", () => {
    for (const p of [product({ inStock: false }), product({ inStock: false, hasVariants: true })]) {
      const html = render(p);
      expect(html).toContain('data-state="sold_out"');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Esgotado<\/button>/);
      expect(html).not.toContain("ao carrinho");
      expect(html).not.toContain("Escolher opções");
    }
  });

  it("últimas unidades: aviso honesto só no produto simples disponível (1 = 'Última unidade')", () => {
    expect(render(product({ lastUnits: 2 }))).toContain("Últimas 2 unidades");
    expect(render(product({ lastUnits: 1 }))).toContain("Última unidade");
    expect(render(product({}))).not.toContain("storefront-card-last-units");
    // esgotado e "Escolher opções" nunca mostram o aviso de últimas unidades
    expect(render(product({ inStock: false, lastUnits: 2 }))).not.toContain("storefront-card-last-units");
    expect(render(product({ hasVariants: true, lastUnits: 2 }))).not.toContain("storefront-card-last-units");
  });

  it("esgotado tem prioridade sobre o selo de oferta", () => {
    const html = render(product({ inStock: false, promotional_price: 40 }));
    expect(html).not.toContain("Oferta");
  });

  it("sem foto mostra o aviso; nome longo leva o nome completo no título", () => {
    const longName = "Jaqueta corta-vento impermeável com capuz removível e bolsos laterais edição especial inverno";
    const html = render(product({ main_image: null, name: longName }));
    expect(html).toContain("Sem foto");
    expect(html).toContain(`title="${longName}"`);
    expect(html).toContain("line-clamp-2");
  });

  it("tema escuro (fashion): esgotado usa o estilo apagado do tema", () => {
    expect(render(product({ inStock: false }), "fashion")).toContain("text-white/60");
  });
});
