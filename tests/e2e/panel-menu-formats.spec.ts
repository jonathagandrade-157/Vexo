import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hydrated, login, query, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-266 F2 — formatos B (trilho + submenu com contadores) e C (grupos na barra do topo, itens como abas) do
 * menu do painel, e o seletor em Configurações → Aparência do painel. A é o padrão e já tem a bateria completa em
 * `panel-menu.spec.ts`; aqui o enxuto: escolher aplica na hora e fica guardado, mesmos destinos e permissões,
 * teclado, axe AA claro/escuro e celular idêntico. Supabase local descartável, dados sintéticos, 3 perfis.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;
const roleEmail = (role: string) => (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>)[role]!;
const menu = (page: Page) => page.getByRole("navigation", { name: "Menu do painel" });
const mobileBar = (page: Page) => page.getByRole("navigation", { name: "Menu do celular" });
const shell = (page: Page) => page.locator("[data-panel]");

type Format = "a" | "b" | "c";

/** Escolhe o formato pelo seletor (o caminho que a pessoa usa) e espera o servidor redesenhar o painel. */
async function chooseFormat(page: Page, format: Format) {
  await page.goto("/painel/configuracoes/painel");
  const main = page.getByRole("main");
  await hydrated(main.getByTestId(`menu-format-${format}`).locator("input"));
  await main.getByTestId(`menu-format-${format}`).click();
  await expect(shell(page)).toHaveAttribute("data-menu-format", format);
}

test.describe("seletor: Configurações → Aparência do painel", () => {
  test("A vem marcado como padrão, as três miniaturas aparecem, escolher aplica na hora e fica guardado; apagar o cookie repõe pela cópia local", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto("/painel/configuracoes/painel");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Aparência do painel" })).toBeVisible();
    await expect(shell(page)).toHaveAttribute("data-menu-format", "a");
    await expect(main.getByTestId("menu-format-a")).toContainText("Padrão");
    await expect(main.getByTestId("menu-format-b")).not.toContainText("Padrão");
    for (const f of ["a", "b", "c"]) await expect(main.getByTestId(`preview-${f}`)).toBeVisible();
    await expect(main.getByRole("radio", { name: /^A ·/ })).toBeChecked();

    await chooseFormat(page, "b");
    if (!isMobile(page)) await expect(page.locator('[data-testid="panel-menu-b"]')).toBeVisible();
    await expect(page.locator('[data-testid="panel-sidebar"]')).toHaveCount(0);
    await page.reload();
    await expect(shell(page)).toHaveAttribute("data-menu-format", "b");
    await expect(page.getByRole("main").getByRole("radio", { name: /^B ·/ })).toBeChecked();

    // "Limpar cookies" só do menu: a cópia no localStorage repõe a escolha sem a pessoa fazer nada.
    await page.context().clearCookies({ name: /^os_menu_/ });
    await page.reload();
    await expect(shell(page)).toHaveAttribute("data-menu-format", "b", { timeout: 15_000 });

    await chooseFormat(page, "c");
    await page.reload();
    await expect(shell(page)).toHaveAttribute("data-menu-format", "c");
    await chooseFormat(page, "a");
    await expect(page.locator('[data-testid="panel-menu-b"], [data-testid="panel-menu-c"]')).toHaveCount(0);
    if (!isMobile(page)) await expect(page.locator('[data-testid="panel-sidebar"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a escolha é de cada pessoa: outro usuário no mesmo navegador continua no padrão", async ({ page }) => {
    await login(page);
    await chooseFormat(page, "c");
    // Troca de usuário: sai e entra como operador (mesmo navegador, mesmo localStorage).
    await page.context().clearCookies();
    await login(page, roleEmail("OPERATOR"));
    await expect(shell(page)).toHaveAttribute("data-menu-format", "a");
  });
});

test.describe("formato B: trilho + submenu com contadores", () => {
  test.skip(({ page }) => isMobile(page), "O formato B é do computador; no celular vale a barra de baixo (teste abaixo).");

  test("trilho com Início e os grupos, submenu do grupo atual, contador de produto sem estoque e navegação em um toque", async ({ page }) => {
    const errors = watchErrors(page);
    const tid = await tenantId();
    await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, 50, 'active')", [tid, `Sem estoque ${unique()}`, `s-${unique()}`]);
    await login(page);
    await chooseFormat(page, "b");
    await page.goto("/painel");
    const nav = menu(page);
    await expect(nav.getByTestId("rail-home")).toHaveAttribute("aria-current", "page");
    for (const g of ["vendas", "catalogo", "canais", "operacao", "financeiro", "configuracoes"]) await expect(nav.getByTestId(`rail-${g}`)).toBeVisible();
    // No Início o submenu lista todos os grupos.
    await expect(nav.getByRole("heading", { name: "Início" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Pedidos" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Margem e rentabilidade" })).toBeVisible();

    // Um toque no ícone leva ao grupo e o submenu passa a mostrar só ele, com o item atual marcado.
    await nav.getByTestId("rail-catalogo").click();
    await expect(page).toHaveURL(/\/painel\/produtos/);
    await expect(nav.getByTestId("rail-catalogo")).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("heading", { name: "Catálogo" })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Produtos" })).toHaveAttribute("aria-current", "page");
    await expect(nav.getByRole("link", { name: "Pedidos" })).toHaveCount(0);
    // Contador: o produto ativo sem estoque aparece como pendência em Produtos (mesma conta do "Precisa de você").
    await expect(nav.getByRole("link", { name: /^Produtos/ }).getByTestId("menu-counter")).toBeVisible();

    // O conteúdo não fica por baixo do menu (84 + 224 px).
    const box = await page.getByRole("main").boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(308);
    await nav.getByRole("link", { name: "Estoque" }).click();
    await expect(page).toHaveURL(/\/painel\/estoque/);
    expect(errors).toEqual([]);
  });

  test("teclado: Tab percorre o trilho e o submenu na ordem, Enter abre, e a busca abre com Ctrl+K", async ({ page }) => {
    await login(page);
    await chooseFormat(page, "b");
    await page.goto("/painel/pedidos");
    const nav = menu(page);
    await hydrated(nav.getByTestId("rail-vendas"));
    await nav.getByTestId("rail-home").focus();
    await page.keyboard.press("Tab");
    await expect(nav.getByTestId("rail-vendas")).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(nav.getByTestId("rail-canais")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/painel\/(aparencia|configuracoes\/dominio|canais)/);
    await hydrated(page.locator('dialog[data-testid="panel-search"]'));
    await page.keyboard.press("Control+K");
    await expect(page.getByRole("dialog", { name: "Buscar tudo" })).toBeVisible();
    await page.keyboard.press("Escape");
  });
});

test.describe("formato C: grupos no topo, itens como abas", () => {
  test.skip(({ page }) => isMobile(page), "O formato C é do computador; no celular vale a barra de baixo (teste abaixo).");

  test("grupos na barra, abas do grupo atual, sem 'Mais' em 1280 px e com 'Mais' (Esc devolve o foco) em 1100 px", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await chooseFormat(page, "c");
    await page.goto("/painel");
    const bar = menu(page);
    await expect(bar.getByTestId("top-home")).toHaveAttribute("aria-current", "page");
    for (const g of ["vendas", "catalogo", "canais", "operacao", "financeiro", "configuracoes"]) await expect(bar.getByTestId(`top-${g}`)).toBeVisible();
    await expect(page.locator('[data-testid="top-more"]')).toHaveCount(0);
    // Em 1280 px cabem todos os grupos inteiros, sem encostar na busca.
    const lastGroup = await bar.getByTestId("top-configuracoes").boundingBox();
    const search = await page.locator('[data-testid="panel-menu-c"] [data-testid="panel-search-trigger"]').boundingBox();
    expect(lastGroup!.x + lastGroup!.width).toBeLessThanOrEqual(search!.x);

    await bar.getByTestId("top-vendas").click();
    await expect(page).toHaveURL(/\/painel\/pedidos/);
    const tabs = page.getByRole("navigation", { name: "Itens de Vendas" });
    await expect(tabs.getByRole("link", { name: "Pedidos" })).toHaveAttribute("aria-current", "page");
    await expect(tabs.getByRole("link", { name: "Clientes" })).toBeVisible();
    // O conteúdo começa abaixo das duas linhas da barra.
    const header = await page.locator('[data-testid="panel-menu-c"]').boundingBox();
    const title = await page.getByRole("main").getByRole("heading", { level: 1 }).first().boundingBox();
    expect(title!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
    await tabs.getByRole("link", { name: "Clientes" }).click();
    await expect(page).toHaveURL(/\/painel\/clientes/);

    // Mais estreito que 1280 px: os grupos que não cabem vão para "Mais ▾"; o grupo atual fica na barra.
    await page.setViewportSize({ width: 1100, height: 800 });
    const more = page.locator('[data-testid="top-more"]');
    await expect(more).toBeVisible();
    await expect(bar.getByTestId("top-vendas")).toHaveAttribute("aria-current", "page");
    await expect(bar.getByTestId("top-configuracoes")).toHaveCount(0);
    await more.click();
    const list = page.locator('[data-testid="top-more-list"]');
    await expect(list.getByRole("link", { name: "Configurações" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(more).toBeFocused();
    await more.click();
    await list.getByRole("link", { name: "Configurações" }).click();
    await expect(page).toHaveURL(/\/painel\/configuracoes$/);
    await expect(bar.getByTestId("top-configuracoes")).toHaveAttribute("aria-current", "page");
    expect(errors).toEqual([]);
  });

  test("teclado: Tab percorre os grupos e as abas, Enter abre", async ({ page }) => {
    await login(page);
    await chooseFormat(page, "c");
    await page.goto("/painel/pedidos");
    const bar = menu(page);
    await hydrated(bar.getByTestId("top-vendas"));
    await bar.getByTestId("top-home").focus();
    await page.keyboard.press("Tab");
    await expect(bar.getByTestId("top-vendas")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(bar.getByTestId("top-catalogo")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/painel\/produtos/);
    await expect(page.getByRole("navigation", { name: "Itens de Catálogo" }).getByRole("link", { name: "Produtos" })).toHaveAttribute("aria-current", "page");
  });
});

test.describe("peso: cada formato só baixa o próprio código", () => {
  test.skip(({ page }) => isMobile(page), "O código dos menus B e C é do computador; no celular não há diferença de formato.");

  /** Abre a tela e devolve quais marcadores de componente aparecem nos scripts que o navegador realmente baixou. */
  async function loadedMarkers(page: Page, path: string): Promise<string[]> {
    const bodies: Promise<string>[] = [];
    const onResponse = (response: import("@playwright/test").Response) => {
      if (/\/_next\/static\/chunks\/.*\.js/.test(response.url())) bodies.push(response.text().catch(() => ""));
    };
    page.on("response", onResponse);
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    page.off("response", onResponse);
    const text = (await Promise.all(bodies)).join("\n");
    return ["panel-menu-b", "panel-menu-c"].filter((marker) => text.includes(marker));
  }

  test("A não baixa o código de B nem de C; B não baixa o de C; C não baixa o de B (o A é o padrão e fica no pacote comum)", async ({ page }) => {
    await login(page);
    await chooseFormat(page, "a");
    expect(await loadedMarkers(page, "/painel/pedidos")).toEqual([]);
    await chooseFormat(page, "b");
    expect(await loadedMarkers(page, "/painel/pedidos")).toEqual(["panel-menu-b"]);
    await chooseFormat(page, "c");
    expect(await loadedMarkers(page, "/painel/pedidos")).toEqual(["panel-menu-c"]);
  });
});

test.describe("mesmas permissões nos três formatos", () => {
  for (const format of ["b", "c"] as const) {
    test(`formato ${format.toUpperCase()}: quem não tem finance.view nem sales_channels.view não vê Financeiro nem Marketplaces; o dono vê`, async ({ page }) => {
      test.skip(isMobile(page), "No celular o menu é a barra de baixo, coberta em panel-menu.spec.ts.");
      await login(page, roleEmail("OPERATOR"));
      await chooseFormat(page, format);
      await page.goto("/painel/pedidos");
      // No C, as abas ficam na própria barra (segunda linha); no B, no submenu.
      const nav = format === "c" ? page.locator('[data-testid="panel-menu-c"]') : menu(page);
      await expect(nav.getByRole("link", { name: "Pedidos" }).first()).toBeVisible();
      await expect(nav.locator('a[href^="/painel/financeiro"]')).toHaveCount(0);
      await expect(nav.locator('a[href="/painel/canais"]')).toHaveCount(0);
      await expect(nav.locator('a[href="/painel/canais/anuncios"]')).toHaveCount(0);
      // Nem no "Mais ▾" (C estreito) nem no submenu do Início (B).
      if (format === "c") {
        await page.setViewportSize({ width: 1100, height: 800 });
        const more = page.locator('[data-testid="top-more"]');
        if (await more.count()) {
          await more.click();
          await expect(page.locator('[data-testid="top-more-list"]').getByRole("link", { name: "Financeiro" })).toHaveCount(0);
        }
      } else {
        await page.goto("/painel");
        await expect(menu(page).getByRole("link", { name: "Margem e rentabilidade" })).toHaveCount(0);
      }
      await expect(page.getByRole("main")).not.toContainText("Sobrou");

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.context().clearCookies();
      await login(page);
      await chooseFormat(page, format);
      await page.goto("/painel");
      await expect(nav.locator('a[href^="/painel/financeiro"]').first()).toBeVisible();
    });
  }
});

test.describe("celular: igual em qualquer formato", () => {
  test("com B ou C escolhido, o celular segue com a barra de baixo e sem menu lateral nem barra do topo", async ({ page }) => {
    test.skip(!isMobile(page), "Só no celular.");
    await login(page);
    for (const format of ["b", "c"] as const) {
      await chooseFormat(page, format);
      await page.goto("/painel/pedidos");
      const bar = mobileBar(page);
      await expect(bar).toBeVisible();
      for (const name of ["Início", "Vendas", "Catálogo", "PDV", "Mais"]) await expect(bar.getByRole("link", { name }).or(bar.getByRole("button", { name }))).toBeVisible();
      await expect(page.locator('[data-testid="panel-menu-b"]')).toBeHidden();
      await expect(page.locator('[data-testid="panel-menu-c"]')).toBeHidden();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});

for (const scheme of ["light", "dark"] as const) {
  test(`axe AA: seletor e menus B e C (${scheme})`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await login(page);
    const found: string[] = [];
    const scan = async (label: string) => {
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const v of results.violations) found.push(`${label}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
    };
    await page.goto("/painel/configuracoes/painel");
    await page.waitForLoadState("networkidle");
    await scan("seletor");
    for (const format of ["b", "c"] as const) {
      await chooseFormat(page, format);
      for (const path of ["/painel", "/painel/pedidos", "/painel/estoque"]) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        await scan(`${format.toUpperCase()} ${path}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${format} ${path} sem rolagem lateral`).toBeLessThanOrEqual(0);
      }
      if (format === "c" && !isMobile(page)) {
        await page.setViewportSize({ width: 1100, height: 800 });
        await page.locator('[data-testid="top-more"]').click();
        await scan("C com Mais aberto");
        await page.setViewportSize({ width: 1280, height: 720 });
      }
    }
    expect(found, `telas em ${scheme}`).toEqual([]);
  });
}
