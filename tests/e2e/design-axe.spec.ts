import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { seedDesignStore } from "./design-seed";
import { login, openMoreDetails, settleColorTransitions } from "./local-commerce";

/**
 * JON-265 — acessibilidade (axe, WCAG 2 A e AA) das telas-modelo da direção visual: Início, Pedidos (lista e
 * detalhe) e Produtos, em tema claro e escuro, em cada perfil de tela (computador, celular e celular de 360 px).
 * Inclui a barra superior e o menu de baixo com vidro fosco: o contraste é medido sobre o fundo real.
 * Loja nova com dados sintéticos em Supabase local descartável.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

type Seed = Awaited<ReturnType<typeof seedDesignStore>>;
let seed: Seed;

test.beforeAll(async () => {
  seed = await seedDesignStore();
});

for (const scheme of ["dark", "light"] as const) {
  test(`telas-modelo sem violação de acessibilidade (${scheme})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await login(page, seed.owner.email);
    const screens: [string, string][] = [
      ["início", "/painel"],
      ["pedidos", "/painel/pedidos"],
      ["pedido", `/painel/pedidos/${seed.orderIds[0]}`],
      ["produtos", "/painel/produtos"],
    ];
    const found: string[] = [];
    for (const [name, path] of screens) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      await settleColorTransitions(page);
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const v of results.violations) found.push(`${name}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
    }
    // JON-272 — produto novo em uma tela: com "Mais detalhes" recolhido e aberto.
    await page.goto("/painel/produtos/novo");
    await page.waitForLoadState("networkidle");
    for (const open of [false, true]) {
      if (open) await openMoreDetails(page);
      await settleColorTransitions(page);
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const v of results.violations) found.push(`produto novo${open ? " (Mais detalhes aberto)" : ""}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
    }
    expect(found, `telas em ${scheme}`).toEqual([]);
  });
}
