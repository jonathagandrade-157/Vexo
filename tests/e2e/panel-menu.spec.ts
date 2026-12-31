import { randomUUID } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { ALL_NAV_ITEMS } from "../../components/painel/nav-items";
import { hydrated, login, otherSlug, query, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-266 F — menu do painel em grupos (formato A), pedidos de todos os canais numa lista só, busca Ctrl+K e
 * barra do celular. Supabase local descartável, dados sintéticos, nos 3 perfis (computador, celular, celular de 360 px).
 *
 * - Menu: o grupo da página atual abre sozinho, o que a pessoa abre fica guardado, o item atual aparece marcado.
 * - Pedidos: abas por canal com contagem, filtro por canal e o link antigo dos marketplaces que redireciona.
 * - Permissões: quem não tem `finance.view` não vê Financeiro (nem no menu, nem na gaveta do celular, nem a coluna Sobrou).
 * - Busca: telas + produto da própria loja; o produto de outra loja não aparece.
 * - Todas as telas do menu abrem (nenhum link antigo dá 404), axe AA e teclado.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;
const roleEmail = (role: string) => (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>)[role]!;
const sidebar = (page: Page) => page.getByRole("navigation", { name: "Menu do painel" });
const mobileBar = (page: Page) => page.getByRole("navigation", { name: "Menu do celular" });

async function seedSiteOrder(tag: string) {
  const tid = await tenantId();
  const address = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
  await query(
    `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total, order_source)
     values ($1, $2, $3, $4, '11912345678', $5, 120, 120, 'vexo_checkout')`,
    [tid, `PED-${tag}`, `Cliente sintético ${tag}`, `${tag.toLowerCase()}@example.test`, address],
  );
}

async function seedProduct(tenant: string, name: string) {
  return (await query("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, 50, 'active') returning id", [tenant, name, `p-${unique()}`])).rows[0].id as string;
}

async function openSearch(page: Page) {
  // Antes de o React assumir a página, o atalho Ctrl+K e o botão ainda não têm ouvinte.
  await hydrated(page.locator('dialog[data-testid="panel-search"]'));
  if (isMobile(page)) await page.getByRole("banner").getByRole("button", { name: "Buscar tudo" }).click();
  else await page.keyboard.press("Control+K");
  const dialog = page.getByRole("dialog", { name: "Buscar tudo" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("menu do painel (formato A)", () => {
  test("grupo da página atual abre sozinho, o que a pessoa abre fica guardado e o item atual aparece marcado", async ({ page }) => {
    test.skip(isMobile(page), "O menu lateral é do computador; o celular tem a barra de baixo (teste abaixo).");
    const errors = watchErrors(page);
    await page.emulateMedia({ colorScheme: "light" });
    await login(page);
    // Primeira visita: Vendas e Catálogo (dia a dia) abertos; os outros recolhidos.
    await page.goto("/painel");
    for (const [name, open] of [["Vendas", "true"], ["Catálogo", "true"], ["Canais", "false"], ["Operação", "false"], ["Financeiro", "false"], ["Configurações", "false"]] as const) {
      await expect(sidebar(page).getByRole("button", { name: new RegExp(name) })).toHaveAttribute("aria-expanded", open);
    }
    await page.goto("/painel/estoque");
    const nav = sidebar(page);
    await expect(nav.getByRole("button", { name: /Catálogo/ })).toHaveAttribute("aria-expanded", "true");
    const current = nav.getByRole("link", { name: "Estoque" });
    await expect(current).toHaveAttribute("aria-current", "page");
    // Marcação do item atual: fundo #FDECEA, texto #B42318, peso 600 (decisão do dono).
    await expect(current).toHaveCSS("background-color", "rgb(253, 236, 234)");
    await expect(current).toHaveCSS("color", "rgb(180, 35, 24)");
    await expect(current).toHaveCSS("font-weight", "600");

    const operation = nav.getByRole("button", { name: /Operação/ });
    await expect(operation).toHaveAttribute("aria-expanded", "false");
    await operation.click();
    await expect(operation).toHaveAttribute("aria-expanded", "true");
    await page.reload();
    await expect(sidebar(page).getByRole("button", { name: /Operação/ })).toHaveAttribute("aria-expanded", "true");
    await sidebar(page).getByRole("button", { name: /Operação/ }).click();
    await expect(sidebar(page).getByRole("button", { name: /Operação/ })).toHaveAttribute("aria-expanded", "false");
    expect(errors).toEqual([]);
  });

  test("teclado: busca abre com Enter, Esc fecha e devolve o foco; grupo abre com Espaço", async ({ page }) => {
    test.skip(isMobile(page), "Teclado do menu lateral: computador.");
    await login(page);
    await page.goto("/painel");
    const trigger = sidebar(page).getByRole("button", { name: /Buscar tudo/ });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Buscar tudo" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();

    const finance = sidebar(page).getByRole("button", { name: /Financeiro/ });
    const before = await finance.getAttribute("aria-expanded");
    await finance.focus();
    await page.keyboard.press("Space");
    await expect(finance).toHaveAttribute("aria-expanded", before === "true" ? "false" : "true");
  });

  test("barra do celular: Início, Vendas, Catálogo, PDV em destaque e Mais com todos os módulos", async ({ page }) => {
    test.skip(!isMobile(page), "Barra de baixo: celular.");
    await login(page);
    await page.goto("/painel");
    const bar = mobileBar(page);
    for (const name of ["Início", "Vendas", "Catálogo", "PDV"]) await expect(bar.getByRole("link", { name })).toBeVisible();
    await expect(bar.getByRole("button", { name: "Mais" })).toBeVisible();
    await bar.getByRole("link", { name: "Vendas" }).click();
    await expect(page).toHaveURL(/\/painel\/pedidos/);
    await bar.getByRole("button", { name: "Mais" }).click();
    const drawer = page.getByRole("dialog", { name: "Menu" });
    await expect(drawer).toBeVisible();
    await drawer.getByRole("link", { name: "Estoque" }).click();
    await expect(page).toHaveURL(/\/painel\/estoque$/);
  });
});

test.describe("pedidos de todos os canais", () => {
  test("abas por canal com contagem, filtro por canal e o link antigo dos marketplaces redireciona", async ({ page }) => {
    const errors = watchErrors(page);
    const tag = ("M" + unique()).toUpperCase();
    await seedSiteOrder(tag);
    await login(page);

    await page.goto(`/painel/pedidos?q=${tag}`);
    const main = page.getByRole("main");
    const tabs = main.getByTestId("module-tabs");
    for (const name of ["Todos", "Site", "Balcão", "Marketplaces"]) await expect(tabs.getByRole("link", { name: new RegExp(name) })).toBeVisible();
    await expect(tabs.getByRole("link", { name: /^Todos/ })).toHaveAttribute("aria-current", "page");
    await expect(main.getByTestId("order-row")).toHaveCount(1);

    await tabs.getByRole("link", { name: /^Marketplaces/ }).click();
    await expect(page).toHaveURL(/canal=marketplaces/);
    await expect(tabs.getByRole("link", { name: /^Marketplaces/ })).toHaveAttribute("aria-current", "page");
    await expect(main.getByTestId("order-row")).toHaveCount(0);

    await page.goto(`/painel/pedidos?canal=site&q=${tag}`);
    await expect(main.getByText(`PED-${tag}`).locator("visible=true")).toBeVisible();

    // O link antigo da lista de marketplaces leva para a lista única, mantendo os filtros.
    await page.goto("/painel/canais/pedidos?channel=shopee&status=PAID");
    await expect(page).toHaveURL(/\/painel\/pedidos\?/);
    const url = new URL(page.url());
    expect(url.searchParams.get("canal")).toBe("marketplaces");
    expect(url.searchParams.get("channel")).toBe("shopee");
    expect(url.searchParams.get("status")).toBe("PAID");
    expect(errors).toEqual([]);
  });
});

test.describe("permissões do menu", () => {
  test("quem não tem finance.view nem sales_channels.view não vê Financeiro, Marketplaces nem a coluna Sobrou", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page, roleEmail("OPERATOR"));
    await page.goto("/painel/pedidos");
    const main = page.getByRole("main");

    if (isMobile(page)) {
      await mobileBar(page).getByRole("button", { name: "Mais" }).click();
      const drawer = page.getByRole("dialog", { name: "Menu" });
      await expect(drawer.getByRole("link", { name: "Pedidos" })).toBeVisible();
      await expect(drawer.getByRole("heading", { name: "Financeiro" })).toHaveCount(0);
      await expect(drawer.locator('a[href^="/painel/financeiro"]')).toHaveCount(0);
      await expect(drawer.locator('a[href="/painel/canais"]')).toHaveCount(0);
      await page.keyboard.press("Escape");
    } else {
      const nav = sidebar(page);
      await expect(nav.getByRole("link", { name: "Pedidos" })).toBeVisible();
      await expect(nav.getByRole("button", { name: /Financeiro/ })).toHaveCount(0);
      await expect(nav.locator('a[href^="/painel/financeiro"]')).toHaveCount(0);
      await expect(nav.locator('a[href="/painel/canais"]')).toHaveCount(0);
      await expect(nav.locator('a[href="/painel/canais/anuncios"]')).toHaveCount(0);
    }
    await expect(main.getByTestId("module-tabs").getByRole("link", { name: /^Marketplaces/ })).toHaveCount(0);
    await expect(main).not.toContainText("Sobrou");

    // Quem pode vê tudo isso (contraprova).
    await page.context().clearCookies();
    await login(page);
    await page.goto("/painel/pedidos");
    await expect(page.getByRole("main").getByTestId("module-tabs").getByRole("link", { name: /^Marketplaces/ })).toBeVisible();
    if (!isMobile(page)) await expect(sidebar(page).getByRole("button", { name: /Financeiro/ })).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test.describe("busca Ctrl+K", () => {
  test("telas e produto da própria loja; produto de outra loja não aparece; Esc fecha", async ({ page }) => {
    const errors = watchErrors(page);
    const tag = ("B" + unique()).toUpperCase();
    const other = (await query("select id from public.tenants where slug = $1", [otherSlug])).rows[0].id as string;
    const mine = await tenantId();
    const ownProduct = await seedProduct(mine, `Camisa ${tag}`);
    await seedProduct(other, `Calça ${tag}`);

    await login(page);
    await page.goto("/painel");

    let dialog = await openSearch(page);
    await dialog.getByRole("combobox").fill("estoque");
    await expect(dialog.getByRole("option", { name: /Estoque/ }).first()).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/painel\/estoque$/);

    dialog = await openSearch(page);
    await dialog.getByRole("combobox").fill(tag);
    await expect(dialog.getByRole("option", { name: new RegExp(`Camisa ${tag}`) })).toBeVisible();
    await expect(dialog.getByRole("option", { name: new RegExp(`Calça ${tag}`) })).toHaveCount(0);
    await dialog.getByRole("option", { name: new RegExp(`Camisa ${tag}`) }).click();
    await expect(page).toHaveURL(new RegExp(`/painel/produtos/${ownProduct}/editar`));

    dialog = await openSearch(page);
    await dialog.getByRole("combobox").fill(`Calça ${tag}`);
    await expect(dialog.getByRole("status")).toHaveText("Nada encontrado.");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(errors).toEqual([]);
  });

  test("operador não acha Financeiro na busca de telas, mas acha as telas que pode abrir", async ({ page }) => {
    await login(page, roleEmail("OPERATOR"));
    await page.goto("/painel");
    const dialog = await openSearch(page);
    await dialog.getByRole("combobox").fill("financeiro");
    await expect(dialog.getByRole("status")).toHaveText("Nada encontrado.");
    await dialog.getByRole("combobox").fill("pedidos");
    await expect(dialog.getByRole("option", { name: /Pedidos/ }).first()).toBeVisible();
  });
});

test.describe("nenhuma tela do menu dá 404 e o produto aponta para as outras telas", () => {
  test("todas as telas do menu abrem para quem tem todas as permissões; produto mostra 'em outros lugares'", async ({ page }) => {
    test.setTimeout(180_000);
    test.skip(isMobile(page), "As rotas são as mesmas nos 3 perfis; percorre uma vez, no computador.");
    const errors = watchErrors(page);
    await login(page);
    const failed: string[] = [];
    for (const item of ALL_NAV_ITEMS) {
      const response = await page.goto(item.href);
      if (!response || response.status() >= 400) failed.push(`${item.href} → ${response?.status()}`);
      else if (!/\/painel/.test(new URL(page.url()).pathname)) failed.push(`${item.href} saiu do painel: ${page.url()}`);
    }
    expect(failed).toEqual([]);

    const product = await seedProduct(await tenantId(), `Produto ${randomUUID().slice(0, 8)}`);
    await page.goto(`/painel/produtos/${product}/editar`);
    const card = page.getByRole("main").getByTestId("product-elsewhere");
    await expect(card).toBeVisible();
    await expect(card.getByRole("link", { name: "Ver estoque" })).toHaveAttribute("href", `/painel/estoque/item?produto=${product}`);
    await expect(card.getByRole("link", { name: "Ver margem" })).toBeVisible();
    expect(errors).toEqual([]);
  });
});

/**
 * Toques até as tarefas mais comuns, na PRIMEIRA visita (nada guardado). O "antes" é o menu anterior: lista corrida com
 * todas as telas a 1 clique e as demais alcançadas por link dentro da página (conferido no código da base 55a39c3).
 * Aqui os toques são feitos de verdade e nenhuma tarefa pode custar mais que antes; a soma tem de cair.
 */
test("toques até as tarefas mais comuns: nenhuma pior que no menu anterior, soma menor", async ({ page }) => {
  test.setTimeout(150_000);
  const tag = unique();
  const tenant = await tenantId();
  const product = await seedProduct(tenant, `Toque ${tag}`);
  await query("insert into public.product_inventory (tenant_id, product_id, stock_quantity, low_stock_threshold) values ($1, $2, 3, 5)", [tenant, product]);
  await seedSiteOrder(`T${tag.toUpperCase()}`);
  // Nova compra só abre com ao menos um fornecedor ativo.
  await query("insert into public.suppliers (tenant_id, name) values ($1, $2)", [tenant, `Fornecedor ${tag}`]);
  await login(page);
  const main = page.getByRole("main");
  let taps = 0;
  const tap = async (target: Locator) => {
    await target.click();
    taps += 1;
  };
  const mobile = isMobile(page);
  const bar = mobileBar(page);
  const side = sidebar(page);
  const drawerLink = async (name: string) => {
    await tap(bar.getByRole("button", { name: "Mais" }));
    await tap(page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name, exact: true }));
  };

  // Celular: orçamento por tarefa (a barra tem 4 atalhos; o resto é "Mais" + tela, ou o atalho do próprio fluxo).
  const MOBILE_BUDGET: Record<string, number> = { "Repor um item com estoque baixo (compra já com o item)": 3, "Ver quanto sobrou nas vendas": 1 };
  // [tarefa, toques no menu anterior (computador), passos]
  const tasks: [string, number, () => Promise<void>][] = [
    [
      "Abrir os pedidos",
      1,
      async () => {
        await tap(mobile ? bar.getByRole("link", { name: "Vendas" }) : side.getByRole("link", { name: "Pedidos", exact: true }));
        await expect(page).toHaveURL(/\/painel\/pedidos/);
      },
    ],
    [
      "Abrir o PDV",
      1,
      async () => {
        await tap(mobile ? bar.getByRole("link", { name: "PDV" }) : side.getByRole("link", { name: "PDV de balcão", exact: true }));
        await expect(page).toHaveURL(/\/painel\/pdv/);
      },
    ],
    [
      "Abrir o cadastro de produto",
      2,
      async () => {
        await tap(mobile ? bar.getByRole("link", { name: "Catálogo" }) : side.getByRole("link", { name: "Produtos", exact: true }));
        await tap(main.getByRole("link", { name: /Adicionar (meu primeiro )?produto/ }));
        await expect(page).toHaveURL(/\/painel\/produtos\/novo/);
      },
    ],
    [
      "Ver o estoque",
      1,
      async () => {
        if (mobile) await drawerLink("Estoque");
        else await tap(side.getByRole("link", { name: "Estoque", exact: true }));
        await expect(page).toHaveURL(/\/painel\/estoque$/);
      },
    ],
    [
      "Repor um item com estoque baixo (compra já com o item)",
      4,
      async () => {
        if (mobile) await drawerLink("Estoque");
        else await tap(side.getByRole("link", { name: "Estoque", exact: true }));
        // Digitar o nome e Enter não contam como toque (no menu anterior a busca do item na compra também era digitada).
        await main.getByTestId("inventory-search").fill(`Toque ${tag}`);
        await main.getByTestId("inventory-search").press("Enter");
        await tap(main.getByRole("row", { name: new RegExp(`Toque ${tag}`) }).getByRole("link", { name: "Comprar" }));
        await expect(page).toHaveURL(new RegExp(`/painel/compras/novo\\?produto=${product}`));
        await expect(main.getByTestId("purchase-order-form")).toContainText(`Toque ${tag}`);
      },
    ],
    [
      "Ver quanto sobrou nas vendas",
      2,
      async () => {
        await tap(mobile ? bar.getByRole("link", { name: "Vendas" }) : side.getByRole("link", { name: "Pedidos", exact: true }));
        if (mobile) await expect(main.getByText("Sobrou").locator("visible=true")).not.toHaveCount(0);
        else await expect(main.getByRole("columnheader", { name: "Sobrou" })).toBeVisible();
      },
    ],
    [
      "Ver os pedidos dos marketplaces",
      2,
      async () => {
        await tap(mobile ? bar.getByRole("link", { name: "Vendas" }) : side.getByRole("link", { name: "Pedidos", exact: true }));
        await tap(main.getByTestId("module-tabs").getByRole("link", { name: /^Marketplaces/ }));
        await expect(page).toHaveURL(/canal=marketplaces/);
      },
    ],
    [
      "Ver a margem",
      2,
      async () => {
        if (mobile) await drawerLink("Margem e rentabilidade");
        else {
          await tap(side.getByRole("button", { name: /Financeiro/ }));
          await tap(side.getByRole("link", { name: "Margem e rentabilidade", exact: true }));
        }
        await expect(page).toHaveURL(/\/painel\/financeiro\/margem/);
      },
    ],
  ];

  let before = 0;
  let after = 0;
  const report: string[] = [];
  for (const [name, previous, steps] of tasks) {
    await page.goto("/painel");
    await page.evaluate(() => window.localStorage.clear());
    await page.goto("/painel");
    taps = 0;
    await steps();
    report.push(`${name}: antes ${previous}, agora ${taps}`);
    // No celular o "antes" só tinha 4 atalhos (Início, Pedidos, Produtos, Config.); as demais telas dependiam de links dentro de páginas.
    if (!mobile) expect(taps, `${name}: pior que no menu anterior`).toBeLessThanOrEqual(previous);
    else expect(taps, `${name}: mais toques que o orçamento do celular`).toBeLessThanOrEqual(MOBILE_BUDGET[name] ?? 2);
    before += previous;
    after += taps;
  }
  console.log(`VEXO_TOQUES ${mobile ? "celular" : "computador"}: antes ${before}, agora ${after}\n${report.join("\n")}`);
  if (!mobile) expect(after, "soma de toques").toBeLessThan(before);
});

for (const scheme of ["light", "dark"] as const) {
  test(`axe AA: menu, abas, busca aberta e gaveta do celular (${scheme})`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await login(page);
    const found: string[] = [];
    const scan = async (label: string) => {
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      for (const v of results.violations) found.push(`${label}: ${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
    };
    for (const path of ["/painel", "/painel/pedidos", "/painel/estoque", "/painel/financeiro"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
      await scan(path);
      // Sem rolagem lateral da página (texto só para leitor de tela dentro de tabela que rola já vazou para fora, em 360 px).
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} sem rolagem lateral`).toBeLessThanOrEqual(0);
    }
    await page.goto("/painel/pedidos");
    await openSearch(page);
    await scan("busca aberta");
    await page.keyboard.press("Escape");
    if (isMobile(page)) {
      await mobileBar(page).getByRole("button", { name: "Mais" }).click();
      await expect(page.getByRole("dialog", { name: "Menu" })).toBeVisible();
      await scan("gaveta do celular");
    }
    expect(found, `telas em ${scheme}`).toEqual([]);
  });
}
