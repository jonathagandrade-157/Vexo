import { expect, test, type Locator, type Page } from "@playwright/test";

import { localAuthAdmin } from "./local-auth-mail";
import { query, seedBuyerProduct, slug, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-222 visual 4 item A — os 3 modelos novos têm estrutura própria:
 * Mercado (categorias sempre à mão, card compacto com quantidade),
 * Tecnologia (card horizontal no celular, grade densa no computador, preço e
 * disponibilidade em destaque) e Beleza (cada categoria é uma coleção com
 * foto real e fileira que desliza). A 360, 390 e 1280: sem rolagem lateral,
 * alvos de 44 px e contraste AA nos textos principais.
 */

const SYNTHETIC_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const WIDTHS = [360, 390, 1280] as const;
/** Pior caso para texto sobre a capa: foto branca. */
const WHITE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64");

async function addPhoto(tid: string, productId: string, png = SYNTHETIC_PNG) {
  const path = `${tid}/products/${productId}/e2e-novo-modelo.png`;
  const upload = await localAuthAdmin().storage.from("product-media").upload(path, png, { contentType: "image/png", upsert: true });
  expect(upload.error).toBeNull();
  await query("update public.products set main_image = $2 where id = $1", [productId, path]);
}

async function noHorizontalScroll(page: Page, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${label}: rolagem lateral`).toBeLessThanOrEqual(0);
}

/** Contraste do texto contra o fundo real: camadas translúcidas (ex. cor de apoio a 10%) compostas até um fundo opaco. */
async function contrastOf(locator: Locator) {
  return locator.evaluate((el) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const rgba = (css: string): [number, number, number, number] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const layers: [number, number, number, number][] = [];
    for (let node: Element | null = el; node; node = node.parentElement) {
      const c = rgba(getComputedStyle(node).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    let bg: [number, number, number] = [255, 255, 255];
    for (const [r, g, b, a] of layers.reverse()) bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
    const [fr, fg, fb, fa] = rgba(getComputedStyle(el).color);
    const fgc = [fr * fa + bg[0] * (1 - fa), fg * fa + bg[1] * (1 - fa), fb * fa + bg[2] * (1 - fa)];
    const lum = (c: number[]) => {
      const l = c.map((x) => {
        const v = x / 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
    };
    const [hi, lo] = [lum(fgc), lum(bg)].sort((a, b) => b - a);
    return (hi! + 0.05) / (lo! + 0.05);
  });
}

/** Todo alvo visível (link, botão, campo) dentro das seções tem pelo menos 44 px de altura. */
async function targetsAtLeast44(page: Page, selector: string, label: string) {
  const small = await page.locator(selector).evaluateAll((roots) =>
    roots.flatMap((root) =>
      [...root.querySelectorAll("a, button, select, input:not([type=hidden])")]
        .filter((n) => (n as HTMLElement).checkVisibility?.() !== false && n.getBoundingClientRect().width > 0)
        .filter((n) => n.getBoundingClientRect().height < 44)
        .map((n) => `${n.tagName} "${(n.textContent || n.getAttribute("aria-label") || "").trim().slice(0, 40)}" ${Math.round(n.getBoundingClientRect().height)}px`),
    ),
  );
  expect(small, `${label}: alvos menores que 44 px`).toEqual([]);
}

test.describe("modelos novos da vitrine", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  test("Mercado, Tecnologia e Beleza: estrutura própria, 360/390/1280, 44 px e contraste AA", async ({ page }) => {
    test.setTimeout(240000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const cat = (
      await query("insert into public.categories(tenant_id, name, slug, status) values ($1, $2, $3, 'active') returning id, slug, name", [tid, "Cuidados " + s, "cuidados-" + s])
    ).rows[0] as { id: string; slug: string; name: string };
    const withPhoto = await seedBuyerProduct(5);
    const offer = await seedBuyerProduct(5);
    const soldOut = await seedBuyerProduct(0);
    const names = { withPhoto: `Sérum Facial ${s}`, offer: `Hidratante ${s}`, soldOut: `Máscara Capilar ${s}` };
    await query("update public.products set name = $2, category_id = $3, price = 120, promotional_price = null where id = $1", [withPhoto.productId, names.withPhoto, cat.id]);
    await query("update public.products set name = $2, category_id = $3, price = 120, promotional_price = 90 where id = $1", [offer.productId, names.offer, cat.id]);
    await query("update public.products set name = $2, category_id = $3 where id = $1", [soldOut.productId, names.soldOut, cat.id]);
    await addPhoto(tid, withPhoto.productId, WHITE_PNG);
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0] as { storefront_template: string };
    const ids = [withPhoto.productId, offer.productId, soldOut.productId];

    try {
      for (const template of ["mercado", "tecnologia", "beleza"] as const) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const width of WIDTHS) {
          const label = `${template} ${width}`;
          await page.setViewportSize({ width, height: 800 });
          await page.goto(`/loja/${slug}`);
          await expect(page.getByTestId("storefront-hero").getByRole("heading", { level: 1 })).toBeVisible();
          await expect(page.locator("#produtos")).toBeAttached();
          const card = page.getByTestId("storefront-card").filter({ hasText: names.withPhoto }).first();
          await card.scrollIntoViewIfNeeded();
          await expect(card).toBeVisible();
          await noHorizontalScroll(page, label);
          await targetsAtLeast44(page, "#categorias, #produtos, #promocoes", label);

          for (const [what, locator] of [
            ["nome da loja", page.getByTestId("storefront-hero").getByRole("heading", { level: 1 })],
            ["nome do produto", card.getByRole("heading", { name: names.withPhoto })],
            ["preço", card.getByTestId("storefront-card-price").locator("span").first()],
          ] as const) {
            expect(await contrastOf(locator), `${label}: contraste de ${what}`).toBeGreaterThanOrEqual(4.5);
          }

          if (template === "mercado") {
            // Categorias à mão: no computador, coluna ao lado da lista; no celular, fileira acima.
            const nav = (await page.locator("#categorias").boundingBox())!;
            const list = (await page.locator("#produtos").boundingBox())!;
            if (width === 1280) expect(nav.x + nav.width, label).toBeLessThanOrEqual(list.x);
            else expect(nav.y + nav.height, label).toBeLessThanOrEqual(list.y);
            await expect(page.getByTestId("storefront-card").filter({ hasText: names.offer }).first().getByText("Oferta")).toBeVisible();
            if (width < 1280) {
              // Fileira de ofertas: o primeiro card começa na margem (antes encostava na borda).
              const offers = page.locator("#promocoes ul").first();
              await offers.evaluate((n) => n.scrollTo({ left: 0 }));
              const heading = (await page.locator("#mercado-ofertas").boundingBox())!;
              expect(Math.round((await offers.locator("li").first().boundingBox())!.x), `${label}: ofertas na margem`).toBe(Math.round(heading.x));
            }
          }

          if (template === "tecnologia") {
            const media = (await card.getByTestId("storefront-card-media").boundingBox())!;
            const name = (await card.getByRole("heading", { name: names.withPhoto }).boundingBox())!;
            if (width === 1280) expect(name.y, `${label}: card em coluna`).toBeGreaterThanOrEqual(media.y + media.height - 1);
            else {
              expect(name.x, `${label}: foto ao lado`).toBeGreaterThanOrEqual(media.x + media.width);
              expect(name.y, `${label}: na mesma linha`).toBeLessThan(media.y + media.height);
            }
            await expect(card.getByTestId("storefront-card-availability")).toHaveText(/Em estoque/);
            const soldOutCard = page.getByTestId("storefront-card").filter({ hasText: names.soldOut }).first();
            await expect(soldOutCard.getByTestId("storefront-card-availability")).toHaveText(/Esgotado/);
            expect(await contrastOf(soldOutCard.getByTestId("storefront-card-availability")), label).toBeGreaterThanOrEqual(4.5);
            expect(await contrastOf(card.getByTestId("storefront-card-availability")), label).toBeGreaterThanOrEqual(4.5);
            await expect(page.getByTestId("storefront-card").filter({ hasText: names.offer }).first().getByText("−25%")).toBeVisible();
            await expect(page.getByTestId("tecnologia-totais")).toBeVisible();
          }

          if (template === "beleza") {
            const collection = page.locator(`#colecao-${cat.slug}`);
            // Capa com foto branca: título e total numa placa escura, AA (contraste medido sobre branco, o pior caso).
            const plate = collection.getByTestId("storefront-collection-label");
            await expect(collection.getByTestId("storefront-collection-cover").locator("img")).toHaveCount(1);
            for (const text of [plate.getByRole("heading", { level: 2 }), plate.locator("p").first()]) {
              expect(await contrastOf(text), `${label}: texto da capa`).toBeGreaterThanOrEqual(4.5);
            }
            if (width < 1280) {
              // O primeiro card da fileira começa na margem, não na borda da tela.
              const firstCard = collection.getByRole("list").locator("li").first();
              await collection.getByRole("list").evaluate((n) => n.scrollTo({ left: 0 }));
              const coverBox = (await collection.getByTestId("storefront-collection-cover").boundingBox())!;
              expect(Math.round((await firstCard.boundingBox())!.x), `${label}: alinhado com a capa`).toBe(Math.round(coverBox.x));
            }
            if (width === 360 && (await page.getByTestId("storefront-hero").locator("img").count()) === 0) {
              // Sem banner, a 360x800 a primeira tela mostra a foto e o preço do primeiro produto.
              await page.evaluate(() => window.scrollTo(0, 0));
              const first = page.getByTestId("storefront-collection").first().getByTestId("storefront-card").first();
              const price = (await first.getByTestId("storefront-card-price").boundingBox())!;
              expect(price.y + price.height, `${label}: preço do primeiro produto na primeira tela`).toBeLessThanOrEqual(800);
            }
            await expect(collection.getByRole("heading", { level: 2, name: cat.name })).toBeVisible();
            await expect(collection.getByTestId("storefront-collection-cover").locator("img")).toHaveCount(1);
            await expect(collection.getByTestId("storefront-card")).toHaveCount(3);
            await expect(collection.getByRole("link", { name: `Ver tudo de ${cat.name}` })).toHaveAttribute("href", `/loja/${slug}?categoria=${cat.slug}#produtos`);
            if (width < 1280) {
              const row = collection.getByRole("list");
              expect(await row.evaluate((n) => n.scrollWidth > n.clientWidth), `${label}: fileira desliza`).toBe(true);
            }
          }
        }
      }

      // Mercado: quantidade escolhida no card vai para o carrinho.
      await query("update public.tenants set storefront_template = 'mercado' where id = $1", [tid]);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto(`/loja/${slug}?q=${encodeURIComponent(names.withPhoto)}`);
      const card = page.getByTestId("storefront-card").filter({ hasText: names.withPhoto });
      await card.getByRole("button", { name: `Aumentar quantidade de ${names.withPhoto}` }).click();
      await card.getByRole("button", { name: `Aumentar quantidade de ${names.withPhoto}` }).click();
      await expect(card.getByLabel(`Quantidade de ${names.withPhoto}`, { exact: true })).toHaveValue("3");
      await card.getByRole("button", { name: `Adicionar ${names.withPhoto} ao carrinho` }).click();
      await expect(card.getByText("Adicionado.")).toBeVisible();
      await page.goto(`/loja/${slug}/carrinho`);
      await expect(page.getByTestId("cart-item-quantity").first()).toHaveText(/3/);

      // Digitar: apagar não volta a "1" na hora e digitar 2 vira "2" (não "12"); vazio vira 1 ao sair.
      await page.goto(`/loja/${slug}?q=${encodeURIComponent(names.withPhoto)}`);
      const typed = page.getByTestId("storefront-card").filter({ hasText: names.withPhoto }).getByLabel(`Quantidade de ${names.withPhoto}`, { exact: true });
      await typed.fill("");
      await expect(typed).toHaveValue("");
      await typed.blur();
      await expect(typed).toHaveValue("1");
      await typed.click();
      await typed.press("Backspace");
      await typed.pressSequentially("2");
      await expect(typed).toHaveValue("2");
      await page.getByTestId("storefront-card").filter({ hasText: names.withPhoto }).getByRole("button", { name: `Adicionar ${names.withPhoto} ao carrinho` }).click();
      await expect(page.getByTestId("storefront-card").filter({ hasText: names.withPhoto }).getByText("Adicionado.")).toBeVisible();
      await page.goto(`/loja/${slug}/carrinho`);
      await expect(page.getByTestId("cart-item-quantity").first()).toHaveText(/5/);
      expect(errors).toEqual([]);
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before.storefront_template]);
      await query("update public.products set promotional_price = null, category_id = null where id = any($1::uuid[])", [ids]);
      await query("delete from public.categories where id = $1 and tenant_id = $2", [cat.id, tid]);
    }
  });

  test("beleza: coleções contadas no banco, inclusive categoria fora dos 24 mais recentes, e 'Ver todos' com a lista inteira", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "uma vez");
    test.setTimeout(120000);
    const tid = await tenantId();
    const tag = "col" + Date.now().toString(36);
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    const [recent, late] = (
      await query(
        "insert into public.categories(tenant_id, name, slug, status) values ($1, 'Recentes ' || $2, $2 || '-recentes', 'active'), ($1, 'Antigos ' || $2, $2 || '-antigos', 'active') returning id, slug, name",
        [tid, tag],
      )
    ).rows as { id: string; slug: string; name: string }[];
    // 26 recentes numa categoria e 3 antigos noutra: os antigos ficariam fora da primeira página de 24.
    await query(
      `insert into public.products(tenant_id, name, slug, price, status, category_id, created_at)
       select $1::uuid, 'Recente ' || $2 || ' ' || g, $2 || '-r-' || g, 50, 'active', $3::uuid, now() - (g || ' seconds')::interval from generate_series(1, 26) g
       union all
       select $1::uuid, 'Antigo ' || $2 || ' ' || g, $2 || '-a-' || g, 50, 'active', $4::uuid, now() - interval '30 days' - (g || ' seconds')::interval from generate_series(1, 3) g`,
      [tid, tag, recent!.id, late!.id],
    );
    try {
      await query("update public.tenants set storefront_template = 'beleza' where id = $1", [tid]);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/loja/${slug}`);
      const recentCollection = page.locator(`#colecao-${recent!.slug}`);
      await expect(recentCollection.getByTestId("storefront-collection-cover")).toContainText("26 produtos");
      await expect(recentCollection.getByTestId("storefront-card")).toHaveCount(8);
      const lateCollection = page.locator(`#colecao-${late!.slug}`);
      await expect(lateCollection.getByTestId("storefront-collection-cover")).toContainText("3 produtos");
      await expect(lateCollection.getByTestId("storefront-card")).toHaveCount(3);
      await expect(page.getByTestId("listing-pagination")).toHaveCount(0);

      // "Ver todos os produtos": a lista inteira, paginada, total real, e a ordem mantém todos=1.
      const total = (await query("select count(*)::int n from public.products where tenant_id = $1 and status = 'active'", [tid])).rows[0].n as number;
      await page.getByTestId("beleza-ver-todos").click();
      await expect(page).toHaveURL(/\?todos=1/);
      await expect(page.getByRole("heading", { level: 1, name: "Todos os produtos" })).toBeVisible();
      await expect(page.getByTestId("listing-count")).toHaveText(`${new Intl.NumberFormat("pt-BR").format(total)} produtos`);
      await expect(page.getByTestId("listing-pagination").getByRole("link", { name: "Página 2", exact: true })).toHaveAttribute("href", `/loja/${slug}?todos=1&pagina=2#produtos`);
      await Promise.all([page.waitForURL(/ordem=nome/), page.getByLabel("Ordenar por").selectOption("nome")]);
      expect(new URL(page.url()).searchParams.get("todos")).toBe("1");
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
      await query("delete from public.products where tenant_id = $1 and slug like $2", [tid, tag + "-%"]);
      await query("delete from public.categories where id = any($1::uuid[])", [[recent!.id, late!.id]]);
    }
  });
});
