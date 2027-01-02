import { expect, test } from "@playwright/test";

import { imageFile, login, openMoreDetails, query, slug, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-272 — primeiro produto vendável em uma tela. Na criação aparecem só nome, preço, estoque (padrão 1) e foto,
 * com "Publicar produto" à vista; o resto fica em "Mais detalhes", recolhido, mas continua sendo enviado e validado.
 * A edição continua com tudo aberto.
 */
test.describe("produto novo em uma tela (JON-272)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  const HIDDEN_LABELS = ["Descrição", "Categoria", "Preço promocional (opcional)", "SKU (opcional)", "Código de barras (opcional)", "Avisar quando o estoque atingir (opcional)", "Peso (kg)", "Altura (cm)", "Largura (cm)", "Comprimento (cm)"];

  test("a 360×800, nome, preço, estoque, foto e Publicar cabem na primeira tela, com Mais detalhes fechado", async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize({ width: 360, height: 800 });
    await login(page);
    await page.goto("/painel/produtos/novo");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1, name: "Adicionar produto" })).toBeVisible();
    for (const label of ["Nome do produto", "Preço de venda", "Quantidade em estoque"]) await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Quantidade em estoque", { exact: true })).toHaveValue("1");
    await expect(main.locator('label:has(input[type="file"])')).toBeVisible();
    await expect(main.getByTestId("product-more-details")).not.toHaveAttribute("open", "");
    for (const label of HIDDEN_LABELS) await expect(page.getByLabel(label, { exact: true }), label).toBeHidden();

    // "Publicar produto" inteiro dentro da janela e nada por cima dele (a barra de baixo do celular, por exemplo), sem rolar.
    const button = main.getByRole("button", { name: "Publicar produto", exact: true });
    await expect(button).toBeVisible();
    const reach = await button.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const covering = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return { bottom: rect.bottom, innerHeight, scrollY, topmost: Boolean(covering && element.contains(covering)) };
    });
    expect(reach.scrollY).toBe(0);
    expect(reach.bottom).toBeLessThanOrEqual(reach.innerHeight);
    expect(reach.topmost, "algo cobre o botão Publicar produto").toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });

  test("só com nome, preço e foto (estoque 1 de padrão) o produto é publicado e aparece na vitrine", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto("/painel/produtos/novo");
    const main = page.getByRole("main");
    const name = "Produto uma tela " + unique();
    await page.getByLabel("Nome do produto", { exact: true }).fill(name);
    await page.getByLabel("Preço de venda", { exact: true }).fill("49.9");
    await main.locator('input[type="file"]').setInputFiles(await imageFile(page));
    await main.getByRole("button", { name: "Publicar produto", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/, { timeout: 20_000 });
    const productId = new URL(page.url()).pathname.split("/")[3]!;

    const row = (await query("select p.slug, p.status, p.price::float8 price, p.main_image, p.sku, p.barcode, p.description, (select i.stock_quantity from public.product_inventory i where i.product_id = p.id) stock from public.products p where p.id = $1", [productId])).rows[0];
    expect(row).toMatchObject({ status: "active", price: 49.9, stock: 1, sku: null, barcode: null, description: null });
    expect(row.main_image).toBeTruthy();

    await page.goto(`/loja/${slug}/produto/${row.slug}`);
    await expect(page.getByRole("main").getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByRole("main")).toContainText("49,90");
    expect(errors).toEqual([]);
  });

  test("o que está em Mais detalhes é enviado junto; erro do servidor lá dentro abre a seção; a edição segue toda aberta", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    const tid = await tenantId();
    const barcode = "78" + String(Date.now()).slice(-10);
    const first = "Produto detalhes " + unique();
    await page.goto("/painel/produtos/novo");
    const main = page.getByRole("main");
    await page.getByLabel("Nome do produto", { exact: true }).fill(first);
    await page.getByLabel("Preço de venda", { exact: true }).fill("30");
    await page.getByLabel("Quantidade em estoque", { exact: true }).fill("7");
    await openMoreDetails(page);
    await page.getByLabel("Descrição", { exact: true }).fill("Descrição de teste");
    await page.getByLabel("SKU (opcional)", { exact: true }).fill("SKU-" + unique());
    await page.getByLabel("Código de barras (opcional)", { exact: true }).fill(barcode);
    await page.getByLabel("Peso (kg)", { exact: true }).fill("0.5");
    await main.getByRole("button", { name: "Publicar produto", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/, { timeout: 20_000 });
    const saved = (await query("select p.description, p.barcode, p.weight::float8 weight, (select i.stock_quantity from public.product_inventory i where i.product_id = p.id) stock from public.products p where p.tenant_id = $1 and p.name = $2", [tid, first])).rows[0];
    expect(saved).toMatchObject({ description: "Descrição de teste", barcode, weight: 0.5, stock: 7 });
    // A edição não mudou: tudo aberto, sem "Mais detalhes".
    for (const label of ["Descrição", "SKU (opcional)", "Peso (kg)"]) await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    await expect(main.getByTestId("product-more-details")).toHaveCount(0);

    // Mesmo código de barras num produto novo: o servidor recusa e a seção abre sozinha mostrando o motivo.
    await page.goto("/painel/produtos/novo");
    await page.getByLabel("Nome do produto", { exact: true }).fill("Produto repetido " + unique());
    await page.getByLabel("Preço de venda", { exact: true }).fill("30");
    await openMoreDetails(page);
    await page.getByLabel("Código de barras (opcional)", { exact: true }).fill(barcode);
    await main.locator("summary").click();
    await expect(main.getByTestId("product-more-details")).not.toHaveAttribute("open", "");
    await main.getByRole("button", { name: "Publicar produto", exact: true }).click();
    await expect(main.getByTestId("product-more-details")).toHaveAttribute("open", "");
    await expect(main.getByText("Já existe um produto com esse código de barras nesta loja.", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/painel\/produtos\/novo$/);
    expect(errors.filter((message) => !/409|duplicate/i.test(message))).toEqual([]);
  });

  test("com opções e variações o estoque do produto não vem com 1 (o saldo é de cada variação); o que a pessoa digitar fica", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await page.goto("/painel/produtos/novo");
    const main = page.getByRole("main");
    const stock = page.getByLabel("Quantidade em estoque", { exact: true });
    await expect(stock).toHaveValue("1");
    await openMoreDetails(page);
    await main.getByRole("button", { name: /voltagem/i }).click();
    await main.getByRole("button", { name: /gerar 3 variantes/i }).click();
    await expect(main.getByText("3 combinação(ões) gerada(s).", { exact: true })).toBeVisible();
    await expect(stock).toHaveValue("");
    await stock.fill("5");
    await expect(stock).toHaveValue("5");
    expect(errors).toEqual([]);
  });
});
