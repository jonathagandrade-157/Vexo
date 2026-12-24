import { expect, test, type Page } from "@playwright/test";

import { localAuthAdmin } from "./local-auth-mail";
import { query, seedBuyerProduct, slug, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-222 ordem visual 3 (item 1) — página do produto do comprador: carrossel com
 * contador no celular, barra de compra que só aparece quando o botão sai da tela,
 * coluna de compra que acompanha a rolagem no computador, opção esgotada riscada,
 * blocos nativos de descrição e entrega, caminho e valor economizado só com
 * promoção real.
 */

// PNG sintético 1x1, enviado só ao storage local descartável.
const SYNTHETIC_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

async function addPhotos(tid: string, productId: string, count: number) {
  const admin = localAuthAdmin();
  for (let i = 0; i < count; i += 1) {
    const path = `${tid}/products/${productId}/e2e-foto-${i}.png`;
    const upload = await admin.storage.from("product-media").upload(path, SYNTHETIC_PNG, { contentType: "image/png", upsert: true });
    expect(upload.error).toBeNull();
    await query("insert into public.product_images(tenant_id, product_id, storage_path, sort_order) values ($1, $2, $3, $4)", [tid, productId, path, i]);
    if (i === 0) await query("update public.products set main_image = $2 where id = $1", [productId, path]);
  }
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test.describe("página do produto", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  test("celular: carrossel, caminho, economia real, blocos nativos e barra de compra", async ({ page }) => {
    const tid = await tenantId();
    const suffix = unique();
    const category = (
      await query("insert into public.categories(tenant_id, name, slug, status) values ($1, $2, $3, 'active') returning id, name, slug", [tid, "Categoria E2E " + suffix, "cat-e2e-" + suffix])
    ).rows[0] as { id: string; name: string; slug: string };
    const product = await seedBuyerProduct(10);
    await query("update public.products set category_id = $2, promotional_price = 90, description = $3 where id = $1", [
      product.productId,
      category.id,
      // Descrição longa: a página precisa rolar além do botão para a barra fazer sentido.
      Array.from({ length: 40 }, (_, i) => `Linha ${i + 1} da descrição sintética do produto.`).join("\n"),
    ]);
    await addPhotos(tid, product.productId, 3);
    const errors = watchErrors(page);
    try {
      for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
        await page.setViewportSize(size);
        await page.goto(`/loja/${slug}/produto/${product.productSlug}`);

        const crumbs = page.getByTestId("product-breadcrumb").getByRole("listitem");
        await expect(crumbs).toHaveText(["Início", category.name, product.name].map((t) => new RegExp(t)));
        await expect(page.getByTestId("product-breadcrumb").getByRole("link", { name: category.name })).toHaveAttribute(
          "href",
          `/loja/${slug}?categoria=${category.slug}#produtos`,
        );

        await expect(page.getByTestId("product-savings")).toHaveText("Economize R$ 30,00 (25%)");

        const carousel = page.getByTestId("product-carousel");
        await expect(carousel).toBeVisible();
        await expect(carousel.getByRole("listitem")).toHaveCount(3);
        const counter = page.getByTestId("product-carousel-counter");
        await expect(counter).toHaveText("1 / 3");
        await carousel.evaluate((n) => n.scrollTo({ left: n.clientWidth * 2 }));
        await expect(counter).toHaveText("3 / 3");

        // Descrição e entrega em blocos nativos que abrem e fecham.
        const description = page.getByTestId("product-description");
        await expect(description).toHaveAttribute("open", "");
        await description.locator("summary").click();
        await expect(description).not.toHaveAttribute("open", "");
        await description.locator("summary").click();

        // Barra: ausente com o botão principal na tela; aparece depois que ele sai por cima.
        const bar = page.getByTestId("product-buy-bar");
        await page.getByRole("button", { name: /adicionar ao carrinho/i }).scrollIntoViewIfNeeded();
        await expect(bar).toHaveCount(0);
        await page.evaluate(() => {
          const box = document.getElementById("comprar")!.getBoundingClientRect();
          window.scrollBy(0, box.bottom + 40);
        });
        await expect(bar).toBeVisible();
        await expect(bar).toContainText(product.name);
        await expect(bar).toContainText("R$ 90,00");
        const barBox = (await bar.boundingBox())!;
        expect(barBox.y + barBox.height).toBeLessThanOrEqual(size.height + 0.5);
        expect(Math.round(barBox.height)).toBeGreaterThanOrEqual(44);
        // Não cobre o fim da página: o corpo ganha recuo do tamanho da barra.
        const padding = await page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom));
        expect(padding).toBeGreaterThanOrEqual(barBox.height - 1);
        await noHorizontalScroll(page);
      }

      // A barra envia o mesmo formulário (quantidade do formulário principal).
      const bar = page.getByTestId("product-buy-bar");
      await bar.getByRole("button", { name: "Adicionar" }).click();
      await expect(bar).toContainText(/adicionado ao carrinho/i);
      await expect(page.getByRole("link", { name: /^Carrinho — 1 item/ })).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await query("update public.products set category_id = null where id = $1", [product.productId]);
      await query("delete from public.categories where id = $1", [category.id]);
    }
  });

  test("opção esgotada riscada e não selecionável; computador com coluna que acompanha a rolagem", async ({ page }) => {
    const tid = await tenantId();
    const product = await seedBuyerProduct(0, true); // variante "Preto" sem estoque
    const option = (await query("select id from public.product_options where product_id = $1", [product.productId])).rows[0].id as string;
    const branco = (await query("insert into public.product_option_values(tenant_id, product_option_id, value, position) values ($1, $2, 'Branco', 1) returning id", [tid, option]))
      .rows[0].id as string;
    const variant = (
      await query("insert into public.product_variants(tenant_id, product_id, sku, price, promotional_price, option_value_ids, is_active) values ($1, $2, $3, 120, null, array[$4]::uuid[], true) returning id", [
        tid,
        product.productId,
        "SKU-B-" + unique(),
        branco,
      ])
    ).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 5)", [tid, product.productId, variant]);
    await addPhotos(tid, product.productId, 1);

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/loja/${slug}/produto/${product.productSlug}`);
    const preto = page.getByRole("button", { name: "Preto (esgotado)" });
    await expect(preto).toBeDisabled();
    expect(await preto.evaluate((n) => getComputedStyle(n).textDecorationLine)).toContain("line-through");
    // Sem promoção real, sem "Economize" — nem antes nem depois de escolher.
    await expect(page.getByTestId("product-savings")).toHaveCount(0);
    await page.getByRole("button", { name: "Branco", exact: true }).click();
    await expect(page.getByTestId("product-savings")).toHaveCount(0);
    // Uma foto: sem carrossel nem contador.
    await expect(page.getByTestId("product-carousel-counter")).toHaveCount(0);
    // Quantidade ao lado do botão.
    const qty = (await page.getByLabel("Quantidade", { exact: true }).boundingBox())!;
    const add = (await page.getByRole("button", { name: /adicionar ao carrinho/i }).boundingBox())!;
    expect(Math.abs(qty.y + qty.height / 2 - (add.y + add.height / 2))).toBeLessThan(8);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`/loja/${slug}/produto/${product.productSlug}`);
    const column = page.getByTestId("product-purchase-column");
    expect(await column.evaluate((n) => getComputedStyle(n).position)).toBe("sticky");
    const header = (await page.locator("header").first().boundingBox())!;
    expect(parseFloat(await column.evaluate((n) => getComputedStyle(n).top))).toBeGreaterThanOrEqual(header.height);
    // No computador a barra do celular nunca aparece.
    await page.mouse.wheel(0, 2000);
    await page.waitForTimeout(300);
    await expect(page.getByTestId("product-buy-bar")).toHaveCount(0);
    await noHorizontalScroll(page);
  });

  test("mesma categoria: sem o atual e sem esgotados; a seção some se não houver", async ({ page }) => {
    const tid = await tenantId();
    const suffix = unique();
    const category = (await query("insert into public.categories(tenant_id, name, slug) values ($1, $2, $3) returning id", [tid, "Relacionados " + suffix, "rel-" + suffix]))
      .rows[0].id as string;
    const current = await seedBuyerProduct(5);
    const sibling = await seedBuyerProduct(5);
    const soldOut = await seedBuyerProduct(0);
    const other = await seedBuyerProduct(5); // sem categoria
    const ids = [current.productId, sibling.productId, soldOut.productId];
    try {
      await query("update public.products set category_id = $2 where id = any($1::uuid[])", [ids, category]);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto(`/loja/${slug}/produto/${current.productSlug}`);
      const related = page.getByTestId("product-related");
      await expect(related.getByRole("heading", { name: "Da mesma categoria" })).toBeVisible();
      await expect(related.getByTestId("storefront-card")).toHaveCount(1);
      await expect(related).toContainText(sibling.name);
      await expect(related).not.toContainText(soldOut.name);
      await expect(related).not.toContainText(current.name);
      await noHorizontalScroll(page);

      // Só esgotados ao lado: a seção some.
      await query("update public.product_inventory set stock_quantity = 0 where product_id = $1", [sibling.productId]);
      await page.reload();
      await expect(related).toHaveCount(0);
      // Produto sem categoria: sem seção.
      await page.goto(`/loja/${slug}/produto/${other.productSlug}`);
      await expect(page.getByTestId("product-related")).toHaveCount(0);
    } finally {
      await query("update public.products set category_id = null where id = any($1::uuid[])", [ids]);
      await query("delete from public.categories where id = $1", [category]);
    }
  });

  test("dados estruturados e imagem de compartilhamento com dados reais e JSON escapado", async ({ page }) => {
    const tid = await tenantId();
    const product = await seedBuyerProduct(4);
    const name = `Caneca </script><b id="injetado">x</b> ${unique()}`;
    await query("update public.products set name = $2, promotional_price = 99.9 where id = $1", [product.productId, name]);
    await addPhotos(tid, product.productId, 2);
    await page.goto(`/loja/${slug}/produto/${product.productSlug}`);

    // O nome com "</script>" não fecha a tag nem injeta HTML.
    await expect(page.locator("#injetado")).toHaveCount(0);
    const blocks = await page.locator('script[type="application/ld+json"]').allTextContents();
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).not.toContain("</script>");
    const [data, crumbs] = JSON.parse(blocks[0]!) as [Record<string, any>, Record<string, any>];
    expect(data).toMatchObject({
      "@type": "Product",
      name,
      offers: { "@type": "Offer", price: "99.90", priceCurrency: "BRL", availability: "https://schema.org/InStock" },
    });
    expect(data.image).toHaveLength(2);
    expect(data).not.toHaveProperty("aggregateRating");
    expect(crumbs["@type"]).toBe("BreadcrumbList");
    expect(crumbs.itemListElement.map((i: { name: string }) => i.name)).toEqual(["Início", name]);

    const ogImage = await page.locator('meta[property="og:image"]').first().getAttribute("content");
    expect(ogImage).toContain(`/products/${product.productId}/e2e-foto-0.png`);
    await expect(page).toHaveTitle(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    // Esgotado: o estoque real chega aos dados estruturados.
    await query("update public.product_inventory set stock_quantity = 0 where product_id = $1", [product.productId]);
    await page.reload();
    const after = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent())!) as [Record<string, any>];
    expect(after[0].offers.availability).toBe("https://schema.org/OutOfStock");
  });

  test("cada modelo com sua disposição: miniaturas, foto grande centralizada, carrossel, foto larga e fotos lado a lado", async ({ page }) => {
    const errors = watchErrors(page);
    const tid = await tenantId();
    const many = await seedBuyerProduct(5);
    const single = await seedBuyerProduct(5);
    await query("update public.products set description = $2 where id = $1", [many.productId, "Texto da descrição sintética."]);
    await addPhotos(tid, many.productId, 3);
    await addPhotos(tid, single.productId, 1);
    const original = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    const gallery = page.getByTestId("product-gallery");
    try {
      for (const template of ["commerce", "premium", "minimal", "editorial", "fashion"] as const) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);

        // Celular: carrossel com contador em todos.
        for (const width of [360, 390]) {
          await page.setViewportSize({ width, height: 800 });
          await page.goto(`/loja/${slug}/produto/${many.productSlug}`);
          await expect(page.getByTestId("product-carousel-counter").filter({ visible: true })).toHaveText("1 / 3");
          await noHorizontalScroll(page);
        }

        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(`/loja/${slug}/produto/${many.productSlug}`);
        const galleryBox = (await gallery.boundingBox())!;
        const column = (await page.getByTestId("product-purchase-column").boundingBox())!;
        if (template === "commerce" || template === "premium") {
          const thumbs = (await page.getByTestId("product-gallery-thumbs").boundingBox())!;
          expect(thumbs.y, template).toBeGreaterThan(galleryBox.y + 100);
          await expect(page.getByRole("button", { name: "Ver imagem 2 de 3" })).toBeVisible();
        }
        if (template === "premium") {
          expect(galleryBox.width, "premium: foto maior que a coluna").toBeGreaterThan(column.width * 1.3);
          expect(await page.locator("main h1").evaluate((el) => getComputedStyle(el).textAlign)).toBe("center");
        }
        if (template === "minimal") {
          const counter = page.getByTestId("product-carousel-counter").filter({ visible: true });
          await expect(counter).toHaveText("1 / 3");
          await expect(page.getByRole("button", { name: "Foto anterior" })).toBeDisabled();
          await page.getByRole("button", { name: "Próxima foto" }).click();
          await expect(counter).toHaveText("2 / 3");
        }
        if (template === "editorial") {
          expect(galleryBox.width, "editorial: coluna da foto mais larga").toBeGreaterThan(column.width * 1.3);
          const photo = (await gallery.locator("img").filter({ visible: true }).first().boundingBox())!;
          expect(photo.width, "editorial: foto em paisagem").toBeGreaterThan(photo.height * 1.2);
          const desc = (await page.getByTestId("product-description").boundingBox())!;
          expect(desc.y, "editorial: descrição abaixo").toBeGreaterThan(galleryBox.y + galleryBox.height - 1);
          expect(desc.width, "editorial: descrição na largura toda").toBeGreaterThan(galleryBox.width + column.width);
          expect(await page.getByTestId("product-description").locator("p").evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(20);
          // A foto larga não empurra preço nem botão para fora da primeira tela.
          const buy = (await page.getByRole("button", { name: /adicionar ao carrinho/i }).boundingBox())!;
          expect(buy.y + buy.height, "editorial: botão na primeira tela a 1280x900").toBeLessThanOrEqual(900);
        }
        if (template === "fashion") {
          const photos = page.getByTestId("product-gallery-pair").locator("> div");
          const a = (await photos.nth(0).boundingBox())!;
          const b = (await photos.nth(1).boundingBox())!;
          expect(Math.abs(a.y - b.y), "fashion: duas fotos lado a lado").toBeLessThanOrEqual(1);
          expect(b.x).toBeGreaterThan(a.x + a.width - 1);
        }
        await noHorizontalScroll(page);

        // Uma foto só ocupa a largura da sua célula.
        await page.goto(`/loja/${slug}/produto/${single.productSlug}`);
        const one = (await gallery.boundingBox())!;
        const cell = (await gallery.locator("xpath=..").boundingBox())!;
        expect(Math.abs(one.width - cell.width), `${template}: uma foto na largura`).toBeLessThanOrEqual(1);
        await expect(page.getByTestId("product-carousel-counter")).toHaveCount(0);
      }
      expect(errors).toEqual([]);
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, original]);
    }
  });

  test("sem JavaScript: fotos deslizam, blocos abrem e fecham e o caminho funciona", async ({ browser }) => {
    const tid = await tenantId();
    const product = await seedBuyerProduct(5);
    await query("update public.products set description = 'Descrição sem JS.' where id = $1", [product.productId]);
    await addPhotos(tid, product.productId, 2);
    const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 } });
    try {
      const page = await context.newPage();
      await page.goto(`/loja/${slug}/produto/${product.productSlug}`);
      await expect(page.getByTestId("product-carousel").getByRole("listitem")).toHaveCount(2);
      const description = page.getByTestId("product-description");
      await description.locator("summary").click();
      await expect(description).not.toHaveAttribute("open", "");
      await page.getByTestId("product-breadcrumb").getByRole("link", { name: "Início" }).click();
      await expect(page).toHaveURL(new RegExp(`/loja/${slug}$`));
    } finally {
      await context.close();
    }
  });
});
