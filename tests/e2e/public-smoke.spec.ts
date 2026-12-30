import { expect, test } from "@playwright/test";

test.describe("jornada pública essencial", () => {
  test("landing apresenta o produto e leva para login e cadastro", async ({ page }) => {
    await page.goto("/");

    await expect(page.getByRole("heading", { level: 1 })).toContainText("Venda no site e no balcão");
    const header = page.getByRole("banner");
    // JON-268: a marca é um SVG; o nome acessível é o do link do logo.
    const logo = header.getByRole("link", { name: "Only Seller, página inicial", exact: true });
    await expect(logo).toBeVisible();
    await expect(logo.getByTestId("brand-logo")).toBeVisible();
    expect(await logo.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThanOrEqual(48);
    await expect(header.getByRole("link", { name: "Entrar", exact: true })).toBeVisible();
    await expect(header.getByRole("link", { name: "Começar", exact: true })).toBeVisible();

    await header.getByRole("link", { name: "Entrar", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/, { timeout: 60_000 });
    await expect(page).toHaveTitle("Entrar — Only Seller");
    await expect(page.getByRole("heading", { level: 1, name: /Bem-vindo de volta/ })).toBeVisible();
    await expect(page.getByLabel("E-mail")).toBeVisible();
    await expect(page.getByLabel("Senha", { exact: true })).toBeVisible();

    await page.goto("/");
    await page.getByRole("banner").getByRole("link", { name: "Começar", exact: true }).click();
    await expect(page).toHaveURL(/\/cadastro$/, { timeout: 60_000 });
    await expect(page).toHaveTitle("Criar conta — Only Seller");
    await expect(page.getByRole("heading", { level: 1, name: "Crie sua conta" })).toBeVisible();
    await expect(page.getByLabel("E-mail", { exact: true })).toBeVisible();
    await expect(page.getByTestId("signup-steps").locator('[aria-current="step"]')).toContainText("Conta");
    await expect(page.getByRole("link", { name: "Entrar", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Termos de Uso" })).toHaveAttribute("href", "/termos");
    await expect(page.getByRole("link", { name: "Política de Privacidade" })).toHaveAttribute(
      "href",
      "/privacidade",
    );
  });

  test("preferência de tema é aplicada e persistida", async ({ page, isMobile }) => {
    await page.goto("/");

    await page
      .getByRole("button", { name: isMobile ? /alternar para claro/i : "Usar tema claro" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page
      .getByRole("button", { name: isMobile ? /alternar para escuro/i : "Usar tema escuro" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("metadados públicos não expõem rotas privadas para indexação", async ({ request }) => {
    const robots = await request.get("/robots.txt");
    expect(robots.ok()).toBeTruthy();
    const robotsText = await robots.text();
    expect(robotsText).toContain("Disallow: /painel/");
    expect(robotsText).toContain("Disallow: /master/");

    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.ok()).toBeTruthy();
    const sitemapText = await sitemap.text();
    expect(sitemapText).toContain("<loc>");
    expect(sitemapText).toContain("/termos");
    expect(sitemapText).toContain("/privacidade");

    const terms = await request.get("/termos");
    expect(terms.ok()).toBeTruthy();
    expect(await terms.text()).toContain("Termos de Uso");

    const privacy = await request.get("/privacidade");
    expect(privacy.ok()).toBeTruthy();
    expect(await privacy.text()).toContain("Política de Privacidade");

    const manifest = await request.get("/manifest.webmanifest");
    expect(manifest.ok()).toBeTruthy();
    expect(manifest.headers()["content-type"]).toContain("application/manifest+json");
    expect(await manifest.json()).toMatchObject({ name: "Only Seller — Loja online", short_name: "Only Seller" });

    // JON-268: ícones da marca nova (a aba, o aplicativo e a instalação), sem o PNG roxo gerado em código.
    const icon = await request.get("/icon.svg");
    expect(icon.ok()).toBeTruthy();
    expect(icon.headers()["content-type"]).toContain("image/svg+xml");
    expect(await icon.text()).toContain("<svg");
    const appleIcon = await request.get("/apple-icon.png");
    expect(appleIcon.ok()).toBeTruthy();
    expect(appleIcon.headers()["content-type"]).toContain("image/png");
    for (const path of ["/marca/onlyseller-icone-192.png", "/marca/onlyseller-icone-512.png"]) {
      const installIcon = await request.get(path);
      expect(installIcon.ok(), path).toBeTruthy();
      expect(installIcon.headers()["content-type"]).toContain("image/png");
    }
    const logo = await request.get("/marca/onlyseller-logo.svg");
    expect(logo.ok()).toBeTruthy();
    expect(logo.headers()["content-type"]).toContain("image/svg+xml");
    expect((await request.get("/icon")).status()).toBe(404);

    const favicon = await request.get("/favicon.ico");
    expect(favicon.ok()).toBeTruthy();
    expect(favicon.headers()["content-type"]).toMatch(/image\/(?:x-icon|vnd.microsoft.icon)/);
    expect(Array.from((await favicon.body()).subarray(0, 4))).toEqual([0, 0, 1, 0]);

    const openGraphImage = await request.get("/opengraph-image");
    expect(openGraphImage.ok()).toBeTruthy();
    expect(openGraphImage.headers()["content-type"]).toContain("image/png");
  });
});
