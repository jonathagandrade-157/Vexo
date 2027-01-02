import { expect, test, type Page } from "@playwright/test";

import { addBuyerProduct, query, seedBuyerProduct, slug, tenantId } from "./local-commerce";

// Sem o Supabase local descartável, estes casos não têm banco: o job `e2e` os pula e o `supabase-http` os roda.
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

/**
 * JON-222 ordem visual 2 (A) — sem banner, o hero tem só nome, descrição e botão e
 * não reserva altura vazia; com banner, a imagem mantém a presença.
 */
const TEMPLATES = ["fashion", "editorial", "premium", "minimal", "commerce"] as const;

function shell(page: Page) {
  return page.locator("[data-storefront-template]");
}

/** Borda inferior do cabeçalho fixo da loja, no topo da página. */
async function headerBottom(page: Page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = (await shell(page).locator("header").first().boundingBox())!;
  return box.y + box.height;
}

/** boundingBox, não toBeVisible: um elemento coberto pelo cabeçalho fixo continua "visível". */
async function expectBelowHeader(page: Page, target: ReturnType<Page["locator"]>, label: string) {
  const bottom = await headerBottom(page);
  const box = (await target.boundingBox())!;
  expect(box.y, `${label}: começa abaixo do cabeçalho (${bottom.toFixed(0)} px)`).toBeGreaterThanOrEqual(bottom - 0.5);
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test.describe("hero da vitrine", () => {
  // Um único perfil basta: o teste controla as próprias larguras.
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  test("sem banner: vitrine na primeira tela em 360, 390 e 1280; com banner: hero com presença", async ({ page }) => {
    const tid = await tenantId();
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    const categories = (await query("select id from public.categories where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
    const banners = (await query("select id from public.storefront_banners where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
    let bannerId: string | null = null;
    await seedBuyerProduct(5);
    try {
      await query("update public.categories set status = 'inactive' where id = any($1::uuid[])", [categories]);
      await query("update public.storefront_banners set status = 'inactive' where id = any($1::uuid[])", [banners]);

      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
          await page.setViewportSize(size);
          await page.goto("/loja/" + slug);
          await expect(shell(page)).toHaveAttribute("data-storefront-template", template);
          const card = shell(page).locator("#produtos").getByTestId("storefront-card").first();
          const media = (await card.getByTestId("storefront-card-media").boundingBox())!;
          const price = (await card.getByTestId("storefront-card-price").boundingBox())!;
          // JON-222 visual 3: duas colunas no celular em todos os modelos (o commerce deixou de ser exceção).
          expect(media.y + media.height, `${template} ${size.width}px: foto inteira`).toBeLessThanOrEqual(size.height);
          expect(price.y + price.height, `${template} ${size.width}px: preço inteiro`).toBeLessThanOrEqual(size.height);
          await noHorizontalScroll(page);
        }

        await page.setViewportSize({ width: 1280, height: 720 });
        await page.goto("/loja/" + slug);
        const medias = shell(page).locator("#produtos").getByTestId("storefront-card-media");
        const first = (await medias.first().boundingBox())!;
        const count = await medias.count();
        for (let i = 0; i < count; i += 1) {
          const box = (await medias.nth(i).boundingBox())!;
          if (Math.abs(box.y - first.y) > 1) break; // só a primeira fileira
          const visible = Math.min(box.y + box.height, 720) - box.y;
          expect(visible, `${template} 1280x720: foto ${i + 1} da primeira fileira`).toBeGreaterThanOrEqual(box.height / 2);
        }
        await noHorizontalScroll(page);
      }

      // Com banner, os modelos com imagem de fundo mantêm a altura e o texto sobre a camada escura.
      bannerId = (
        await query("insert into public.storefront_banners (tenant_id, image_path, title, status) values ($1, $2, 'Banner E2E hero', 'active') returning id", [
          tid,
          `${tid}/banners/e2e-hero.jpg`,
        ])
      ).rows[0].id as string;
      for (const [template, minHeight] of [["commerce", 420], ["fashion", 460], ["editorial", 440], ["premium", 480]] as const) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const size of [{ width: 360, height: 800 }, { width: 1280, height: 720 }]) {
          await page.setViewportSize(size);
          await page.goto("/loja/" + slug);
          const hero = shell(page).getByTestId("storefront-hero");
          expect((await hero.boundingBox())!.height, `${template} com banner ${size.width}px`).toBeGreaterThanOrEqual(minHeight);
          await expect(hero.getByRole("heading", { level: 1 })).toBeVisible();
        }
      }
    } finally {
      if (bannerId) await query("delete from public.storefront_banners where id = $1", [bannerId]);
      await query("update public.categories set status = 'active' where id = any($1::uuid[])", [categories]);
      await query("update public.storefront_banners set status = 'active' where id = any($1::uuid[])", [banners]);
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
    }
  });

  test("o cabeçalho não cobre o título nem o botão do hero, nem o primeiro título das páginas do Premium", async ({ page }) => {
    const tid = await tenantId();
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    const name = (await query("select name from public.tenants where id = $1", [tid])).rows[0].name as string;
    const banners = (await query("select id from public.storefront_banners where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
    const product = await seedBuyerProduct(5);
    try {
      await query("update public.storefront_banners set status = 'inactive' where id = any($1::uuid[])", [banners]);
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 720 }]) {
          await page.setViewportSize(size);
          await page.goto("/loja/" + slug);
          await expect(shell(page)).toHaveAttribute("data-storefront-template", template);
          const hero = shell(page).getByTestId("storefront-hero");
          await expectBelowHeader(page, hero.getByRole("heading", { level: 1 }), `${template} ${size.width}px: título do hero`);
          await expectBelowHeader(page, hero.getByRole("link").first(), `${template} ${size.width}px: botão do hero`);
        }
      }

      await query("update public.tenants set storefront_template = 'premium' where id = $1", [tid]);
      // Premium no celular: uma linha, nome longo truncado, menu e carrinho com alvo de 44 px.
      await query("update public.tenants set name = $2 where id = $1", [tid, "Ateliê de Moda Sustentável e Acessórios Exclusivos " + name]);
      for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(size);
        await page.goto("/loja/" + slug);
        const header = shell(page).locator("header").first();
        const headerBox = (await header.boundingBox())!;
        expect(headerBox.height, `premium ${size.width}px: cabeçalho em uma linha`).toBeLessThanOrEqual(80);
        const logo = header.getByRole("link").first();
        expect(await logo.evaluate((n) => n.scrollWidth > n.clientWidth), `premium ${size.width}px: nome longo truncado`).toBe(true);
        for (const target of [header.getByRole("button", { name: "Abrir menu" }), header.getByRole("link", { name: /^Carrinho/ })]) {
          const box = (await target.boundingBox())!;
          expect(Math.min(box.width, box.height), `premium ${size.width}px: alvo de toque`).toBeGreaterThanOrEqual(44);
          expect(box.y + box.height, `premium ${size.width}px: na mesma linha`).toBeLessThanOrEqual(headerBox.y + headerBox.height);
        }
        await expectBelowHeader(page, shell(page).getByTestId("storefront-hero").getByRole("heading", { level: 1 }), `premium nome longo ${size.width}px`);
        await noHorizontalScroll(page);
      }
      await query("update public.tenants set name = $2 where id = $1", [tid, name]);
      await addBuyerProduct(page, product.productSlug);
      for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 1280, height: 720 }]) {
        await page.setViewportSize(size);
        for (const [name, path] of [["produto", `/produto/${product.productSlug}`], ["carrinho", "/carrinho"], ["checkout", "/checkout"]] as const) {
          await page.goto(`/loja/${slug}${path}`);
          await expectBelowHeader(page, shell(page).locator("main h1").first(), `premium ${name} ${size.width}px: primeiro título`);
        }
      }
    } finally {
      await query("update public.storefront_banners set status = 'active' where id = any($1::uuid[])", [banners]);
      await query("update public.tenants set storefront_template = $2, name = $3 where id = $1", [tid, before, name]);
    }
  });

  test("textos ao comprador em português nas faixas de oferta", async ({ page }) => {
    const tid = await tenantId();
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    // Um produto em oferta faz cada modelo mostrar a sua faixa de ofertas.
    const promo = await seedBuyerProduct(3);
    await query("update public.products set promotional_price = 99 where id = $1", [promo.productId]);
    try {
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        await page.goto("/loja/" + slug);
        await expect(shell(page)).toHaveAttribute("data-storefront-template", template);
        await expect(shell(page).locator("#promocoes")).toBeVisible();
        await expect(shell(page)).not.toContainText(/\bSale\b|\bSeason\b/);
      }
      await page.goto(`/loja/${slug}/checkout`);
      await expect(page).not.toHaveTitle(/Checkout/);
    } finally {
      await query("update public.products set promotional_price = null where id = $1", [promo.productId]);
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
    }
  });
});
