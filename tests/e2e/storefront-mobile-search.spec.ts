import { expect, test, type Page } from "@playwright/test";

import { query, seedBuyerProduct, slug, tenantId, watchErrors } from "./local-commerce";

/**
 * JON-222 visual 4 (correção do item A) — busca no celular. Antes, abaixo de
 * 640 px o campo do cabeçalho sumia e o menu não tinha busca (no Premium,
 * em largura nenhuma). Mercado e Tecnologia: campo numa linha sob o
 * cabeçalho. Demais: botão de 44 px (<details>, sem JavaScript) que abre o
 * campo; Premium também no computador. O termo buscado fica no campo.
 */

const TEMPLATES = ["commerce", "premium", "minimal", "editorial", "fashion", "mercado", "tecnologia", "beleza"] as const;
const ROW = new Set(["mercado", "tecnologia"]);

async function openSearch(page: Page, template: string) {
  const header = page.locator("header").first();
  if (ROW.has(template)) {
    const row = page.getByTestId("header-search-row");
    await expect(row).toBeVisible();
    // Tecnologia tem sugestões de produto: o campo é um combobox (padrão WAI-ARIA), sem perder a busca por Enter.
    return row.getByRole(template === "tecnologia" ? "combobox" : "searchbox", { name: "Buscar produtos" });
  }
  const toggle = header.getByTestId("header-search-toggle").locator("summary");
  await expect(toggle).toBeVisible();
  const box = (await toggle.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
  // Um ícone por vez: lupa fechado, X aberto (antes os dois apareciam juntos).
  await expect(toggle.locator('[data-icon="search"]')).toBeVisible();
  await expect(toggle.locator('[data-icon="close"]')).toBeHidden();
  await toggle.click();
  await expect(toggle.locator('[data-icon="close"]')).toBeVisible();
  await expect(toggle.locator('[data-icon="search"]')).toBeHidden();
  return header.getByTestId("header-search-toggle").getByRole("searchbox", { name: "Buscar produtos" });
}

test.describe("busca no celular nos 8 modelos", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "uma vez, com larguras no próprio teste"));

  // JON-222 visual 4 (revisão): com justify-between, busca, menu e carrinho ficavam espalhados e o menu solto no meio.
  test("360 px: busca, menu e carrinho agrupados à direita nos 8 modelos, com 44 px", async ({ page }) => {
    const tid = await tenantId();
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    try {
      await page.setViewportSize({ width: 360, height: 800 });
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        await page.goto(`/loja/${slug}`);
        const header = page.locator("header").first();
        const controls = [
          ...(ROW.has(template) ? [] : [header.getByTestId("header-search-toggle").locator("summary")]),
          header.getByRole("button", { name: "Abrir menu" }),
          header.getByRole("link", { name: /^Carrinho/ }),
        ];
        const boxes = [];
        for (const control of controls) {
          await expect(control, template).toBeVisible();
          const box = (await control.boundingBox())!;
          expect(box.width, template).toBeGreaterThanOrEqual(44);
          expect(box.height, template).toBeGreaterThanOrEqual(44);
          boxes.push(box);
        }
        // Lado a lado, na ordem, colados (até 8 px entre um e outro), terminando na margem direita.
        for (let i = 1; i < boxes.length; i += 1) {
          const gap = boxes[i]!.x - (boxes[i - 1]!.x + boxes[i - 1]!.width);
          expect(gap, `${template} ${i}`).toBeGreaterThanOrEqual(0);
          expect(gap, `${template} ${i}`).toBeLessThanOrEqual(8);
        }
        const last = boxes.at(-1)!;
        expect(360 - (last.x + last.width), template).toBeLessThanOrEqual(24);
        expect(boxes[0]!.x, template).toBeGreaterThan(180);
      }
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
    }
  });

  test("360 px: buscar acha o produto e o campo mantém o termo; Premium também a 1280; sem JavaScript", async ({ page, browser }) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const product = await seedBuyerProduct(5);
    const term = product.name.split(" ").at(-1)!;
    const tid = await tenantId();
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    try {
      await page.setViewportSize({ width: 360, height: 800 });
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        await page.goto(`/loja/${slug}`);
        const input = await openSearch(page, template);
        await expect(input, template).toBeVisible();
        expect((await input.boundingBox())!.height, template).toBeGreaterThanOrEqual(44);
        await input.fill(term);
        await Promise.all([page.waitForURL(new RegExp(`[?&]q=${term}`)), input.press("Enter")]);
        await expect(page.locator("#produtos").getByText(product.name, { exact: true }).first(), template).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), template).toBeLessThanOrEqual(0);
        // O termo continua no campo da busca do celular.
        await expect(await openSearch(page, template), template).toHaveValue(term);
      }

      // Premium não tem campo no cabeçalho: o botão aparece também no computador.
      await query("update public.tenants set storefront_template = 'premium' where id = $1", [tid]);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/loja/${slug}`);
      const desktop = await openSearch(page, "premium");
      await desktop.fill(term);
      await Promise.all([page.waitForURL(new RegExp(`[?&]q=${term}`)), page.getByTestId("header-search-toggle").getByRole("button", { name: "Buscar", exact: true }).click()]);
      await expect(page.locator("#produtos").getByText(product.name, { exact: true }).first()).toBeVisible();
      expect(errors).toEqual([]);

      // Sem JavaScript: <details> abre nativamente e o formulário é GET comum.
      await query("update public.tenants set storefront_template = 'commerce' where id = $1", [tid]);
      const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 } });
      try {
        const plain = await context.newPage();
        await plain.goto(`/loja/${slug}`);
        const input = await openSearch(plain, "commerce");
        await input.fill(term);
        await Promise.all([plain.waitForURL(new RegExp(`[?&]q=${term}`)), input.press("Enter")]);
        await expect(plain.locator("#produtos").getByText(product.name, { exact: true }).first()).toBeVisible();
      } finally {
        await context.close();
      }
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
      await query("delete from public.product_inventory where product_id = $1", [product.productId]);
      await query("delete from public.products where id = $1", [product.productId]);
    }
  });
});
