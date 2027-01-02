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

  test("troca de categoria nos resultados, âncora abaixo do cabeçalho e parâmetros repetidos na URL", async ({ page }) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const [first, second] = (
      await query(
        "insert into public.categories(tenant_id, name, slug, status) values ($1, 'Troca A ' || $2, 'troca-a-' || $2, 'active'), ($1, 'Troca B ' || $2, 'troca-b-' || $2, 'active') returning id, slug, name",
        [tid, s],
      )
    ).rows as { id: string; slug: string; name: string }[];
    const a = await seedBuyerProduct(5);
    const b = await seedBuyerProduct(5);
    await query("update public.products set name = $2, category_id = $3 where id = $1", [a.productId, `Bule ${s}`, first!.id]);
    await query("update public.products set name = $2, category_id = $3 where id = $1", [b.productId, `Xícara ${s}`, second!.id]);
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0] as { storefront_template: string };
    try {
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const width of [360, 1280]) {
          const label = `${template} ${width}`;
          await page.setViewportSize({ width, height: 800 });
          await page.goto(`/loja/${slug}?categoria=${first!.slug}`);
          const row = page.getByTestId("results-categories");
          await expect(row.getByRole("link", { name: first!.name })).toHaveAttribute("aria-current", "page");
          await expect(row.locator("[aria-current]")).toHaveCount(1);
          for (const link of await row.getByRole("link").all()) expect((await link.boundingBox())!.height, `${label}: 44 px`).toBeGreaterThanOrEqual(44);
          await noHorizontalScroll(page);
          await Promise.all([page.waitForURL(new RegExp(`categoria=${second!.slug}`)), row.getByRole("link", { name: second!.name }).click()]);
          await expect(page.getByTestId("storefront-results").getByRole("heading", { level: 1 })).toHaveText(second!.name);
          await expect(page.getByTestId("results-categories").getByRole("link", { name: second!.name })).toHaveAttribute("aria-current", "page");

          // Ordenar e paginar levam a #produtos: o título fica visível, abaixo do cabeçalho fixo.
          await page.goto(`/loja/${slug}?todos=1&ordem=nome#produtos`);
          await expect(page.getByTestId("results-categories").getByRole("link", { name: "Todos" })).toHaveAttribute("aria-current", "page");
          const header = (await page.locator("header").first().boundingBox())!;
          const title = (await page.locator("#resultados-titulo").boundingBox())!;
          expect(title.y, `${label}: título abaixo do cabeçalho`).toBeGreaterThanOrEqual(header.y + header.height);
        }
      }

      // Parâmetros repetidos chegam como lista: a página usa o primeiro, sem erro.
      for (const url of [
        `/loja/${slug}?q=${encodeURIComponent(`Bule ${s}`)}&q=outro`,
        `/loja/${slug}?categoria=${first!.slug}&categoria=${second!.slug}`,
        `/loja/${slug}?todos=1&ordem=nome&ordem=menor-preco&pagina=1&pagina=2`,
      ]) {
        const response = await page.goto(url);
        expect(response!.status(), url).toBe(200);
        await expect(page.getByTestId("storefront-results").getByRole("heading", { level: 1 }), url).toBeVisible();
      }
      await page.goto(`/loja/${slug}?categoria=${first!.slug}&categoria=${second!.slug}`);
      await expect(page.getByTestId("storefront-results").getByRole("heading", { level: 1 })).toHaveText(first!.name);
      expect(errors).toEqual([]);
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before.storefront_template]);
      await query("update public.products set category_id = null where id = any($1::uuid[])", [[a.productId, b.productId]]);
      await query("delete from public.categories where id = any($1::uuid[])", [[first!.id, second!.id]]);
    }
  });

  test("busca sem acento nem caixa: 'ceramica' e 'CERÂMICA' acham 'Cerâmica', 'tenis' acha 'Tênis'", async ({ page }) => {
    const errors = watchErrors(page);
    const s = unique();
    const vase = await seedBuyerProduct(5);
    const shoe = await seedBuyerProduct(5);
    await query("update public.products set name = $2 where id = $1", [vase.productId, `Cerâmica Azul ${s}`]);
    await query("update public.products set name = $2 where id = $1", [shoe.productId, `Tênis de Corrida ${s}`]);
    for (const [term, name] of [
      [`ceramica azul ${s}`, `Cerâmica Azul ${s}`],
      [`CERÂMICA AZUL ${s}`, `Cerâmica Azul ${s}`],
      // Acento digitado separado (e + ◌̂, NFD), como em texto colado do macOS.
      [`cera\u0302mica azul ${s}`, `Cerâmica Azul ${s}`],
      [`tenis de corrida ${s}`, `Tênis de Corrida ${s}`],
    ] as const) {
      await page.goto(`/loja/${slug}?q=${encodeURIComponent(term)}`);
      await expect(page.getByTestId("storefront-card"), term).toHaveCount(1);
      await expect(page.getByTestId("storefront-card").getByRole("heading", { name }), term).toBeVisible();
      // O termo buscado fica como a pessoa digitou.
      await expect(page.getByTestId("storefront-results").getByRole("heading", { level: 1 })).toHaveText(`Resultados para "${term}"`);
    }
    expect(errors).toEqual([]);
  });

  test("com uma categoria só, nada de fileira de categorias", async ({ page }) => {
    const tid = await tenantId();
    const active = (await query("select count(*)::int n from public.categories c where c.tenant_id = $1 and c.status = 'active' and exists (select 1 from public.products p where p.category_id = c.id and p.status = 'active')", [tid])).rows[0].n as number;
    test.skip(active > 1, "a loja de teste já tem mais de uma categoria com produtos");
    await page.goto(`/loja/${slug}?todos=1`);
    await expect(page.getByTestId("results-categories")).toHaveCount(0);
  });
});
