import { expect, test } from "@playwright/test";

import { actionRequest, login, query, replayAction, seedBuyerProduct, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-187 no navegador (Supabase local descartável): 10 físicas e 2
 * reservadas mostram 8 disponíveis; contagem por código; avaria; 3 peças
 * transferidas para outro depósito com os dois lados conciliados; reenviar a
 * mesma transferência não muda o total.
 */
test.describe("Inventário: reservas, contagem, avaria e transferência", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("10 físicas, 2 reservadas, contagem, avaria e transferência de 3", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const product = await seedBuyerProduct(10, true);
    const sku = (await query("select sku from public.product_variants where id = $1", [product.variantId])).rows[0].sku as string;
    const available = async () => (await query("select stock_quantity as q from public.product_inventory where variant_id = $1", [product.variantId])).rows[0].q as number;
    const depot = "Depósito " + unique();
    const numbers = async (physical: number, reserved: number, avail: number) => {
      await expect(page.getByTestId("inventory-physical")).toHaveText(String(physical));
      await expect(page.getByTestId("inventory-reserved")).toHaveText(String(reserved));
      await expect(page.getByTestId("inventory-available")).toHaveText(String(avail));
    };

    await login(page);
    const navLink = page.getByRole("navigation").getByRole("link", { name: "Estoque" });
    if (await navLink.first().isVisible()) await navLink.first().click();
    else await page.goto("/painel/estoque");
    await expect(page.getByRole("heading", { name: "Estoque", exact: true })).toBeVisible();

    // Segundo depósito.
    await page.getByTestId("location-name").fill(depot);
    await page.getByTestId("location-save").click();
    await expect(page.getByTestId("location-list")).toContainText(depot);

    // Item: reserva 2 de 10.
    await page.getByTestId("inventory-search").fill(sku);
    await page.getByTestId("inventory-search").press("Enter");
    await page.getByTestId("inventory-table").getByRole("link", { name: new RegExp(product.name) }).click();
    await expect(page.getByTestId("inventory-item-title")).toContainText(product.name);
    await numbers(10, 0, 10);
    await page.getByTestId("reserve-quantity").fill("2");
    await page.getByTestId("reserve-reason").fill("Separado para cliente");
    await page.getByTestId("reserve-save").click();
    await numbers(10, 2, 8);
    expect(await available()).toBe(8); // o que site, PDV e canais vendem

    // Contagem do central pelo código (leitor digita e envia).
    const itemUrl = page.url();
    await page.goto("/painel/estoque");
    await page.getByTestId("count-location").selectOption({ label: "Estoque central" });
    await page.getByTestId("count-start").click();
    await expect(page).toHaveURL(/\/painel\/estoque\/contagem\/[0-9a-f-]{36}$/);
    await page.getByTestId("count-quantity").fill("9");
    await page.getByTestId("count-code").fill(sku);
    await page.getByTestId("count-code").press("Enter");
    await expect(page.getByTestId("count-message")).toContainText("9 contada(s)");
    await page.getByTestId("count-code").fill(sku.toLowerCase());
    await page.getByTestId("count-add").click();
    await expect(page.getByTestId("count-message")).toContainText("10 contada(s)");
    await page.getByTestId("count-submit").click();
    await expect(page.getByTestId("count-status")).toContainText("Aguardando revisão");
    await expect(page.getByTestId("count-divergences")).toContainText("Nenhuma divergência");
    await page.getByTestId("count-approve").click();
    await expect(page.getByTestId("count-status")).toContainText("Aprovada");

    // Avaria de 1.
    await page.goto(itemUrl);
    await page.getByTestId("writeoff-kind").selectOption("damage");
    await page.getByTestId("writeoff-note").fill("Caixa amassada");
    await page.getByTestId("writeoff-save").click();
    await numbers(9, 2, 7);

    // Transferência de 3 para o novo depósito.
    await page.getByTestId("transfer-to").selectOption({ label: depot });
    await page.getByTestId("transfer-quantity").fill("3");
    const request = actionRequest(page);
    await page.getByTestId("transfer-save").click();
    const sent = await request;
    await expect(page.getByTestId("location-qty-Estoque central")).toHaveText("6");
    await expect(page.getByTestId(`location-qty-${depot}`)).toHaveText("3");
    await numbers(9, 2, 7);

    // Reenviar a mesma transferência (rede, clique duplo) preserva o total.
    const replay = await replayAction(page, sent);
    expect(replay.status()).toBeLessThan(400);
    await page.reload();
    await expect(page.getByTestId("location-qty-Estoque central")).toHaveText("6");
    await expect(page.getByTestId(`location-qty-${depot}`)).toHaveText("3");
    await numbers(9, 2, 7);

    // Cada mudança explicada.
    const reasons = await page.getByTestId("movement-list").locator("li").evaluateAll((items) => items.map((i) => i.getAttribute("data-reason")));
    expect(reasons.filter((r) => r === "transfer_out")).toHaveLength(1);
    expect(reasons.filter((r) => r === "transfer_in")).toHaveLength(1);
    expect(reasons).toEqual(expect.arrayContaining(["damage", "reservation", "opening_balance"]));
    await expect(page.getByTestId("movement-list")).toContainText("o total não muda");
    await visual(page, info, "estoque-item");
    expect(errors).toEqual([]);
  });
});
