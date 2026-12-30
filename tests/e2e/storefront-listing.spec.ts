import { expect, test, type Page } from "@playwright/test";

import { query, seedBuyerProduct, slug, tenantId, unique, watchErrors } from "./local-commerce";

// Sem o Supabase local descartável, estes casos não têm banco: o job `e2e` os pula e o `supabase-http` os roda.
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

/**
 * JON-222 ordem visual 3 (item 4) — lista da vitrine: duas colunas no celular
 * nos 5 modelos (o commerce inclusive), total de itens e ordenação pela
 * querystring, com e sem JavaScript, mantendo a categoria escolhida.
 */

const TEMPLATES = ["commerce", "premium", "minimal", "editorial", "fashion"] as const;

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

async function seedCategory() {
  const tid = await tenantId();
  const suffix = unique();
  const category = (
    await query("insert into public.categories(tenant_id, name, slug, status) values ($1, $2, $3, 'active') returning id, slug", [tid, "Lista " + suffix, "lista-" + suffix])
  ).rows[0] as { id: string; slug: string };
  // Criados nesta ordem: "recentes" mostra C, B, A.
  const a = await seedBuyerProduct(5);
  const b = await seedBuyerProduct(5);
  const c = await seedBuyerProduct(5);
  await query("update public.products set name = $2, price = 80, promotional_price = null, category_id = $3 where id = $1", [a.productId, `Abacate ${suffix}`, category.id]);
  await query("update public.products set name = $2, price = 100, promotional_price = 30, category_id = $3 where id = $1", [b.productId, `Bule ${suffix}`, category.id]);
  await query("update public.products set name = $2, price = 50, promotional_price = null, category_id = $3 where id = $1", [c.productId, `Caneca ${suffix}`, category.id]);
  return { tid, category, ids: [a.productId, b.productId, c.productId], names: { a: `Abacate ${suffix}`, b: `Bule ${suffix}`, c: `Caneca ${suffix}` } };
}

async function cleanup(tid: string, categoryId: string, ids: string[]) {
  await query("update public.products set category_id = null where id = any($1::uuid[])", [ids]);
  await query("delete from public.categories where id = $1 and tenant_id = $2", [categoryId, tid]);
}

const cardNames = (page: Page) => page.locator("#produtos").getByTestId("storefront-card").locator("h3").allTextContents();

test.describe("lista da vitrine", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  test("duas colunas no celular nos 5 modelos, com total e ordenação", async ({ page }) => {
    const errors = watchErrors(page);
    const { tid, category, ids, names } = await seedCategory();
    const original = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    try {
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const width of [360, 390]) {
          await page.setViewportSize({ width, height: 800 });
          await page.goto(`/loja/${slug}?categoria=${category.slug}`);
          const cards = page.locator("#produtos").getByTestId("storefront-card");
          await expect(cards).toHaveCount(3);
          const first = (await cards.nth(0).boundingBox())!;
          const second = (await cards.nth(1).boundingBox())!;
          expect(Math.abs(first.y - second.y), `${template} ${width}px: dois cards na mesma fileira`).toBeLessThanOrEqual(1);
          expect(second.x, `${template} ${width}px`).toBeGreaterThan(first.x + first.width - 1);
          await expect(page.getByTestId("listing-count")).toHaveText("3 produtos");
          await noHorizontalScroll(page);
        }
        expect(await cardNames(page), template).toEqual([names.c, names.b, names.a]);
      }

      // Ordenar com JavaScript: escolher já recarrega, mantendo a categoria.
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(`/loja/${slug}?categoria=${category.slug}`);
      await Promise.all([page.waitForURL(/ordem=menor-preco/, { waitUntil: "load" }), page.getByLabel("Ordenar por").selectOption("menor-preco")]);
      expect(new URL(page.url()).searchParams.get("categoria")).toBe(category.slug);
      expect(await cardNames(page)).toEqual([names.b, names.c, names.a]); // 30 (promoção), 50, 80
      await expect(page.getByLabel("Ordenar por")).toHaveValue("menor-preco");
      await Promise.all([page.waitForURL(/ordem=nome/, { waitUntil: "load" }), page.getByLabel("Ordenar por").selectOption("nome")]);
      expect(await cardNames(page)).toEqual([names.a, names.b, names.c]);
      await page.goto(`/loja/${slug}?categoria=${category.slug}&ordem=maior-preco`);
      expect(await cardNames(page)).toEqual([names.a, names.c, names.b]);
      // Valor inválido cai em "mais recentes".
      await page.goto(`/loja/${slug}?categoria=${category.slug}&ordem=xyz`);
      expect(await cardNames(page)).toEqual([names.c, names.b, names.a]);
      expect(errors).toEqual([]);
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, original]);
      await cleanup(tid, category.id, ids);
    }
  });

  test("sem JavaScript: o botão Ordenar envia e mantém a categoria", async ({ browser }) => {
    const { tid, category, ids, names } = await seedCategory();
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 } });
    const page = await context.newPage();
    try {
      await page.goto(`/loja/${slug}?categoria=${category.slug}`);
      await expect(page.getByTestId("listing-count")).toHaveText("3 produtos");
      await page.getByLabel("Ordenar por").selectOption("menor-preco");
      await Promise.all([page.waitForURL(/ordem=menor-preco/, { waitUntil: "load" }), page.getByRole("button", { name: "Ordenar" }).click()]);
      expect(await cardNames(page)).toEqual([names.b, names.c, names.a]);
    } finally {
      await context.close();
      await cleanup(tid, category.id, ids);
    }
  });
});
