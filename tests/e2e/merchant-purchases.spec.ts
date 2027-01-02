import { expect, test } from "@playwright/test";

import { login, query, seedBuyerProduct, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-186 no navegador (Supabase local descartável): o dono cadastra o
 * fornecedor, compra 20 peças com frete, recebe 18 e depois 2; o estoque vai
 * 0→18→20, a pendência 2→0, e as parcelas de contas a pagar aparecem.
 */
test.describe("Compras e recebimento parcial", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("fornecedor, pedido de 20, recebe 18 e depois 2", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const product = await seedBuyerProduct(0, true);
    const stock = async () => (await query("select stock_quantity as q from public.product_inventory where variant_id = $1", [product.variantId])).rows[0].q as number;
    const supplier = "Fornecedor " + unique();

    await login(page);
    await page.goto("/painel");
    // No desktop pelo menu lateral; no celular o menu inferior tem só 4 atalhos.
    const navLink = page.getByRole("navigation").getByRole("link", { name: "Compras" });
    if (await navLink.first().isVisible()) await navLink.first().click();
    else await page.goto("/painel/compras");
    await expect(page.getByRole("heading", { name: "Compras", exact: true })).toBeVisible();

    await page.getByTestId("supplier-name").fill(supplier);
    await page.getByTestId("supplier-save").click();
    await expect(page.getByTestId("suppliers")).toContainText(supplier);

    await page.getByTestId("purchase-new").click();
    await page.getByTestId("purchase-supplier").selectOption({ label: supplier });
    await page.getByTestId("purchase-terms").fill("30/60");
    await page.getByTestId("purchase-search").fill(product.name);
    const result = page.getByTestId("purchase-results").locator("li", { hasText: product.name });
    await expect(page.getByTestId("purchase-results").locator("li")).toHaveCount(1);
    await result.getByTestId("purchase-add-item").click();
    await page.getByTestId("purchase-line-qty").fill("20");
    await page.getByTestId("purchase-line-cost").fill("25,00");
    await page.getByTestId("purchase-freight").fill("10,00");
    await expect(page.getByTestId("purchase-line-freight")).toHaveText(/R\$\s?10,00/);
    await expect(page.getByTestId("purchase-total")).toContainText("510,00");
    await visual(page, info, "compra-novo-pedido");
    await page.getByTestId("purchase-create").click();

    await expect(page).toHaveURL(/\/painel\/compras\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("purchase-pending")).toHaveText("20");

    // Entrega 1: 18 peças.
    await page.getByTestId("receive-received").fill("18");
    await page.getByTestId("receive-location").fill("Depósito");
    await page.getByTestId("receive-submit").click();
    await expect(page.getByTestId("purchase-message")).toContainText("Faltam 2");
    await expect(page.getByTestId("purchase-pending")).toHaveText("2");
    expect(await stock()).toBe(18);

    // Entrega 2: as 2 que faltam (o formulário já sugere o pendente).
    await expect(page.getByTestId("receive-received")).toHaveValue("2");
    await page.getByTestId("receive-submit").click();
    await expect(page.getByTestId("purchase-status")).toContainText("Recebido");
    await expect(page.getByTestId("purchase-pending")).toHaveText("0");
    expect(await stock()).toBe(20);
    await expect(page.getByTestId("receive-form")).toHaveCount(0);

    await expect(page.getByTestId("purchase-receipts").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("purchase-payables").locator("li")).toHaveCount(4);
    await visual(page, info, "compra-recebida");

    // Recarregar não duplica nada.
    await page.reload();
    await expect(page.getByTestId("purchase-receipts").locator("li")).toHaveCount(2);
    expect(await stock()).toBe(20);

    // Na tela do item, cada entrada diz de qual compra veio (JON-222, etapa 3).
    const purchaseNumber = (await query(
      "select po.number from public.purchase_orders po join public.purchase_order_items i on i.purchase_order_id = po.id where i.variant_id = $1",
      [product.variantId],
    )).rows[0].number as number;
    const sku = (await query("select sku from public.product_variants where id = $1", [product.variantId])).rows[0].sku as string;
    await page.goto("/painel/estoque");
    await page.getByTestId("inventory-search").fill(sku);
    await page.getByTestId("inventory-search").press("Enter");
    await page.getByTestId("inventory-table").getByRole("link", { name: new RegExp(product.name) }).click();
    await expect(page.getByTestId("inventory-item-title")).toContainText(product.name);
    const receipts = page.getByTestId("movement-list").locator('li[data-reason="purchase_receipt"]');
    await expect(receipts).toHaveCount(2);
    for (const item of await receipts.all()) await expect(item).toContainText(`Origem: Compra #${purchaseNumber}`);
    await visual(page, info, "estoque-item-origem");
    expect(errors).toEqual([]);
  });
});
