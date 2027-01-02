import { expect, test, type Page } from "@playwright/test";

import { login, query, seedProductWithoutActiveVariant, watchErrors } from "./local-commerce";

/**
 * JON-222 rev4 — produto com opções e nenhuma variante ativa (na vitrine
 * aparece como Esgotado). No navegador, com Supabase local descartável:
 * aviso no card do catálogo e na edição, distinguindo "sem variantes" de
 * "variantes inativas", com link para a seção de variações; ativar a
 * variante na própria tela tira o aviso. Sem rolagem horizontal em 360 px.
 */
test.describe("Produto com opções e sem variante ativa", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  async function noHorizontalScroll(page: Page) {
    const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(size.scroll, "sem rolagem horizontal").toBeLessThanOrEqual(size.width);
  }

  test("aviso no catálogo e na edição; ativar a variante tira o aviso", async ({ page }) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const none = await seedProductWithoutActiveVariant("none");
    const inactive = await seedProductWithoutActiveVariant("inactive");

    await login(page);

    // 1. Catálogo: os dois casos com rótulos diferentes e link para as variações.
    await page.goto("/painel/produtos");
    const cardOf = (id: string) => page.locator(`[data-testid="catalog-card"][data-product-id="${id}"]`);
    const noneGap = cardOf(none.productId).getByTestId("catalog-card-variant-gap");
    await noneGap.scrollIntoViewIfNeeded();
    await expect(noneGap).toHaveAttribute("data-gap", "no_variants");
    await expect(noneGap).toContainText("Sem variantes");
    await expect(noneGap).toContainText("nenhuma variante foi criada");
    await expect(noneGap.getByRole("link", { name: "Criar variantes" })).toHaveAttribute("href", `/painel/produtos/${none.productId}/editar#variacoes`);

    const inactiveGap = cardOf(inactive.productId).getByTestId("catalog-card-variant-gap");
    await inactiveGap.scrollIntoViewIfNeeded();
    await expect(inactiveGap).toHaveAttribute("data-gap", "all_inactive");
    await expect(inactiveGap).toContainText("Variantes inativas");
    await expect(inactiveGap).toContainText("A única variante está inativa");
    await noHorizontalScroll(page);

    // 2. Edição pelo link do card: aviso no topo e âncora na seção de variações.
    await inactiveGap.getByRole("link", { name: "Ativar variantes" }).click();
    await expect(page).toHaveURL(new RegExp(`/painel/produtos/${inactive.productId}/editar#variacoes$`));
    const banner = page.getByTestId("product-variant-gap");
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute("data-gap", "all_inactive");
    await expect(banner).toContainText("Variantes inativas.");
    await expect(page.locator("#variacoes")).toBeVisible();
    await noHorizontalScroll(page);

    // 3. Ativar a variante na tabela: o aviso some sem recarregar, e a mudança fica gravada.
    await page.locator("#variacoes").getByRole("button", { name: "Inativa" }).filter({ visible: true }).first().click();
    await expect(page.locator("#variacoes").getByRole("button", { name: "Ativa", exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByTestId("product-variant-gap")).toHaveCount(0);
    expect((await query("select bool_or(is_active) as any from public.product_variants where product_id = $1", [inactive.productId])).rows[0].any).toBe(true);

    // 4. Produto sem variantes: aviso próprio na edição.
    await page.goto(`/painel/produtos/${none.productId}/editar`);
    await expect(page.getByTestId("product-variant-gap")).toHaveAttribute("data-gap", "no_variants");
    await expect(page.getByTestId("product-variant-gap").getByRole("link", { name: "Criar variantes" })).toHaveAttribute("href", "#variacoes");

    // 5. Depois de ativada, o card do catálogo também não avisa mais.
    await page.goto("/painel/produtos");
    await cardOf(inactive.productId).scrollIntoViewIfNeeded();
    await expect(cardOf(inactive.productId).getByTestId("catalog-card-variant-gap")).toHaveCount(0);

    expect(errors).toEqual([]);
  });
});
