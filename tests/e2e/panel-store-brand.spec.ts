import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hydrated, login, query, slug, tenantId, watchErrors } from "./local-commerce";

/**
 * JON-266 F-marca — o painel do lojista mostra a marca DA LOJA (logo enviado ou monograma com as iniciais), com o
 * nome em destaque, "Ver minha loja ↗" e o nome da loja no título da aba; a Only Seller não aparece no painel
 * (só no master). Vitrine sem a marca no título e na página de loja indisponível. Supabase local descartável,
 * dados sintéticos, 3 perfis.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;
const menu = (page: Page) => page.getByRole("navigation", { name: "Menu do painel" });
const shell = (page: Page) => page.locator("[data-panel]");

/** PNG 2×2 sintético servido no lugar do arquivo do bucket público (nada é enviado ao Storage). */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQIW2NkYGD4z8DAwMgABXAGAAM7AQMj4YdEAAAAAElFTkSuQmCC", "base64");
const LOGO_PATH = "e2e-f-marca/logo.png";

type Saved = { name: string; logo_url: string | null; primary_color: string | null };

async function brandOf(): Promise<Saved> {
  return (await query("select name, logo_url, primary_color from public.tenants where id=$1", [await tenantId()])).rows[0] as Saved;
}
async function setBrand(logo: string | null, color: string | null) {
  await query("update public.tenants set logo_url=$2, primary_color=$3 where id=$1", [await tenantId(), logo, color]);
}

test.describe("marca da loja no painel", () => {
  let original: Saved;
  test.beforeEach(async () => {
    original = await brandOf();
  });
  test.afterEach(async () => {
    await setBrand(original.logo_url, original.primary_color);
  });

  test("sem logo: monograma nas iniciais, nome em destaque, Ver minha loja, título com a loja e nenhuma Only Seller", async ({ page }) => {
    const errors = watchErrors(page);
    await setBrand(null, "#0B5FFF");
    await login(page);
    await page.goto("/painel/pedidos");
    const name = original.name;
    const home = `${name}, início do painel`;

    if (isMobile(page)) {
      const bar = page.getByRole("banner");
      await expect(bar.getByRole("link", { name: home, exact: true })).toBeVisible();
      await expect(bar.getByTestId("store-monogram")).toBeVisible();
    } else {
      const nav = menu(page);
      await expect(nav.getByRole("link", { name: home, exact: true })).toBeVisible();
      await expect(nav.getByTestId("store-brand-name")).toHaveText(name);
      await expect(nav.getByTestId("store-monogram")).toBeVisible();
      const view = nav.getByRole("link", { name: /Ver minha loja/ });
      await expect(view).toHaveAttribute("href", `/loja/${encodeURIComponent(slug)}`);
      await expect(view).toHaveAttribute("target", "_blank");
    }

    // Título da aba: "Pedidos · {nome da loja}". A Only Seller não aparece em nenhum lugar do painel.
    await expect(page).toHaveTitle(`Pedidos · ${name}`);
    await expect(shell(page).getByRole("img", { name: /Only Seller/ })).toHaveCount(0);
    await expect(shell(page).getByRole("link", { name: /Only Seller/ })).toHaveCount(0);
    await expect(shell(page)).not.toContainText("Only Seller");

    await page.goto("/painel");
    await expect(page).toHaveTitle(`Início · ${name}`);
    expect(errors.filter((e) => !/posthog|favicon/i.test(e))).toEqual([]);
  });

  test("com logo enviado: a imagem da loja aparece no topo do menu", async ({ page }) => {
    await setBrand(LOGO_PATH, "#0B5FFF");
    await page.route(`**/storage/v1/object/public/tenant-media/${LOGO_PATH}`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await login(page);
    await page.goto("/painel");
    const holder = isMobile(page) ? page.getByRole("banner") : menu(page);
    const logo = holder.getByTestId("store-logo");
    await expect(logo).toBeVisible();
    await expect(logo.locator("img")).toHaveJSProperty("complete", true);
    await expect(holder.getByTestId("store-monogram")).toHaveCount(0);
    await expect(holder.getByRole("link", { name: `${original.name}, início do painel`, exact: true })).toBeVisible();
  });

  test("formatos B e C também mostram o nome da loja, sem a Only Seller", async ({ page }) => {
    test.skip(isMobile(page), "No celular os três formatos usam o mesmo cabeçalho (coberto acima).");
    await setBrand(null, null);
    await login(page);
    for (const format of ["b", "c"] as const) {
      await page.goto("/painel/configuracoes/painel");
      const main = page.getByRole("main");
      await hydrated(main.getByTestId(`menu-format-${format}`).locator("input"));
      await main.getByTestId(`menu-format-${format}`).click();
      await expect(shell(page)).toHaveAttribute("data-menu-format", format);
      await page.goto("/painel");
      const nav = menu(page);
      await expect(nav.getByRole("link", { name: `${original.name}, início do painel`, exact: true })).toBeVisible();
      await expect(nav.getByTestId("store-brand-name")).toHaveText(original.name);
      await expect(shell(page)).not.toContainText("Only Seller");
    }
    // Volta ao padrão para não contaminar os outros testes.
    await page.goto("/painel/configuracoes/painel");
    const main = page.getByRole("main");
    await hydrated(main.getByTestId("menu-format-a").locator("input"));
    await main.getByTestId("menu-format-a").click();
    await expect(shell(page)).toHaveAttribute("data-menu-format", "a");
  });
});

test.describe("vitrine sem a marca da Only Seller", () => {
  test("título, descrição e página de loja indisponível falam só da loja", async ({ page }) => {
    const { name } = (await query("select name from public.tenants where id=$1", [await tenantId()])).rows[0] as { name: string };
    await page.goto(`/loja/${slug}`);
    await expect(page).toHaveTitle(`${name} · Loja online`);
    await expect(page.locator('meta[name="description"]')).not.toHaveAttribute("content", /Only Seller/);
    await expect(page.locator('meta[property="og:title"]')).not.toHaveAttribute("content", /Only Seller/);
    // O selo discreto do rodapé continua, como texto, em todos os planos.
    await expect(page.getByRole("contentinfo").getByText("Criado com Only Seller", { exact: true })).toBeVisible();

    await page.goto("/loja/loja-que-nao-existe-" + Date.now());
    await expect(page.locator("body").getByRole("heading", { name: "Esta loja não está disponível", exact: true })).toBeVisible();
    await expect(page).toHaveTitle("Esta loja não está disponível");
    await expect(page.locator("body")).not.toContainText("Only Seller");
  });
});

for (const scheme of ["light", "dark"] as const) {
  test(`axe AA: topo do menu com a marca da loja (${scheme})`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const original = await brandOf();
    await page.route(`**/storage/v1/object/public/tenant-media/${LOGO_PATH}`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: PNG }));
    await login(page);
    try {
      for (const logo of [null, LOGO_PATH]) {
        await setBrand(logo, "#FFD400");
        await page.goto("/painel");
        await page.waitForLoadState("networkidle");
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        expect(results.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
      }
    } finally {
      await setBrand(original.logo_url, original.primary_color);
    }
  });
}
