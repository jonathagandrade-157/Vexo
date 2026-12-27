import { describe, expect, it } from "vitest";

import { STOREFRONT_TEMPLATES } from "@/features/settings/appearance-schema";
import {
  STOREFRONT_THEME_BY_TEMPLATE,
  storefrontStoreFromTenant,
  storefrontTheme,
  unconfiguredStorefrontStore,
} from "@/features/storefront/store-identity";
import {
  buildStoreThemeStyle,
  contrastRatio,
  DEFAULT_STORE_PRIMARY_COLOR,
  MIN_TEXT_CONTRAST,
  readableAccentOn,
  THEME_BACKGROUNDS,
} from "@/lib/color/store-theme";

/**
 * JON-222 ordem visual 1 — identidade da loja num lugar só: tema pelo
 * modelo, loja resolvida obrigatória no shell, e contraste de 4,5:1 nos 5
 * modelos com a cor padrão, uma clara e uma escura. O caminho no navegador
 * (home → produto → carrinho → checkout → pedido sem perder o tema) está
 * em tests/e2e/storefront-identity.spec.ts.
 */
describe("tema pelo modelo", () => {
  it("claro para todos os modelos, menos fashion (escuro)", () => {
    expect(STOREFRONT_THEME_BY_TEMPLATE).toEqual({
      commerce: "light",
      editorial: "light",
      minimal: "light",
      premium: "light",
      fashion: "dark",
      mercado: "light",
      tecnologia: "light",
      beleza: "light",
    });
  });

  it("todo modelo existente tem tema (um modelo novo sem tema quebra este teste)", () => {
    for (const template of STOREFRONT_TEMPLATES) expect(["light", "dark"]).toContain(storefrontTheme(template));
    expect(Object.keys(STOREFRONT_THEME_BY_TEMPLATE).sort()).toEqual([...STOREFRONT_TEMPLATES].sort());
  });
});

describe("loja resolvida", () => {
  const tenant = {
    name: "Loja Teste",
    slug: "loja-teste",
    description: "Descrição",
    instagram_handle: "lojateste",
    whatsapp_phone: "11912345678",
    contact_email: "contato@example.test",
    logo_url: "tenant/logo.png",
    primary_color: "#FDE047",
    secondary_color: "#1E3A8A",
    storefront_template: "fashion" as const,
  };

  it("leva logo, cores, modelo, rodapé e se há categoria e promoção", () => {
    expect(storefrontStoreFromTenant(tenant, true, true)).toEqual({
      name: "Loja Teste",
      slug: "loja-teste",
      logoUrl: "tenant/logo.png",
      primaryColor: "#FDE047",
      secondaryColor: "#1E3A8A",
      template: "fashion",
      footer: { description: "Descrição", instagramHandle: "lojateste", whatsappPhone: "11912345678", contactEmail: "contato@example.test" },
      hasCategories: true,
      hasPromotions: true,
      myOrdersHref: null,
    });
    expect(storefrontStoreFromTenant(tenant, false, true).hasCategories).toBe(false);
    // "Meus pedidos" só quando a página da loja informa que o envio de e-mail está configurado.
    expect(storefrontStoreFromTenant(tenant, true, true, { myOrders: true }).myOrdersHref).toBe("/loja/loja-teste/meus-pedidos");
    expect(storefrontStoreFromTenant(tenant, true, false).hasPromotions).toBe(false);
  });

  it("loja em configuração: só nome e slug, modelo padrão (tema claro)", () => {
    const store = unconfiguredStorefrontStore("Nova", "nova");
    expect(store).toMatchObject({ name: "Nova", slug: "nova", logoUrl: null, primaryColor: null, template: "commerce", hasCategories: false, hasPromotions: false });
    expect(storefrontTheme(store.template)).toBe("light");
  });
});

describe("contraste de 4,5:1 nos 5 modelos", () => {
  const COLORS = { padrão: DEFAULT_STORE_PRIMARY_COLOR, clara: "#FDE047", escura: "#1E3A8A" } as const;

  for (const template of STOREFRONT_TEMPLATES) {
    for (const [kind, color] of Object.entries(COLORS)) {
      it(`${template} com cor ${kind} (${color})`, () => {
        const theme = storefrontTheme(template);
        const style = buildStoreThemeStyle(color, null, theme) as Record<string, string>;
        // Texto do botão sobre a cor exata da loja.
        expect(contrastRatio(style["--store-primary"]!, style["--store-on-primary"]!)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        // Cor da loja como texto (preço, link, ícone) sobre todos os fundos do tema.
        for (const bg of THEME_BACKGROUNDS[theme]) {
          expect(contrastRatio(style["--store-primary-text"]!, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
        }
      });
    }
  }

  it("mantém a cor quando ela já passa; ajusta o mínimo quando não passa", () => {
    expect(readableAccentOn("#1E3A8A", THEME_BACKGROUNDS.light)).toBe("#1E3A8A");
    const yellow = readableAccentOn("#FDE047", THEME_BACKGROUNDS.light);
    expect(yellow).not.toBe("#FDE047");
    expect(contrastRatio(yellow, "#FFFFFF")).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    const navyOnDark = readableAccentOn("#1E3A8A", THEME_BACKGROUNDS.dark);
    expect(contrastRatio(navyOnDark, "#0A0A0A")).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });

  it("cor fora do formato cai na cor padrão", () => {
    expect(readableAccentOn("roxo", THEME_BACKGROUNDS.light)).toMatch(/^#[0-9A-F]{6}$/);
  });
});
