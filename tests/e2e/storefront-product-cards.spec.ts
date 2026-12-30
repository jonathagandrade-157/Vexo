/**
 * JON-222 etapa 7 — cards da vitrine (referência Vercel Commerce).
 *
 * Dados sintéticos no laboratório descartável: produto simples sem foto,
 * produto com variante obrigatória, esgotado e nome longo. Aceite:
 * "Adicionar" só no simples disponível; "Escolher opções" leva à página do
 * produto; esgotado não compra; sem foto e nome longo não quebram o card a
 * 360 e 390 px; toque duplo adiciona 1 unidade; o carrinho mostra item,
 * variante e quantidade.
 */
import { expect, test, type Page } from "@playwright/test";

import { query, slug, tenantId, unique, watchErrors } from "./local-commerce";

async function seed() {
  const tid = await tenantId();
  const s = unique();
  const product = async (name: string, stock: number | null) => {
    const id = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,80,'active') returning id", [tid, name, "cards-" + unique()])).rows[0].id as string;
    if (stock !== null) await query("insert into public.product_inventory(tenant_id,product_id,stock_quantity) values($1,$2,$3)", [tid, id, stock]);
    return id;
  };
  const simple = await product(`Caneca cards ${s}`, 5);
  const soldOut = await product(`Boné cards ${s}`, 0);
  const longName = `Jaqueta corta-vento impermeável com capuz removível e bolsos laterais edição especial inverno cards ${s}`;
  const long = await product(longName, 2);
  const withVariant = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,120,'active') returning id, slug", [tid, `Moletom cards ${s}`, "cards-" + unique()])).rows[0] as { id: string; slug: string };
  const option = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Cor',0) returning id", [tid, withVariant.id])).rows[0].id;
  const value = (await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,'Preto',0) returning id", [tid, option])).rows[0].id;
  const variantId = (await query("insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,120,array[$4]::uuid[],true) returning id", [tid, withVariant.id, "SKU-CARDS-" + s, value])).rows[0].id as string;
  await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,3)", [tid, withVariant.id, variantId]);
  return { s, simple, soldOut, long, longName, withVariant, variantId };
}

const card = (page: Page, name: string) => page.getByTestId("storefront-card").filter({ has: page.getByRole("heading", { name, exact: true }) });

async function press(page: Page, target: import("@playwright/test").Locator, touch: boolean) {
  if (touch) await target.tap();
  else await target.click();
}

async function cartItems(productId: string) {
  return (await query("select quantity, variant_id from public.cart_items where product_id = $1", [productId])).rows as { quantity: number; variant_id: string | null }[];
}

test.describe("cards da vitrine (JON-222 etapa 7)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test("produto só com variantes inativas: Esgotado no card, sem botão de adicionar", async ({ page }) => {
    const tid = await tenantId();
    const s = unique();
    const p = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,90,'active') returning id", [tid, `Regata inativa ${s}`, "cards-" + unique()])).rows[0].id as string;
    const option = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Tamanho',0) returning id", [tid, p])).rows[0].id;
    const value = (await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,'M',0) returning id", [tid, option])).rows[0].id;
    const variant = (await query("insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,90,array[$4]::uuid[],false) returning id", [tid, p, "SKU-INAT-" + s, value])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,4)", [tid, p, variant]);

    await page.goto(`/loja/${slug}?q=${s}`);
    await expect(page.getByRole("contentinfo").getByText("Criado com Only Seller", { exact: true })).toBeVisible();
    const c = card(page, `Regata inativa ${s}`);
    await expect(c).toHaveAttribute("data-state", "sold_out");
    await expect(c.getByText("Esgotado", { exact: true }).first()).toBeVisible();
    await expect(c.getByRole("button", { name: new RegExp(`^Adicionar`) })).toHaveCount(0);
    expect(await cartItems(p)).toEqual([]);
  });

  test("estados do card e layout a 360 e 390 px", async ({ page }) => {
    const errors = watchErrors(page);
    const data = await seed();
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/loja/${slug}?q=${data.s}`);
      // JON-222 visual 4: a busca mostra só os resultados (sem a seção de ofertas), então a página inteira tem os 4.
      await expect(page.getByTestId("storefront-card")).toHaveCount(4);

      await expect(card(page, `Caneca cards ${data.s}`)).toHaveAttribute("data-state", "add");
      await expect(card(page, `Caneca cards ${data.s}`).getByRole("button", { name: `Adicionar Caneca cards ${data.s} ao carrinho` })).toBeVisible();
      await expect(card(page, `Caneca cards ${data.s}`).getByTestId("storefront-card-no-image")).toContainText("Sem foto");

      await expect(card(page, `Moletom cards ${data.s}`)).toHaveAttribute("data-state", "options");
      await expect(card(page, `Moletom cards ${data.s}`).getByRole("link", { name: `Escolher opções de Moletom cards ${data.s}` })).toBeVisible();
      await expect(card(page, `Moletom cards ${data.s}`).getByRole("button")).toHaveCount(0);

      const soldOut = card(page, `Boné cards ${data.s}`);
      await expect(soldOut).toHaveAttribute("data-state", "sold_out");
      await expect(soldOut.getByRole("button", { name: `Boné cards ${data.s} esgotado` })).toBeDisabled();
      await expect(soldOut.getByText("Esgotado", { exact: true }).first()).toBeVisible();

      const long = card(page, data.longName);
      await expect(long.getByRole("heading", { name: data.longName })).toHaveAttribute("title", data.longName);

      // Nada vaza para fora da tela e toda ação tem alvo de toque de 44 px dentro do próprio card.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      for (const c of await page.getByTestId("storefront-card").all()) {
        const box = (await c.boundingBox())!;
        const action = (await c.locator("button, a").last().boundingBox())!;
        expect(action.height).toBeGreaterThanOrEqual(44);
        expect(action.x).toBeGreaterThanOrEqual(box.x - 1);
        expect(action.x + action.width).toBeLessThanOrEqual(box.x + box.width + 1);
      }
      const headingBox = (await long.getByRole("heading").boundingBox())!;
      expect(headingBox.height).toBeLessThan(60); // 2 linhas, não o nome inteiro
    }
    expect(errors).toEqual([]);
  });

  test("Adicionar do card: toque duplo vira 1 unidade e o carrinho mostra item e quantidade", async ({ page }, testInfo) => {
    const errors = watchErrors(page);
    const touch = Boolean(testInfo.project.use.hasTouch);
    const data = await seed();
    await page.goto(`/loja/${slug}?q=${data.s}`);
    const add = card(page, `Caneca cards ${data.s}`).getByRole("button", { name: `Adicionar Caneca cards ${data.s} ao carrinho` });

    const posts: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST" && r.headers()["next-action"]) posts.push(r.url()); });
    if (touch) { await add.tap(); await add.tap({ force: true }).catch(() => {}); }
    else await add.dblclick();
    await expect(card(page, `Caneca cards ${data.s}`).getByRole("status")).toContainText("Adicionado.");
    await expect.poll(() => cartItems(data.simple)).toEqual([{ quantity: 1, variant_id: null }]);
    expect(posts).toHaveLength(1);

    // Segunda adição consciente soma ao mesmo item.
    await press(page, add, touch);
    await expect.poll(() => cartItems(data.simple)).toEqual([{ quantity: 2, variant_id: null }]);

    await press(page, card(page, `Caneca cards ${data.s}`).getByRole("link", { name: "Ver carrinho" }), touch);
    await expect(page).toHaveURL(`/loja/${slug}/carrinho`);
    const line = page.getByTestId("cart-item").filter({ hasText: `Caneca cards ${data.s}` }).first();
    await expect(line).toBeVisible();
    await expect(line.getByTestId("cart-item-quantity")).toHaveText("Quantidade: 2");
    expect(errors).toEqual([]);
  });

  test("Escolher opções: a variante é escolhida na página do produto e aparece no carrinho; esgotado não compra", async ({ page }, testInfo) => {
    const errors = watchErrors(page);
    const touch = Boolean(testInfo.project.use.hasTouch);
    const data = await seed();
    await page.goto(`/loja/${slug}?q=${data.s}`);
    await press(page, card(page, `Moletom cards ${data.s}`).getByRole("link", { name: `Escolher opções de Moletom cards ${data.s}` }), touch);
    await expect(page).toHaveURL(`/loja/${slug}/produto/${data.withVariant.slug}`);
    await expect(page.getByRole("button", { name: /adicionar ao carrinho/i })).toHaveCount(0); // opção obrigatória antes
    await press(page, page.getByRole("button", { name: "Preto", exact: true }), touch);
    await press(page, page.getByRole("button", { name: /adicionar ao carrinho/i }), touch);
    await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
    await expect.poll(() => cartItems(data.withVariant.id)).toEqual([{ quantity: 1, variant_id: data.variantId }]);

    await page.goto(`/loja/${slug}/carrinho`);
    const line = page.getByTestId("cart-item").filter({ hasText: `Moletom cards ${data.s}` }).first();
    await expect(line.getByText("Preto", { exact: true })).toBeVisible();
    await expect(line.getByTestId("cart-item-quantity")).toHaveText("Quantidade: 1");

    expect(await cartItems(data.soldOut)).toEqual([]);
    expect(errors).toEqual([]);
  });
});
