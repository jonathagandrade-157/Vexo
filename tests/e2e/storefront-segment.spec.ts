import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { localAuthAdmin } from "./local-auth-mail";
import { hydrated, login, query, unique, visual } from "./local-commerce";

/**
 * JON-266 parte C — vitrine por segmento, sem migration. Uma loja nova por teste (Supabase local descartável, dados
 * sintéticos). Prova: os 8 modelos em início, produto e carrinho (360 e 1280, sem rolagem lateral, axe AA); Moda e Editorial
 * (segunda foto só com mouse, tamanho em destaque); Commerce (categorias com foto, amostras de cor); Tecnologia (ficha técnica,
 * garantia e pagamento perto do preço, sugestões na busca); carrinho que muda por modelo; seletor com recomendação pelo
 * segmento e troca de modelo sem perder dados.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const TEMPLATES = ["commerce", "premium", "minimal", "editorial", "fashion", "mercado", "tecnologia", "beleza"] as const;
type Template = (typeof TEMPLATES)[number];
const PNG_A = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const PNG_B = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC", "base64");
const apiUrl = () => process.env.NEXT_PUBLIC_SUPABASE_URL!;

async function createStore(label: string, segment: string | null = null) {
  const email = `${label}-${unique()}@example.test`;
  const created = await fetch(`${apiUrl()}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: process.env.SUPABASE_SECRET_KEY!, authorization: `Bearer ${process.env.SUPABASE_SECRET_KEY!}`, "content-type": "application/json" },
    body: JSON.stringify({ email, password: process.env.E2E_OWNER_PASSWORD, email_confirm: true }),
  });
  expect(created.ok, "criar a conta descartável").toBe(true);
  const userId = ((await created.json()) as { id: string }).id;
  const slug = `seg-${unique()}`;
  const tenant = (
    await query(
      `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone, segment, description)
       values ('Loja Exemplo Sintética', $1, $2, 'active', now(), 'whatsapp', '11999999999', $3, 'Loja sintética para teste.') returning id`,
      [slug, userId, segment],
    )
  ).rows[0].id as string;
  await query("insert into public.tenant_members (tenant_id, user_id, role_id) select $1, $2, id from public.roles where key = 'OWNER'", [tenant, userId]);
  await query("insert into public.subscriptions (tenant_id, plan_id, status) select $1, id, 'active' from public.plans where slug = 'pro'", [tenant]);
  return { tenant, slug, email };
}

async function photo(tenant: string, productId: string, png: Buffer, sortOrder: number, asCover: boolean) {
  const path = `${tenant}/products/${productId}/seg-${sortOrder}.png`;
  const upload = await localAuthAdmin().storage.from("product-media").upload(path, png, { contentType: "image/png", upsert: true });
  expect(upload.error).toBeNull();
  await query("insert into public.product_images (tenant_id, product_id, storage_path, sort_order) values ($1, $2, $3, $4)", [tenant, productId, path, sortOrder]);
  if (asCover) await query("update public.products set main_image = $2 where id = $1", [productId, path]);
}

async function product(tenant: string, over: { name: string; price?: number; category?: string | null; description?: string | null; stock?: number }) {
  const slug = `p-${unique()}`;
  const id = (
    await query("insert into public.products (tenant_id, name, slug, price, status, category_id, description) values ($1, $2, $3, $4, 'active', $5, $6) returning id", [
      tenant,
      over.name,
      slug,
      over.price ?? 120,
      over.category ?? null,
      over.description ?? null,
    ])
  ).rows[0].id as string;
  if (over.stock !== undefined) await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, $3)", [tenant, id, over.stock]);
  return { id, slug, name: over.name };
}

/** Produto com Tamanho (P, M, G) e Cor (Preto, Branco): 6 variantes com estoque. */
async function variantProduct(tenant: string, category: string | null, description: string | null = null) {
  const base = await product(tenant, { name: `Camiseta Sintética ${unique()}`, price: 120, category, description });
  const size = (await query("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Tamanho', 0) returning id", [tenant, base.id])).rows[0].id as string;
  const color = (await query("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Cor', 1) returning id", [tenant, base.id])).rows[0].id as string;
  const sizes: string[] = [];
  for (const [index, value] of ["P", "M", "G"].entries()) {
    sizes.push((await query("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenant, size, value, index])).rows[0].id as string);
  }
  const colors: string[] = [];
  for (const [index, value] of ["Preto", "Branco"].entries()) {
    colors.push((await query("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenant, color, value, index])).rows[0].id as string);
  }
  for (const s of sizes) {
    for (const c of colors) {
      const variant = (
        await query("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 120, array[$4, $5]::uuid[], true) returning id", [tenant, base.id, `S-${unique()}`, ...[s, c].sort()])
      ).rows[0].id as string;
      await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 9)", [tenant, base.id, variant]);
    }
  }
  return base;
}

async function category(tenant: string, name: string) {
  const slug = `c-${unique()}`;
  return (await query("insert into public.categories (tenant_id, name, slug, status) values ($1, $2, $3, 'active') returning id", [tenant, name, slug])).rows[0].id as string;
}

const setTemplate = (tenant: string, template: Template) => query("update public.tenants set storefront_template = $2 where id = $1", [tenant, template]);

async function noHorizontalScroll(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    const extra = document.documentElement.scrollWidth - window.innerWidth;
    if (extra <= 0) return { extra, culprits: [] as string[] };
    const culprits = [...document.querySelectorAll("body *")]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
      // Dentro de um carrossel que rola por dentro (overflow-x próprio) não alarga a página.
      .filter((el) => {
        for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
          if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(node).overflowX)) return false;
        }
        return true;
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}[${(el.getAttribute("data-testid") ?? el.className.toString()).slice(0, 60)}@${Math.round(el.getBoundingClientRect().right)}]`);
    return { extra, culprits };
  });
  expect(overflow.extra, `${label}: rolagem lateral (${overflow.culprits.join(" | ")})`).toBeLessThanOrEqual(0);
}

/** Guarda a captura (viewport) do modelo/largura/página nos anexos do teste, como `visual()` faz: fica em test-results para a revisão. */
async function capture(page: Page, label: string) {
  await page.screenshot({ path: test.info().outputPath(`${label}.png`), fullPage: false });
}

async function addToCart(page: Page, storeSlug: string, productSlug: string) {
  await page.goto(`/loja/${storeSlug}/produto/${productSlug}`);
  const add = page.getByRole("main").getByRole("button", { name: /adicionar ao carrinho/i });
  await hydrated(add);
  await add.click();
  await expect(page.getByRole("main").getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
}

test.describe("vitrine por segmento", () => {
  test("os 8 modelos em início, produto e carrinho: 360 e 1280, sem rolagem lateral, axe AA", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "as larguras são definidas no próprio teste");
    test.setTimeout(480_000);
    const store = await createStore("seg-todos");
    const cat = await category(store.tenant, "Camisetas");
    const main = await variantProduct(store.tenant, cat, "Tecido macio.\nGarantia: 90 dias\nMedidas: 70 x 50 cm\nMaterial: algodão");
    await photo(store.tenant, main.id, PNG_A, 0, true);
    await photo(store.tenant, main.id, PNG_B, 1, false);
    const simple = await product(store.tenant, { name: "Boné Sintético", price: 59.9, category: cat, stock: 20 });
    await photo(store.tenant, simple.id, PNG_B, 0, true);
    await product(store.tenant, { name: "Meia Sintética", price: 19.9, category: cat, stock: 20 });
    // Um item no carrinho para a página do carrinho ter conteúdo (o cookie acompanha a página).
    await addToCart(page, store.slug, simple.slug);

    for (const template of TEMPLATES) {
      await setTemplate(store.tenant, template);
      for (const width of [360, 1280] as const) {
        await page.setViewportSize({ width, height: 800 });
        for (const [name, path] of [
          ["inicio", `/loja/${store.slug}`],
          ["produto", `/loja/${store.slug}/produto/${main.slug}`],
          ["carrinho", `/loja/${store.slug}/carrinho`],
        ] as const) {
          const label = `${template}-${width}-${name}`;
          await page.goto(path);
          await expect(page.getByRole("main")).toBeVisible();
          await page.evaluate(() => document.fonts.ready);
          await noHorizontalScroll(page, label);
          const axe = await new AxeBuilder({ page }).withTags(TAGS).analyze();
          expect(axe.violations, `${label}: ${JSON.stringify(axe.violations.map((v) => `${v.id}:${v.nodes.length}`))}`).toEqual([]);
          await capture(page, label);
        }
      }
    }
    await visual(page, info, "segmento-todos-modelos");
  });

  test("LCP no celular fica abaixo de 2,5 s nos 8 modelos (início e produto), em build de produção", async ({ page }, info) => {
    test.skip(process.env.E2E_SERVER_MODE === "development", "LCP só vale em build de produção; o limite de 2,5 s é medido no runner de produção.");
    test.skip(info.project.name !== "mobile-360", "medido no perfil de celular de 360 px");
    test.setTimeout(240_000);
    const store = await createStore("seg-lcp");
    const cat = await category(store.tenant, "Camisetas");
    const main = await variantProduct(store.tenant, cat, "Tecido macio.");
    await photo(store.tenant, main.id, PNG_A, 0, true);
    await photo(store.tenant, main.id, PNG_B, 1, false);
    await page.addInitScript(() => {
      (window as unknown as { __lcp: number }).__lcp = 0;
      new PerformanceObserver((list) => {
        const last = list.getEntries().at(-1);
        if (last) (window as unknown as { __lcp: number }).__lcp = last.startTime;
      }).observe({ type: "largest-contentful-paint", buffered: true });
    });
    const worst: string[] = [];
    for (const template of TEMPLATES) {
      await setTemplate(store.tenant, template);
      for (const [name, path] of [
        ["inicio", `/loja/${store.slug}`],
        ["produto", `/loja/${store.slug}/produto/${main.slug}`],
      ] as const) {
        await page.goto(path, { waitUntil: "load" });
        await page.waitForLoadState("networkidle");
        const lcp = await page.evaluate(() => (window as unknown as { __lcp: number }).__lcp);
        worst.push(`${template}-${name}=${Math.round(lcp)}ms`);
        expect(lcp, `LCP ${template} ${name} (ms)`).toBeGreaterThan(0);
        expect(lcp, `LCP ${template} ${name} (ms)`).toBeLessThanOrEqual(2500);
      }
    }
    info.annotations.push({ type: "LCP", description: worst.join(" ") });
    console.log("VEXO_LCP:" + worst.join(" "));
  });

  test("Moda e Editorial: cartão 3:4, segunda foto só com mouse, tamanho em destaque; Commerce: amostras de cor e categorias com foto", async ({ page }, info) => {
    test.setTimeout(240_000);
    const store = await createStore("seg-moda", "apparel");
    const cat = await category(store.tenant, "Camisetas");
    await category(store.tenant, "Sem produtos ainda");
    const shirt = await variantProduct(store.tenant, cat, "Medidas: 70 x 50 cm");
    await photo(store.tenant, shirt.id, PNG_A, 0, true);
    await photo(store.tenant, shirt.id, PNG_B, 1, false);
    const single = await product(store.tenant, { name: "Boné de uma foto", category: cat, stock: 9 });
    await photo(store.tenant, single.id, PNG_A, 0, true);
    const hasHover = await page.evaluate(() => window.matchMedia("(hover: hover)").matches);

    for (const template of ["fashion", "editorial"] as const) {
      await setTemplate(store.tenant, template);
      await page.goto(`/loja/${store.slug}`);
      const cards = page.getByRole("main").getByTestId("storefront-card");
      const withSecond = cards.filter({ hasText: shirt.name });
      await expect(withSecond.getByTestId("storefront-card-second-image")).toHaveCount(1);
      await expect(cards.filter({ hasText: single.name }).getByTestId("storefront-card-second-image"), "produto de uma foto não ganha segunda foto").toHaveCount(0);
      const media = withSecond.getByTestId("storefront-card-media");
      const box = (await media.boundingBox())!;
      expect(Math.abs(box.width / box.height - 3 / 4), `${template}: cartão em 3:4`).toBeLessThan(0.02);
      const opacity = () => withSecond.getByTestId("storefront-card-second-image").evaluate((el) => Number(getComputedStyle(el).opacity));
      expect(await opacity(), `${template}: sem o mouse a segunda foto não aparece`).toBe(0);
      if (hasHover && info.project.name === "chromium") {
        await media.hover();
        await expect.poll(opacity, { message: `${template}: com o mouse a segunda foto aparece` }).toBe(1);
      }
      await page.goto(`/loja/${store.slug}/produto/${shirt.slug}`);
      const size = page.getByRole("main").getByRole("group", { name: "Tamanho" });
      const sizeBox = (await size.getByRole("button", { name: "M", exact: true }).boundingBox())!;
      expect(sizeBox.height, `${template}: tamanho em destaque (48 px ou mais)`).toBeGreaterThanOrEqual(48);
      await expect(page.getByRole("main").getByTestId("product-highlights")).toContainText("70 x 50 cm");
    }
    // Commerce: a opção Cor vira amostras (o nome da cor continua escrito) e a categoria com produto mostra a foto dele.
    await setTemplate(store.tenant, "commerce");
    await page.goto(`/loja/${store.slug}/produto/${shirt.slug}`);
    const colors = page.getByRole("main").getByRole("group", { name: "Cor" });
    await expect(colors.getByTestId("option-swatch")).toHaveCount(2);
    await expect(colors.getByRole("button", { name: "Preto", exact: true })).toBeVisible();
    await expect(page.getByRole("main").getByRole("group", { name: "Tamanho" }).getByTestId("option-swatch"), "tamanho não vira amostra").toHaveCount(0);
    await page.goto(`/loja/${store.slug}`);
    const tiles = page.getByRole("main").getByTestId("commerce-category-tile");
    await expect(tiles).toHaveCount(2);
    await expect(tiles.filter({ hasText: "Camisetas" }).locator("img")).toHaveCount(1);
    await expect(tiles.filter({ hasText: "Sem produtos ainda" }).locator("img")).toHaveCount(0);
  });

  test("Tecnologia: ficha técnica, garantia e pagamento perto do preço, sugestões na busca (só desta loja)", async ({ page }) => {
    test.setTimeout(240_000);
    const store = await createStore("seg-tec", "electronics");
    const other = await createStore("seg-tec-outra");
    const cat = await category(store.tenant, "Notebooks");
    const note = await variantProduct(store.tenant, cat, "Processador: Octa-core\nMemória: 8 GB\nGarantia: 12 meses com a loja\nSite: https://exemplo.test");
    await query("update public.products set name = 'Notebook Sintético X' where id = $1", [note.id]);
    const phone = await product(store.tenant, { name: "Notebook Sintético Y", price: 999, category: cat, stock: 5 });
    await product(other.tenant, { name: "Notebook de outra loja", price: 1, stock: 5 });
    await setTemplate(store.tenant, "tecnologia");

    await page.goto(`/loja/${store.slug}/produto/${note.slug}`);
    const main = page.getByRole("main");
    const sheet = main.getByTestId("product-tech-sheet");
    await expect(sheet.getByRole("heading", { name: "Ficha técnica" })).toBeVisible();
    await expect(sheet).toContainText("Tamanho");
    await expect(sheet).toContainText("P, M, G");
    await expect(sheet).toContainText("Preto, Branco");
    await expect(sheet).toContainText("Processador");
    await expect(sheet).toContainText("Octa-core");
    await expect(sheet, "linha com endereço não vira ficha").not.toContainText("exemplo.test");
    const highlights = main.getByTestId("product-highlights");
    await expect(highlights).toContainText("Garantia");
    await expect(highlights).toContainText("12 meses com a loja");
    await expect(highlights).toContainText("Pagamento");
    // Tablet e computador: colado ao preço, antes das opções. Celular: depois das opções e do botão de comprar (ele precisa caber na primeira tela; isso é medido em product-page.spec).
    const priceBox = (await main.getByTestId("product-price").boundingBox())!;
    const hlBox = (await highlights.boundingBox())!;
    const optionBox = (await main.getByRole("group", { name: "Tamanho" }).boundingBox())!;
    const lastOptionBox = (await main.getByRole("group", { name: "Cor" }).boundingBox())!;
    expect(hlBox.y).toBeGreaterThan(priceBox.y);
    if ((page.viewportSize()?.width ?? 0) >= 768) expect(hlBox.y).toBeLessThan(optionBox.y);
    else expect(hlBox.y).toBeGreaterThan(lastOptionBox.y + lastOptionBox.height);
    const axe = await new AxeBuilder({ page }).include('[data-testid="product-tech-sheet"]').include('[data-testid="product-highlights"]').withTags(TAGS).analyze();
    expect(axe.violations).toEqual([]);

    // Sem linhas "Rótulo: valor" e sem opções, não há ficha nem garantia.
    await page.goto(`/loja/${store.slug}/produto/${phone.slug}`);
    await expect(page.getByRole("main").getByTestId("product-tech-sheet")).toHaveCount(0);
    await expect(page.getByRole("main").getByTestId("product-highlights")).not.toContainText("Garantia");

    // Sugestões: o campo certo da largura atual (no celular é a linha de busca sob o cabeçalho).
    await page.goto(`/loja/${store.slug}`);
    const field = page.getByRole("banner").getByRole("combobox", { name: "Buscar produtos" }).filter({ visible: true });
    await hydrated(field);
    await field.fill("n");
    await expect(page.getByRole("banner").getByTestId("search-suggestions"), "1 letra não sugere").toHaveCount(0);
    await field.fill("notebook");
    const list = page.getByRole("banner").getByTestId("search-suggestions");
    await expect(list.getByRole("option")).toHaveCount(2);
    await expect(list).toContainText("Notebook Sintético X");
    await expect(list, "nada de outra loja").not.toContainText("outra loja");
    await field.press("ArrowDown");
    await field.press("Enter");
    await expect(page).toHaveURL(/\/produto\//);
    // Sem nenhuma correspondência, a lista não abre e o Enter faz a busca normal.
    await page.goto(`/loja/${store.slug}`);
    const again = page.getByRole("banner").getByRole("combobox", { name: "Buscar produtos" }).filter({ visible: true });
    await hydrated(again);
    await again.fill("zzzz-inexistente");
    await expect(page.getByRole("banner").getByTestId("search-suggestions")).toHaveCount(0);
    await again.press("Enter");
    await expect(page).toHaveURL(/q=zzzz-inexistente/);
    // A rota responde só com dado público e aceita termo curto sem erro.
    const short = await page.request.get(`/loja/${store.slug}/sugestoes?q=a`);
    expect((await short.json()).suggestions).toEqual([]);
    const missing = await page.request.get(`/loja/nao-existe-${unique()}/sugestoes?q=notebook`);
    expect((await missing.json()).suggestions).toEqual([]);
  });

  test("carrinho muda por modelo: foto em pé na moda, compacto na tecnologia", async ({ page }) => {
    test.setTimeout(180_000);
    const store = await createStore("seg-cart");
    const item = await product(store.tenant, { name: "Camiseta do carrinho", stock: 9 });
    await photo(store.tenant, item.id, PNG_A, 0, true);
    await addToCart(page, store.slug, item.slug);
    const sizes: Record<string, { width: number; height: number }> = {};
    for (const template of ["fashion", "editorial", "tecnologia", "commerce"] as const) {
      await setTemplate(store.tenant, template);
      await page.goto(`/loja/${store.slug}/carrinho`);
      const list = page.getByRole("main").getByTestId("cart-list");
      await expect(list).toHaveAttribute("data-cart-template", template);
      const thumb = list.getByTestId("cart-item").locator("div.relative").first();
      sizes[template] = (await thumb.boundingBox())!;
    }
    expect(sizes.fashion!.height, "moda: foto em pé").toBeGreaterThan(sizes.fashion!.width);
    expect(sizes.editorial!.height, "editorial: foto em pé").toBeGreaterThan(sizes.editorial!.width);
    expect(Math.round(sizes.tecnologia!.width), "tecnologia: foto compacta").toBe(56);
    expect(Math.round(sizes.commerce!.width), "commerce: foto padrão").toBe(64);
  });

  test("seletor de modelo: recomendado pelo segmento, prévia com exemplos sem produtos e troca sem perder dados", async ({ page }) => {
    test.setTimeout(240_000);
    const store = await createStore("seg-seletor", "apparel");
    await query("update public.tenants set primary_color = '#1246C8', secondary_color = '#DFE8FF' where id = $1", [store.tenant]);
    await login(page, store.email);
    await page.goto("/painel/aparencia");
    const selector = page.getByRole("main").getByTestId("template-selector");
    await hydrated(selector.getByRole("button", { name: /Fashion/ }).first());
    await expect(page.getByRole("main").getByRole("heading", { name: "Qual é o estilo da sua loja?" })).toBeVisible();
    await expect(selector.getByTestId("template-recommended")).toHaveCount(1);
    await expect(selector.locator('[data-template="fashion"]').getByTestId("template-recommended")).toBeVisible();
    await expect(selector.locator("button[data-template]").first(), "o recomendado vem primeiro").toHaveAttribute("data-template", "fashion");
    await expect(selector.getByTestId("template-selector-note")).toContainText("usa exemplos");
    await expect(selector.getByTestId("template-selector-note")).toContainText("não apaga produtos, cores, logo nem banners");

    // Com produto, a nota muda e a prévia é da loja.
    await product(store.tenant, { name: "Produto real", stock: 3 });
    await page.reload();
    await expect(page.getByRole("main").getByTestId("template-selector-note")).toContainText("A prévia usa os produtos da sua loja");

    const before = (await query("select (select count(*)::int from public.products where tenant_id = $1) as products, primary_color, secondary_color, storefront_template from public.tenants where id = $1", [store.tenant])).rows[0];
    await page.getByRole("main").getByTestId("template-selector").locator('[data-template="tecnologia"]').click();
    const confirm = page.getByRole("main").getByTestId("template-confirm");
    await expect(confirm).toContainText("Tecnologia");
    await confirm.getByRole("button", { name: "Aplicar modelo" }).click();
    await expect.poll(async () => (await query("select storefront_template from public.tenants where id = $1", [store.tenant])).rows[0].storefront_template).toBe("tecnologia");
    const after = (await query("select (select count(*)::int from public.products where tenant_id = $1) as products, primary_color, secondary_color, storefront_template from public.tenants where id = $1", [store.tenant])).rows[0];
    expect({ ...after, storefront_template: before.storefront_template }, "só o modelo mudou").toEqual(before);
    await page.goto(`/loja/${store.slug}`);
    await expect(page.getByRole("main").getByTestId("tecnologia-totais")).toBeVisible();
  });
});
