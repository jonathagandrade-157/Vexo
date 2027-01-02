import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { seedDesignStore } from "./design-seed";
import { login, query, settleColorTransitions } from "./local-commerce";

/**
 * JON-266 (fase 2) — acessibilidade (axe, WCAG 2 A e AA) das telas migradas depois da fase 1: estoque, canais,
 * financeiro, margem, PDV, clientes, compras, cupons, configurações, equipe, assinatura, fiscal, suporte, MASTER,
 * site público e telas de acesso. Tema claro e escuro, nos três perfis de tela. Loja nova com dados sintéticos em
 * Supabase local descartável.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

type Seed = Awaited<ReturnType<typeof seedDesignStore>>;
let seed: Seed;

test.beforeAll(async () => {
  seed = await seedDesignStore();
});

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function scan(page: Page, name: string, path: string, found: string[]) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await settleColorTransitions(page);
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  for (const v of results.violations) {
    found.push(`${name}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
  }
}

const PUBLIC_SCREENS: [string, string][] = [
  ["site público", "/"],
  ["login", "/login"],
  ["cadastro", "/cadastro"],
  ["recuperar senha", "/recuperar-senha"],
];

const PANEL_SCREENS = (s: Seed): [string, string][] => [
  ["estoque", "/painel/estoque"],
  ["canais", "/painel/canais"],
  ["pedidos de canais", "/painel/canais/pedidos"],
  ["financeiro", "/painel/financeiro"],
  ["margem", "/painel/financeiro/margem"],
  ["PDV", "/painel/pdv"],
  ["vendas do PDV", "/painel/pdv/vendas"],
  ["atendimento", "/painel/pdv/atendimento"],
  ["clientes", "/painel/clientes"],
  ["compras", "/painel/compras"],
  ["cupons", "/painel/cupons"],
  ["categorias", "/painel/categorias"],
  ["configurações", "/painel/configuracoes"],
  ["equipe", "/painel/equipe"],
  ["assinatura", "/painel/assinatura"],
  ["fiscal", "/painel/fiscal"],
  ["suporte", "/painel/suporte"],
  ["aparência", "/painel/aparencia"],
  ["pedido", `/painel/pedidos/${s.orderIds[0]}`],
];

for (const scheme of ["dark", "light"] as const) {
  test(`fase 2: telas públicas e de acesso sem violação (${scheme})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const found: string[] = [];
    for (const [name, path] of PUBLIC_SCREENS) await scan(page, name, path, found);
    expect(found, `telas públicas em ${scheme}`).toEqual([]);
  });

  test(`fase 2: telas do painel sem violação (${scheme})`, async ({ page }) => {
    test.setTimeout(420_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await login(page, seed.owner.email);
    const found: string[] = [];
    for (const [name, path] of PANEL_SCREENS(seed)) {
      await scan(page, name, path, found);
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
    }
    expect(found, `painel em ${scheme}`).toEqual([]);
  });

  test(`fase 2: MASTER sem violação (${scheme})`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await login(page, seed.owner.email);
    const ownerId = seed.owner.userId;
    await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [ownerId]);
    const found: string[] = [];
    try {
      for (const [name, path] of [
        ["master início", "/master"],
        ["master lojas", "/master/lojas"],
        ["master planos", "/master/planos"],
        ["master trials", "/master/trials"],
        ["master auditoria", "/master/auditoria"],
      ] as [string, string][]) {
        await scan(page, name, path, found);
      }
    } finally {
      await query("delete from public.platform_admins where user_id = $1", [ownerId]);
    }
    expect(found, `master em ${scheme}`).toEqual([]);
  });
}
