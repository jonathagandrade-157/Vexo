import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CommerceHome } from "@/components/storefront/templates/commerce/home";
import { EditorialHome } from "@/components/storefront/templates/editorial/home";
import { FashionHome } from "@/components/storefront/templates/fashion/home";
import { MinimalHome } from "@/components/storefront/templates/minimal/home";
import { PremiumHome } from "@/components/storefront/templates/premium/home";
import { BelezaHome } from "@/components/storefront/templates/beleza/home";
import { MercadoHome } from "@/components/storefront/templates/mercado/home";
import { TecnologiaHome } from "@/components/storefront/templates/tecnologia/home";
import { getStorefrontHomeComponent, resolveStorefrontTemplate } from "@/features/storefront/templates/registry";
import type { StorefrontHomeProps } from "@/features/storefront/templates/types";

/**
 * Sprint 1 — Fase B2 §15.2/§15.3. O registry é uma tabela de lookup pura
 * (`features/storefront/templates/registry.ts`) — este teste confirma que
 * cada um dos 5 valores de `storefront_template` resolve exatamente para
 * o componente esperado, e que qualquer valor fora dos 5 (incluindo
 * null/undefined, que nunca deveriam chegar aqui dado o NOT NULL + CHECK
 * de produção, mas são tratados defensivamente) cai em Commerce — nunca
 * quebra a página, nunca renderiza nada indefinido.
 */
describe("getStorefrontHomeComponent", () => {
  it.each(["commerce", "premium", "minimal", "editorial", "fashion", "mercado", "tecnologia", "beleza"])(
    "%s keeps the promotions navigation destination when there are no offers",
    (template) => {
      const props: StorefrontHomeProps = {
        tenant: {
          id: "tenant", name: "Loja de teste", slug: "loja-de-teste", segment: null,
          description: null, instagram_handle: null, whatsapp_phone: null, contact_email: null,
          logo_url: null, primary_color: null, secondary_color: null, storefront_template: "commerce", checkout_mode: "whatsapp",
        },
        categories: [], products: [], promotions: [], banners: [],
      };
      const html = renderToStaticMarkup(createElement(getStorefrontHomeComponent(template), props));
      expect(html.match(/id="promocoes"/g)).toHaveLength(1);
      expect(html).toContain("Nenhuma promoção no momento.");
    },
  );

  it("resolve cada um dos 5 templates para o componente correto", () => {
    expect(getStorefrontHomeComponent("commerce")).toBe(CommerceHome);
    expect(getStorefrontHomeComponent("premium")).toBe(PremiumHome);
    expect(getStorefrontHomeComponent("minimal")).toBe(MinimalHome);
    expect(getStorefrontHomeComponent("editorial")).toBe(EditorialHome);
    expect(getStorefrontHomeComponent("fashion")).toBe(FashionHome);
    expect(getStorefrontHomeComponent("mercado")).toBe(MercadoHome);
    expect(getStorefrontHomeComponent("tecnologia")).toBe(TecnologiaHome);
    expect(getStorefrontHomeComponent("beleza")).toBe(BelezaHome);
  });

  it("modelo desconhecido vira commerce também para a lista de resultados e o tema", () => {
    for (const value of ["lookbook", "Mercado", "", null, undefined]) expect(resolveStorefrontTemplate(value)).toBe("commerce");
    for (const value of ["mercado", "tecnologia", "beleza"]) expect(resolveStorefrontTemplate(value)).toBe(value);
  });

  it("faz fallback seguro para Commerce com um valor desconhecido", () => {
    expect(getStorefrontHomeComponent("lookbook")).toBe(CommerceHome);
    expect(getStorefrontHomeComponent("nao-existe")).toBe(CommerceHome);
  });

  it("faz fallback seguro para Commerce com null/undefined", () => {
    expect(getStorefrontHomeComponent(null)).toBe(CommerceHome);
    expect(getStorefrontHomeComponent(undefined)).toBe(CommerceHome);
  });
});

/** JON-222 visual 4 item A — loja vazia, produto sem foto e uma categoria só nos 3 modelos novos. */
describe("modelos novos: casos de borda", () => {
  const tenant: StorefrontHomeProps["tenant"] = {
    id: "tenant", name: "Loja de teste", slug: "loja-de-teste", segment: null,
    description: null, instagram_handle: null, whatsapp_phone: null, contact_email: null,
    logo_url: null, primary_color: null, secondary_color: null, storefront_template: "mercado", checkout_mode: "whatsapp",
  };
  const category = { id: "c1", name: "Cuidados", slug: "cuidados" };
  const product = {
    id: "p1", name: "Sérum sem foto", slug: "serum", price: 120, promotional_price: null, main_image: null,
    category, inStock: true, hasVariants: false,
  };
  const render = (template: string, props: Partial<StorefrontHomeProps>) =>
    renderToStaticMarkup(createElement(getStorefrontHomeComponent(template), { tenant, categories: [], products: [], promotions: [], banners: [], ...props }));

  it.each(["mercado", "tecnologia", "beleza"])("%s vazio: aviso de produtos em breve, âncoras do menu e nenhum card", (template) => {
    const html = render(template, {});
    expect(html).toContain("Em breve, novos produtos por aqui.");
    expect(html.match(/id="produtos"/g)).toHaveLength(1);
    expect(html.match(/id="sobre"/g)).toHaveLength(1);
    expect(html).not.toContain('data-testid="storefront-card"');
    expect(html).not.toContain('id="categorias"');
  });

  it.each(["mercado", "tecnologia", "beleza"])("%s com um produto sem foto: mostra o aviso de sem foto, sem imagem quebrada", (template) => {
    const html = render(template, { categories: [category], products: [product] });
    expect(html).toContain('data-testid="storefront-card-no-image"');
    expect(html).not.toContain("<img");
  });

  it("beleza com uma categoria só: uma coleção, sem a fileira de atalhos, capa na cor de apoio quando não há foto", () => {
    const html = render("beleza", { categories: [category], products: [product] });
    expect(html.match(/data-testid="storefront-collection"/g)).toHaveLength(1);
    expect(html).not.toContain('aria-label="Coleções"');
    expect(html).toContain('id="colecao-cuidados"');
    expect(html).toContain("bg-[var(--store-secondary)]/15");
  });

  it("beleza com coleções do banco: total real (não o tamanho da fileira) e 'Ver tudo'", () => {
    const html = render("beleza", {
      categories: [category],
      products: [],
      collections: [{ category, products: [product], total: 26 }, { category: null, products: [{ ...product, id: "p9", slug: "solto", category: null }], total: 12 }],
    });
    expect(html).toContain("26 produtos");
    expect(html).toContain("12 produtos");
    expect(html).toContain("?todos=1#produtos");
    expect(html).toContain('data-testid="beleza-ver-todos"');
    expect(html).not.toContain('data-testid="listing-pagination"');
  });

  it("beleza: produtos sem categoria fecham em uma coleção à parte", () => {
    const html = render("beleza", { categories: [category], products: [product, { ...product, id: "p2", slug: "solto", category: null }] });
    expect(html).toContain('id="colecao-mais-produtos"');
    expect(html).toContain("Mais produtos");
  });

  it("tecnologia: total real da loja (não só a página) e disponibilidade no card", () => {
    const html = render("tecnologia", {
      products: [product, { ...product, id: "p2", slug: "esgotado", inStock: false }],
      listing: { total: 1204, page: 1, pageCount: 51 },
    });
    expect(html).toContain("1.204 produtos no catálogo");
    expect(html).toContain('data-testid="listing-pagination"');
    expect(html).toContain("Em estoque");
    expect(html).toContain("Esgotado");
  });

  it("mercado: categorias com atalho para todos e card com quantidade", () => {
    const html = render("mercado", { categories: [category], products: [product] });
    expect(html).toContain('aria-label="Categorias"');
    expect(html).toContain('href="?categoria=cuidados"');
    expect(html).toContain('data-testid="card-quantity"');
  });
});
