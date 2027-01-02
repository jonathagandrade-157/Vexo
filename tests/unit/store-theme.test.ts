import { describe, expect, it } from "vitest";
import { buildStoreThemeStyle, DEFAULT_STORE_PRIMARY_COLOR, DEFAULT_STORE_SECONDARY_COLOR } from "@/lib/color/store-theme";

/**
 * Sprint 1 — Fase B2 §15.5/§15.6. `buildStoreThemeStyle` é a única função
 * que decide as cores da storefront — nunca uma classe Tailwind estática
 * (Tailwind compila em build time, não por tenant). Cobre exatamente os
 * dois casos de fallback exigidos: loja sem logo personalizado continua
 * funcionando (não é responsabilidade desta função — ver
 * `storefront-header.tsx`, que já trata `logoUrl` ausente renderizando o
 * nome da loja) e loja sem cores personalizadas usa os defaults do VEXO.
 */
describe("buildStoreThemeStyle", () => {
  it("usa as cores personalizadas do tenant quando presentes", () => {
    const style = buildStoreThemeStyle("#111111", "#222222");
    expect(style).toEqual({
      "--store-primary": "#111111",
      "--store-secondary": "#222222",
      "--store-secondary-accent": "#222222",
      "--store-on-primary": "#FFFFFF",
      "--store-primary-text": "#111111",
    });
  });

  it("usa os defaults do VEXO quando o tenant não personalizou nenhuma cor (fallback obrigatório)", () => {
    const style = buildStoreThemeStyle(null, null);
    expect(style).toEqual({
      "--store-primary": DEFAULT_STORE_PRIMARY_COLOR,
      "--store-secondary": DEFAULT_STORE_SECONDARY_COLOR,
      // Sem cor de apoio escolhida, a faixa decorativa fica transparente (JON-222 visual 4).
      "--store-secondary-accent": "transparent",
      "--store-on-primary": "#FFFFFF",
      "--store-primary-text": DEFAULT_STORE_PRIMARY_COLOR,
    });
  });

  it("aplica o default por cor individualmente (uma loja pode ter só uma das duas personalizada)", () => {
    const style = buildStoreThemeStyle("#111111", null);
    expect(style).toEqual({
      "--store-primary": "#111111",
      "--store-secondary": DEFAULT_STORE_SECONDARY_COLOR,
      "--store-secondary-accent": "transparent",
      "--store-on-primary": "#FFFFFF",
      "--store-primary-text": "#111111",
    });
  });

  // JON-222 etapa 9: a terceira é a cor do texto sobre a principal (branco ou quase preto, o que contrastar mais).
  // JON-222 ordem visual 1: a quarta é a cor da loja usada como texto, legível no fundo do tema.
  // JON-222 ordem visual 4: a quinta é a cor de apoio só quando a loja escolheu uma (senão, transparente).
  it("nunca produz nenhuma outra propriedade além das cinco custom properties escopadas à storefront", () => {
    const style = buildStoreThemeStyle("#111111", "#222222");
    expect(Object.keys(style).sort()).toEqual(["--store-on-primary", "--store-primary", "--store-primary-text", "--store-secondary", "--store-secondary-accent"]);
  });

  it("a cor da loja como texto muda com o tema só quando precisa; a cor da loja em si nunca muda", () => {
    const light = buildStoreThemeStyle("#111111", null, "light") as Record<string, string>;
    const dark = buildStoreThemeStyle("#111111", null, "dark") as Record<string, string>;
    expect(light["--store-primary-text"]).toBe("#111111");
    expect(dark["--store-primary-text"]).not.toBe("#111111");
    expect(dark["--store-primary"]).toBe("#111111");
  });
});
