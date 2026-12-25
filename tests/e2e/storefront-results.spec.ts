import { expect, test, type Page } from "@playwright/test";

import { query, seedBuyerProduct, slug, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-222 visual 4 — com busca ou categoria, a página mostra só os resultados (nos 8 modelos)
 * logo abaixo do cabeçalho, nos 5 modelos: sem destaque, banner nem ofertas
 * (um produto em promoção fora da busca não pode aparecer). Título com o que
 * está sendo visto e um jeito de limpar; sem resultado, mensagem e "Veja
 * também" numa seção separada. Sem filtro, a página inicial não muda.
 */

const TEMPLATES = ["commerce", "premium", "minimal", "editorial", "fashion", "mercado", "tecnologia", "beleza"] as const;

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test.describe("resultados de busca e categoria", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  test("5 modelos: só resultados, sem ofertas fora da busca, com título, limpar e Veja também", async ({ page }) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const category = (
      await query("insert into public.categories(tenant_id, name, slug, status) values ($1, $2, $3, 'active') returning id, slug, name", [tid, "Resultados " + s, "resultados-" + s])
    ).rows[0] as { id: string; slug: string; name: string };
    const hit = await seedBuyerProduct(5);
    const offer = await seedBuyerProduct(5);
    const hitName = `Chaleira ${s}`;
    const offerName = `Oferta fora da busca ${s}`;
    await query("update public.products set name = $2, category_id = $3, promotional_price = null where id = $1", [hit.productId, hitName, category.id]);
    await query("update public.products set name = $2, price = 100, promotional_price = 60 where id = $1", [offer.productId, offerName]);
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0] as { storefront_template: string };

    try {
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: 800 });

          // Busca: resultados logo abaixo do cabeçalho; nada de destaque, banner ou ofertas.
          await page.goto(`/loja/${slug}?q=${encodeURIComponent(hitName)}`);
          const results = page.getByTestId("storefront-results");
          await expect(results.getByRole("heading", { level: 1 })).toHaveText(`Resultados para "${hitName}"`);
          await expect(page.getByTestId("storefront-hero")).toHaveCount(0);
          await expect(page.locator("#promocoes")).toHaveCount(0);
          await expect(page.getByText(offerName)).toHaveCount(0);
          await expect(page.getByTestId("storefront-card")).toHaveCount(1);
          await expect(page.getByTestId("storefront-card").getByRole("heading", { name: hitName })).toBeVisible();
          const header = (await page.locator("header").first().boundingBox())!;
          const title = (await results.getByRole("heading", { level: 1 }).boundingBox())!;
          expect(title.y - (header.y + header.height), `${template} ${width}: título logo abaixo do cabeçalho`).toBeLessThan(64);
          await noHorizontalScroll(page);

          // Categoria: título com o nome, a oferta fora dela também não aparece.
          await page.goto(`/loja/${slug}?categoria=${category.slug}`);
          await expect(results.getByRole("heading", { level: 1 })).toHaveText(category.name);
          await expect(page.getByText(offerName)).toHaveCount(0);
          await expect(page.getByTestId("storefront-hero")).toHaveCount(0);

          // Sem resultado: mensagem, limpar e sugestões numa seção à parte.
          await page.goto(`/loja/${slug}?q=nada-${s}`);
          await expect(page.getByTestId("storefront-results-empty")).toHaveText(`Nenhum produto encontrado para "nada-${s}".`);
          const suggestions = page.getByTestId("storefront-suggestions");
          await expect(suggestions.getByRole("heading", { name: "Veja também" })).toBeVisible();
          await expect(suggestions.getByTestId("storefront-card").first()).toBeVisible();
          await expect(page.locator("#produtos").getByTestId("storefront-card")).toHaveCount(0);
        }

        // Limpar busca volta à página inicial de sempre (com destaque).
        await page.goto(`/loja/${slug}?q=${encodeURIComponent(hitName)}`);
        await Promise.all([page.waitForURL(new RegExp(`/loja/${slug}$`), { waitUntil: "load" }), page.getByRole("link", { name: "Limpar busca" }).click()]);
        await expect(page.getByTestId("storefront-hero")).toBeVisible();
        await expect(page.getByTestId("storefront-results")).toHaveCount(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before.storefront_template]);
      // A oferta aparece na página inicial de todos os modelos: tirar para não contaminar outros testes.
      await query("update public.products set promotional_price = null, category_id = null where id = any($1::uuid[])", [[hit.productId, offer.productId]]);
      await query("delete from public.categories where id = $1 and tenant_id = $2", [category.id, tid]);
    }
  });
});
