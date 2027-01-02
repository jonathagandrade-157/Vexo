import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * JON-265 — trava da direção visual do Only Seller (docs/design/only-seller-design.md).
 *
 * Duas regras:
 *  1. Catraca: em `app/` e `components/`, o que a direção visual aposentou só pode DESCER.
 *     Os tetos abaixo são o que ainda existe (telas da fase 2: site público, login, vitrine, demais
 *     telas do painel). Quando uma migração baixar o número, baixe o teto junto; subir nunca passa.
 *  2. Zero: a casca do painel, os componentes base e as telas-modelo (Início, Pedidos, Produtos)
 *     não podem ter nenhum ornamento aposentado.
 */

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) walk(rel, out);
    else if (/\.(tsx?|css)$/.test(name)) out.push(rel);
  }
  return out;
}

const ALL = [...walk("app"), ...walk("components")].filter((f) => !f.startsWith("components/brand/logo-geometry"));
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
const count = (files: string[], re: RegExp) => files.reduce((sum, f) => sum + (read(f).match(re)?.length ?? 0), 0);

const RETIRED = {
  "roxo fixo #7c3aed": /#7c3aed/gi,
  "paleta violet-*": /(?<![\w-])violet-\d/g,
  "paleta purple/indigo/fuchsia-*": /(?<![\w-])(?:purple|indigo|fuchsia)-\d/g,
  "blur-3xl (halo)": /blur-3xl/g,
  "bg-gradient": /bg-gradient/g,
  "gradiente em CSS": /(?:linear|radial|conic)-gradient/g,
  "paleta emerald/amber (use success/warning)": /(?:emerald|amber)-\d/g,
  "brilho (glow)": /glow/gi,
  "Material Symbols": /material-symbols/g,
} as const;

/** Teto de cada padrão aposentado em todo `app/` e `components/`. Só desce. */
const CEILING: Record<keyof typeof RETIRED, number> = {
  "roxo fixo #7c3aed": 0,
  "paleta violet-*": 0,
  "paleta purple/indigo/fuchsia-*": 0,
  "blur-3xl (halo)": 0, // zerado na JON-266
  "bg-gradient": 0, // zerado na JON-266 (A2): véus chapados na vitrine, sem linha de degradê nas telas de acesso
  "gradiente em CSS": 0,
  "paleta emerald/amber (use success/warning)": 0,
  "brilho (glow)": 0,
  "Material Symbols": 0, // zerado na JON-266 (A1); a fonte e o pacote saíram do projeto
};

describe("catraca: o que a direção visual aposentou só desce", () => {
  for (const [name, re] of Object.entries(RETIRED) as [keyof typeof RETIRED, RegExp][]) {
    it(`${name} não passa de ${CEILING[name]}`, () => {
      expect(count(ALL, re)).toBeLessThanOrEqual(CEILING[name]);
    });
  }
});

/** Casca do painel, componentes base e telas-modelo: zero ornamento aposentado. */
const ZERO_ZONE = [
  "app/painel/page.tsx",
  "app/painel/pedidos/page.tsx",
  "app/painel/pedidos/error.tsx",
  "app/painel/pedidos/loading.tsx",
  "app/painel/pedidos/[id]/page.tsx",
  "app/painel/produtos/page.tsx",
  "components/painel/sidebar.tsx",
  "components/painel/header.tsx",
  "components/painel/mobile-bottom-nav.tsx",
  "components/painel/logout-button.tsx",
  "components/painel/notification-bell.tsx",
  "components/painel/panel-empty-state.tsx",
  "components/painel/confirm-dialog.tsx",
  "components/painel/catalog-tabs.tsx",
  "components/painel/live-refresh.tsx",
  "components/painel/home-now.tsx",
  "components/painel/first-steps.tsx",
  "components/painel/sales-summary-card.tsx",
  "components/painel/store-setup-checklist.tsx",
  "components/painel/panel-tasks.tsx",
  "components/painel/paid-after-cancel.tsx",
  "components/painel/home-stock-queue.tsx",
  "app/(marketing)/page.tsx",
  "components/marketing/function-group-section.tsx",
  "components/marketing/function-icons.tsx",
  "components/marketing/marketing-header.tsx",
  "components/marketing/pricing-section.tsx",
  "components/marketing/product-preview.tsx",
  "components/painel/product-actions.tsx",
  "components/painel/products/catalog-grid.tsx",
  "components/painel/order-status-form.tsx",
  "components/painel/order-status-badge.tsx",
  "components/painel/payment-status-badge.tsx",
  "components/painel/order-origin-badge.tsx",
  "components/painel/billing-grace-banner.tsx",
  "components/painel/plan-limit-indicator.tsx",
  "components/painel/sale-profit.tsx",
  "components/ui/button.tsx",
  "components/ui/icon.tsx",
  "components/ui/status-badge.tsx",
  "components/ui/text-field.tsx",
  "components/ui/select-field.tsx",
  "components/ui/textarea-field.tsx",
  "components/ui/theme-switcher.tsx",
];

const ZERO_PATTERNS: Record<string, RegExp> = {
  "Material Symbols": /material-symbols/,
  "roxo/violeta/índigo": /#7c3aed|(?<![\w-])(?:violet|purple|indigo|fuchsia)-\d/i,
  "verde solto (emerald/green)": /(?<![\w-])(?:emerald|green)-\d|#10B981/i,
  "âmbar solto": /(?<![\w-])(?:amber|yellow|orange)-\d/,
  "gradiente": /bg-gradient|linear-gradient|radial-gradient|from-\[|via-\[|to-\[/,
  "halo/brilho (blur, shadow colorida, glow)": /blur-(?:2xl|3xl|\[)|shadow-\[|ai-glow|field-focus\b(?!.*focus-visible)|drop-shadow/,
  "rótulo em caixa alta ou espaçado": /\buppercase\b|tracking-(?:wide|wider|widest)\b/,
  "canto decorativo grande": /rounded-(?:2xl|3xl)\b/,
  "cor fixa em hexadecimal": /#[0-9a-fA-F]{6}\b/,
  "nome de cor antigo do roxo (primary-container)": /primary-container/,
};

describe("zero: casca, base e telas-modelo", () => {
  it("a lista existe", () => {
    for (const f of ZERO_ZONE) expect(() => read(f), f).not.toThrow();
  });

  for (const [name, re] of Object.entries(ZERO_PATTERNS)) {
    // `field-focus` hoje é só contorno sólido (ver globals.css); o nome fica nos campos base.
    if (name.startsWith("halo")) continue;
    it(`sem ${name}`, () => {
      const offenders = ZERO_ZONE.filter((f) => re.test(read(f)));
      expect(offenders).toEqual([]);
    });
  }

  it("sem halo, blur de enfeite ou sombra colorida", () => {
    const re = /blur-(?:2xl|3xl|\[)|shadow-\[|ai-glow|drop-shadow/;
    expect(ZERO_ZONE.filter((f) => re.test(read(f)))).toEqual([]);
  });

  it("o foco dos campos é contorno sólido, sem brilho", () => {
    const css = read("app/globals.css");
    const rule = css.match(/\.field-focus:focus \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("outline: 2px solid var(--focus)");
    expect(rule).not.toMatch(/box-shadow|rgba\(/);
    expect(css.match(/\.ai-glow \{([^}]*)\}/)?.[1] ?? "").not.toMatch(/box-shadow/);
  });
});

describe("tokens", () => {
  const css = read("app/globals.css");

  it("não existe mais o roxo do Stitch nos tokens", () => {
    expect(css).not.toMatch(/#7c3aed|124,\s*58,\s*237|210 187 255|109 59 232/i);
  });

  it("a cor padrão da marca é o vermelho decidido pelo dono (as outras paletas são escolha de cada pessoa, J-1)", () => {
    expect(css).toMatch(/--color-accent:\s*223 46 34;/);
    expect(css).toMatch(/--color-accent-hover:\s*194 42 29;/);
    expect(css).toMatch(/--color-on-accent:\s*255 255 255;/);
    expect(css).toMatch(/--color-focus:\s*255 151 153;/);
    // Os semânticos em hexadecimal leem as trincas: trocar a paleta troca os dois formatos juntos.
    expect(css).toMatch(/--accent:\s*rgb\(var\(--color-accent\)\);/);
    expect(css).toMatch(/--focus:\s*rgb\(var\(--color-focus\)\);/);
  });

  it("vidro fosco parte de fundo sólido e respeita prefers-reduced-transparency", () => {
    expect(css).toMatch(/\.surface-glass \{\s*background-color: rgb\(var\(--color-app\)\);/);
    expect(css).toMatch(/prefers-reduced-transparency: no-preference[\s\S]*?blur\(14px\)/);
  });

  it("escala de texto do painel: título 29/730, módulo 18/730, texto 14, rótulo 12/600", () => {
    expect(css).toMatch(/:root:has\(\[data-panel\]\) \.text-headline-md \{\s*font-size: 29px;[^}]*letter-spacing: -0\.045em;\s*font-weight: 730;/);
    expect(css).toMatch(/:root:has\(\[data-panel\]\) \.text-headline-sm \{\s*font-size: 18px;[^}]*font-weight: 730;/);
    expect(css).toMatch(/:root:has\(\[data-panel\]\) \.text-body-md \{\s*font-size: 14px;/);
    expect(css).toMatch(/\.text-label-sm \{\s*font-size: 12px;[^}]*font-weight: 600;/);
  });

  it("uma fonte só: Geist (e Geist Mono para código)", () => {
    const layout = read("app/layout.tsx");
    expect(layout).toContain("geist/font/sans");
    expect(layout).toContain("geist/font/mono");
    expect(layout).not.toMatch(/next\/font\/google/);
    const tw = read("tailwind.config.ts");
    expect(tw).not.toMatch(/hanken|inter|jetbrains/i);
  });
});
