import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hydrated, login, masterSetPlanFeature, otherSlug, query, slug, tenantId, unique, visual } from "./local-commerce";

/**
 * K3 — feed de catálogo para Google Merchant Center e Catálogo da Meta. Supabase local descartável, sem conta real do Google nem
 * da Meta. Prova: o arquivo é um XML bem formado (lido pelo parser do navegador), o produto ativo entra, o inativo não, a
 * promoção vira sale_price, estoque zero vira "out of stock", variantes saem com item_group_id, o que vem do lojista é escapado,
 * nada de custo nem quantidade exata, o domínio próprio serve o mesmo arquivo em /catalogo.xml, a tela "Google e Instagram"
 * mostra link, passo a passo e a contagem com pendências, e "master desliga → some" (o arquivo responde 404 e a tela avisa).
 * O recurso `catalog_feed` vem do rascunho docs/drafts/catalog-feed.sql: sem ele estes casos ficam pulados.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const FEATURE_NAME = "Catálogo para Google e Instagram";
const FEED = `/loja/${slug}/catalogo.xml`;
const SCREEN = "/painel/canais/google-instagram";
const NS = "http://base.google.com/ns/1.0";

async function draftApplied(): Promise<boolean> {
  const features = (await query("select count(*)::int as n from public.features where key = 'catalog_feed'")).rows[0].n as number;
  const fn = (await query("select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'catalog_feed_enabled'")).rows[0].n as number;
  return features > 0 && fn > 0;
}

interface FeedItemView {
  id: string;
  title: string;
  description: string;
  link: string;
  image: string;
  price: string;
  salePrice: string | null;
  availability: string;
  brand: string | null;
  color: string | null;
  size: string | null;
  group: string | null;
}

/** Lê o XML com o parser do navegador: se não for bem formado, o próprio parser acusa. */
async function parseFeed(page: Page, xml: string): Promise<{ channelTitle: string; items: FeedItemView[]; root: string }> {
  return page.evaluate(
    ([text, ns]) => {
      const doc = new DOMParser().parseFromString(text!, "application/xml");
      if (doc.getElementsByTagName("parsererror").length > 0) throw new Error("XML inválido: " + doc.getElementsByTagName("parsererror")[0]!.textContent);
      const g = (item: Element, name: string) => item.getElementsByTagNameNS(ns!, name)[0]?.textContent ?? null;
      const items = [...doc.getElementsByTagName("item")].map((item) => ({
        id: g(item, "id")!,
        title: g(item, "title")!,
        description: g(item, "description")!,
        link: g(item, "link")!,
        image: g(item, "image_link")!,
        price: g(item, "price")!,
        salePrice: g(item, "sale_price"),
        availability: g(item, "availability")!,
        brand: g(item, "brand"),
        color: g(item, "color"),
        size: g(item, "size"),
        group: g(item, "item_group_id"),
      }));
      return { root: doc.documentElement.nodeName, channelTitle: doc.getElementsByTagName("channel")[0]!.getElementsByTagName("title")[0]!.textContent ?? "", items };
    },
    [xml, NS] as const,
  );
}

interface Seeded {
  tag: string;
  ids: string[];
  names: { active: string; promo: string; zero: string; inactive: string; noPhoto: string; noPrice: string; special: string; variant: string; other: string };
  otherProductId: string;
}

async function seedCatalog(): Promise<Seeded> {
  const tid = await tenantId();
  const otherTid = (await query("select id from public.tenants where slug = $1", [otherSlug])).rows[0].id as string;
  const tag = unique();
  const names = {
    active: `Camiseta ${tag}`,
    promo: `Tênis promo ${tag}`,
    zero: `Boné esgotado ${tag}`,
    inactive: `Produto inativo ${tag}`,
    noPhoto: `Sem foto ${tag}`,
    noPrice: `Sem preço ${tag}`,
    special: `Caneca "Tom & Jerry" <edição> ${tag}`,
    variant: `Moletom ${tag}`,
    other: `De outra loja ${tag}`,
  };
  const ids: string[] = [];
  async function product(name: string, slugSuffix: string, price: number, promo: number | null, status: "active" | "inactive", image: boolean, stock: number | null, barcode: string | null = null, forTenant = tid) {
    const row = (
      await query(
        "insert into public.products (tenant_id, name, slug, description, price, promotional_price, status, main_image, barcode) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id",
        [forTenant, name, `feed-${slugSuffix}-${tag}`, `Descrição de ${name}`, price, promo, status, image ? `e2e/feed-${slugSuffix}-${tag}.png` : null, barcode],
      )
    ).rows[0].id as string;
    ids.push(row);
    if (image) await query("insert into public.product_images (tenant_id, product_id, storage_path, sort_order) values ($1, $2, $3, 0)", [forTenant, row, `e2e/feed-${slugSuffix}-${tag}.png`]);
    if (stock !== null) await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, null, $3)", [forTenant, row, stock]);
    return row;
  }
  await product(names.active, "ativo", 100, null, "active", true, 7, "7891234567895");
  await product(names.promo, "promo", 100, 79.9, "active", true, 3);
  await product(names.zero, "zero", 50, null, "active", true, 0);
  await product(names.inactive, "inativo", 60, null, "inactive", true, 4);
  await product(names.noPhoto, "semfoto", 40, null, "active", false, 2);
  await product(names.noPrice, "sempreco", 0, null, "active", true, 2);
  await product(names.special, "especial", 25, null, "active", true, 9);
  const variantProduct = await product(names.variant, "variante", 200, null, "active", true, null);
  const option = (await query("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Tamanho', 0) returning id", [tid, variantProduct])).rows[0].id as string;
  const small = (await query("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, 'P', 0) returning id", [tid, option])).rows[0].id as string;
  const large = (await query("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, 'G', 1) returning id", [tid, option])).rows[0].id as string;
  const vSmall = (await query("insert into public.product_variants (tenant_id, product_id, sku, price, promotional_price, option_value_ids, is_active) values ($1, $2, $3, 200, 180, array[$4]::uuid[], true) returning id", [tid, variantProduct, `MOL-P-${tag}`, small])).rows[0].id as string;
  const vLarge = (await query("insert into public.product_variants (tenant_id, product_id, sku, price, promotional_price, option_value_ids, is_active) values ($1, $2, $3, 220, null, array[$4]::uuid[], true) returning id", [tid, variantProduct, `MOL-G-${tag}`, large])).rows[0].id as string;
  await query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 5), ($1, $2, $4, 0)", [tid, variantProduct, vSmall, vLarge]);
  const otherProductId = await product(names.other, "outra", 10, null, "active", true, 1, null, otherTid);
  return { tag, ids, names, otherProductId };
}

async function dropCatalog(seeded: Seeded) {
  await query("delete from public.products where id = any($1::uuid[])", [seeded.ids]);
}

async function screenCounts(page: Page) {
  await page.goto(SCREEN);
  const main = page.getByRole("main");
  const items = Number(((await main.getByTestId("catalog-feed-count").textContent()) ?? "").match(/^(\d+)/)![1]);
  const pendingText = (await main.getByTestId("catalog-feed-pending").textContent()) ?? "";
  const pending = Number(pendingText.match(/^\s*(\d+)/)?.[1] ?? 0);
  return { items, pending, pendingText };
}

test.describe("catálogo para Google e Instagram (K3)", () => {
  test.beforeEach(async () => {
    test.skip(!(await draftApplied()), "Depende de docs/drafts/catalog-feed.sql (só o supabase-http aplica os rascunhos).");
  });

  test("o arquivo: XML válido, ativo entra, inativo não, promoção, estoque zero, variantes, escape e só dado público", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "comportamento do servidor: um perfil basta");
    const seeded = await seedCatalog();
    try {
      const response = await page.request.get(FEED);
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("application/xml");
      expect(response.headers()["cache-control"]).toContain("s-maxage=3600");
      const xml = await response.text();
      const feed = await parseFeed(page, xml);
      expect(feed.root).toBe("rss");
      const byTitle = (title: string) => feed.items.filter((item) => item.title === title);
      const { names } = seeded;

      // Ativo com foto e preço entra, com os campos que o Google exige.
      const active = byTitle(names.active);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ price: "100.00 BRL", salePrice: null, availability: "in stock", brand: null, group: null });
      expect(active[0]!.link).toMatch(new RegExp(`/loja/${slug}/produto/feed-ativo-${seeded.tag}$`));
      expect(active[0]!.image).toContain(`/storage/v1/object/public/`);
      expect(active[0]!.description).toBe(`Descrição de ${names.active}`);
      expect(xml).toContain("<g:gtin>7891234567895</g:gtin>");

      // Inativo, sem foto, sem preço e de outra loja ficam de fora.
      expect(byTitle(names.inactive)).toHaveLength(0);
      expect(byTitle(names.noPhoto)).toHaveLength(0);
      expect(byTitle(names.noPrice)).toHaveLength(0);
      expect(byTitle(names.other)).toHaveLength(0);
      expect(xml).not.toContain(seeded.otherProductId);

      // Promoção vira sale_price (price continua o cheio); estoque zero vira out of stock.
      expect(byTitle(names.promo)[0]).toMatchObject({ price: "100.00 BRL", salePrice: "79.90 BRL", availability: "in stock" });
      expect(byTitle(names.zero)[0]).toMatchObject({ price: "50.00 BRL", availability: "out of stock" });

      // O que veio do lojista é escapado: o parser devolve o texto original.
      expect(byTitle(names.special)).toHaveLength(1);
      expect(xml).toContain("Caneca &quot;Tom &amp; Jerry&quot; &lt;edição&gt;");

      // Variantes: um item por variante, com item_group_id, opções no título, preço e estoque de cada uma.
      const variants = feed.items.filter((item) => item.group !== null && item.title.startsWith(names.variant));
      expect(variants.map((item) => item.title).sort()).toEqual([`${names.variant} - G`, `${names.variant} - P`]);
      expect(new Set(variants.map((item) => item.group)).size).toBe(1);
      expect(variants.find((item) => item.title.endsWith("- P"))).toMatchObject({ price: "200.00 BRL", salePrice: "180.00 BRL", availability: "in stock" });
      expect(variants.find((item) => item.title.endsWith("- G"))).toMatchObject({ price: "220.00 BRL", salePrice: null, availability: "out of stock" });
      // R-1: a opção "Tamanho" vira g:size; o link de cada variação abre a página com ela já escolhida.
      expect(variants.map((item) => item.size).sort()).toEqual(["G", "P"]);
      expect(variants.every((item) => item.color === null)).toBe(true);
      const small = variants.find((item) => item.title.endsWith("- P"))!;
      expect(small.link).toMatch(new RegExp(`/loja/${slug}/produto/feed-variante-${seeded.tag}\\?variante=[0-9a-f-]{36}$`));
      await page.goto(new URL(small.link).pathname + new URL(small.link).search);
      await expect(page.getByRole("main").getByRole("button", { name: "P", exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("main").getByTestId("product-price")).toContainText("180,00");
      // R-1: sem marca real, nada de g:brand (antes ia "sem marca", que o Google recusa).
      expect(xml).not.toContain("<g:brand>");

      // Só dado público: nada de custo, quantidade exata, tenant ou campo interno.
      expect(xml).not.toMatch(/cost|custo|stock_quantity|<g:quantity|tenant_id/i);
      expect(xml).not.toMatch(/>(7|3|9|5)<\//);

      // Página fora do intervalo não quebra; além do último, o arquivo vem vazio e continua válido.
      const second = await page.request.get(`${FEED}?pagina=2`);
      expect(second.status()).toBe(200);
      expect((await parseFeed(page, await second.text())).items).toHaveLength(0);
      expect((await page.request.get(`${FEED}?pagina=abc`)).status()).toBe(200);

      // Loja que não existe: 404 sem revelar nada.
      expect((await page.request.get("/loja/loja-que-nao-existe/catalogo.xml")).status()).toBe(404);
    } finally {
      await dropCatalog(seeded);
    }
  });

  test("domínio próprio serve o mesmo arquivo em /catalogo.xml, com links no próprio domínio; host desconhecido não", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "comportamento do servidor: um perfil basta");
    const seeded = await seedCatalog();
    const domain = `loja-${unique()}.com.br`;
    const tid = await tenantId();
    await query(
      `insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status, verified_at, vercel_domain_status, vercel_registered_at, vercel_last_checked_at)
       values ($1, $2, 'custom', true, 'active', now(), 'registered', now() - interval '1 hour', now() - interval '1 minute')`,
      [tid, domain],
    );
    try {
      const own = await page.request.get("/catalogo.xml", { headers: { host: domain } });
      expect(own.status()).toBe(200);
      const feed = await parseFeed(page, await own.text());
      const active = feed.items.find((item) => item.title === seeded.names.active);
      expect(active?.link).toBe(`https://${domain}/produto/feed-ativo-${seeded.tag}`);
      expect(feed.items.some((item) => item.title === seeded.names.other)).toBe(false);
      // Outro domínio que não é de nenhuma loja não enxerga arquivo nenhum.
      const stranger = await page.request.get("/catalogo.xml", { headers: { host: `desconhecido-${unique()}.com.br` } });
      expect(stranger.status()).toBe(404);
    } finally {
      await query("delete from public.tenant_domains where domain = $1", [domain]);
      await dropCatalog(seeded);
    }
  });

  test("tela Google e Instagram: link para copiar, passo a passo, contagem com pendências, axe AA", async ({ page, context }, info) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
    await login(page);
    // A loja já pode ter produtos de outros testes: a prova é a diferença entre antes e depois de semear.
    const before = await screenCounts(page);
    const seeded = await seedCatalog();
    try {
      const main = page.getByRole("main");
      const after = await screenCounts(page);
      // Semeados: 1 ativo + 1 promo + 1 zero + 1 especial + 2 variantes = 6 itens; pendências: sem foto e sem preço = 2.
      expect(after.items - before.items).toBe(6);
      expect(after.pending - before.pending).toBe(2);
      expect(after.pendingText).toContain("sem foto ou sem preço");
      await expect(main.getByRole("link", { name: "(corrigir)" })).toHaveAttribute("href", "/painel/produtos");

      const url = (await main.getByTestId("catalog-feed-url").textContent())!.trim();
      expect(url).toMatch(new RegExp(`/loja/${slug}/catalogo\\.xml$`));
      await expect(main.getByTestId("catalog-feed-open")).toHaveAttribute("href", url);
      await hydrated(main.getByTestId("catalog-feed-copy"));
      await main.getByTestId("catalog-feed-copy").click();
      await expect(main.getByTestId("catalog-feed-copy")).toHaveAttribute("data-state", /ok|manual/);

      await expect(main.getByTestId("catalog-feed-google").getByRole("heading", { name: "Google Merchant Center" })).toBeVisible();
      await expect(main.getByTestId("catalog-feed-google").getByRole("listitem")).toHaveCount(4);
      await expect(main.getByTestId("catalog-feed-meta").getByRole("heading", { name: "Instagram e Facebook (Meta)" })).toBeVisible();
      await expect(main.getByTestId("catalog-feed-meta").getByRole("listitem")).toHaveCount(4);
      await expect(main).not.toContainText("Only Seller");
      // A aba aparece em Canais (o menu também leva à tela).
      await expect(main.getByRole("link", { name: "Google e Instagram" }).first()).toBeVisible();

      const settle = () => page.evaluate(() => Promise.all(document.getAnimations().filter((animation) => animation instanceof CSSTransition).map((animation) => animation.finished.catch(() => undefined))));
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
        await settle();
        await visual(page, info, `google-instagram-${scheme}`);
        const result = await new AxeBuilder({ page }).include("main").withTags(TAGS).analyze();
        expect(result.violations.map((violation) => `${scheme}: ${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      }
    } finally {
      await dropCatalog(seeded);
    }
  });

  test("master desliga → some (arquivo 404 e tela avisa, ficha da loja mostra fora do plano); liga de novo → volta", async ({ page, browser }, info) => {
    test.setTimeout(300_000);
    const seeded = await seedCatalog();
    const tid = await tenantId();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [tid])).rows[0].plan_id as string;
    const managerEmail = (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>).MANAGER!;
    const managerId = (await query("select id from auth.users where email = $1", [managerEmail])).rows[0].id as string;
    const enabled = async () =>
      Boolean((await query("select exists (select 1 from public.plan_features pf join public.features f on f.id = pf.feature_id where pf.plan_id = $1 and f.key = 'catalog_feed') as on", [planId])).rows[0].on);
    const context = await browser.newContext({ baseURL: String(info.project.use.baseURL) });
    const masterPage = await context.newPage();
    try {
      expect(await enabled()).toBe(true);
      expect((await page.request.get(FEED)).status()).toBe(200);
      await login(page);

      await login(masterPage, managerEmail);
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await masterPage.goto(`/master/lojas/${tid}`);
      await expect(masterPage.getByRole("main").getByTestId("store-catalog-feed")).toContainText("Liberado pelo plano");
      await visual(masterPage, info, "master-ficha-catalogo-ligado");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, false);
      await expect.poll(enabled, { message: "o master salvou o recurso desligado" }).toBe(false);
      await visual(masterPage, info, "master-matriz-catalogo-desligado");

      // Some para a loja do plano: o arquivo responde 404, a tela explica e o link do plano leva à assinatura.
      expect((await page.request.get(FEED)).status()).toBe(404);
      await page.goto(SCREEN);
      const main = page.getByRole("main");
      await expect(main.getByTestId("catalog-feed-not-in-plan")).toBeVisible();
      await expect(main.getByTestId("catalog-feed-url")).toHaveCount(0);
      await expect(main.getByRole("link", { name: "Ver planos" })).toHaveAttribute("href", "/painel/assinatura");
      await visual(page, info, "google-instagram-fora-do-plano");
      await masterPage.goto(`/master/lojas/${tid}`);
      await expect(masterPage.getByRole("main").getByTestId("store-catalog-feed")).toContainText("Fora do plano");

      // Integrações da plataforma: o feed não depende de chave.
      await masterPage.goto("/master/configuracoes");
      await expect(masterPage.getByRole("main").locator('[data-integration="catalog-feed"]')).toHaveAttribute("data-state", "no_credential");

      await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true);
      await expect.poll(enabled, { message: "o master religou o recurso" }).toBe(true);
      expect((await page.request.get(FEED)).status()).toBe(200);
      await page.goto(SCREEN);
      await expect(main.getByTestId("catalog-feed-url")).toBeVisible();
    } finally {
      if (!(await enabled())) await masterSetPlanFeature(masterPage, planId, FEATURE_NAME, true).catch(() => undefined);
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
      await context.close();
      await dropCatalog(seeded);
    }
  });

  test("R-1: loja com mais de 2000 produtos e mais de 1000 fotos: nenhum produto nem foto some (o banco devolve no máximo 1000 linhas por pedido)", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "comportamento do servidor: um perfil basta");
    test.setTimeout(240_000);
    const tid = await tenantId();
    const tag = unique();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [tid])).rows[0].plan_id as string;
    const limit = (await query("select limit_value from public.plan_limits where plan_id = $1 and limit_key = 'products_limit'", [planId])).rows[0]?.limit_value as number | undefined;
    // O plano de teste pode ter limite de produtos: abre o limite só durante o teste e volta ao valor de antes no fim.
    if (limit !== undefined && limit !== -1) await query("update public.plan_limits set limit_value = -1 where plan_id = $1 and limit_key = 'products_limit'", [planId]);
    const TOTAL = 2100;
    try {
      // Sem main_image: a foto só chega ao arquivo se a leitura de product_images trouxer as 2100 (e não só 1000).
      await query(
        `with created as (
           insert into public.products (tenant_id, name, slug, price, status)
           select $1, 'Lote ' || $2 || ' ' || lpad(g::text, 4, '0'), 'lote-' || $2 || '-' || g, 10, 'active' from generate_series(1, $3::int) g
           returning id, slug
         )
         insert into public.product_images (tenant_id, product_id, storage_path, sort_order) select $1, id, 'e2e/' || slug || '.png', 0 from created`,
        [tid, tag, TOTAL],
      );
      const titles: string[] = [];
      let withPhoto = 0;
      for (const pageNumber of [1, 2]) {
        const response = await page.request.get(`${FEED}?pagina=${pageNumber}`);
        expect(response.status()).toBe(200);
        const feed = await parseFeed(page, await response.text());
        for (const item of feed.items.filter((entry) => entry.title.startsWith(`Lote ${tag} `))) {
          titles.push(item.title);
          if (item.image.includes(`/e2e/lote-${tag}-`)) withPhoto += 1;
        }
      }
      expect(titles).toHaveLength(TOTAL);
      expect(new Set(titles).size).toBe(TOTAL);
      expect(withPhoto).toBe(TOTAL);

      // A tela conta tudo e mostra o segundo arquivo.
      await login(page);
      await page.goto(SCREEN);
      await expect(page.getByRole("main").getByTestId("catalog-feed-extra-pages")).toContainText("?pagina=2");
    } finally {
      await query("delete from public.products where tenant_id = $1 and slug like $2", [tid, `lote-${tag}-%`]);
      if (limit !== undefined && limit !== -1) await query("update public.plan_limits set limit_value = $2 where plan_id = $1 and limit_key = 'products_limit'", [planId, limit]);
    }
  });

  test("R-1: leitura falhou → o arquivo responde 503 sem cache (nunca um catálogo vazio) e a tela mostra o erro em vez de '0 produtos'", async ({ page }, info) => {
    const seeded = await seedCatalog();
    // Falha real e local: tira de `anon` a leitura das fotos só durante o teste (banco descartável) e devolve no fim.
    const granted = Boolean((await query("select has_table_privilege('anon', 'public.product_images', 'select') as ok")).rows[0].ok);
    expect(granted).toBe(true);
    try {
      await query("revoke select on public.product_images from anon");
      if (info.project.name === "chromium") {
        const response = await page.request.get(FEED);
        expect(response.status()).toBe(503);
        expect(response.headers()["cache-control"]).toBe("no-store");
        expect(await response.text()).not.toContain("<rss");
      }
      await login(page);
      await page.goto(SCREEN);
      const main = page.getByRole("main");
      await expect(main.getByTestId("catalog-feed-error")).toContainText("Não conseguimos contar os produtos");
      await expect(main.getByTestId("catalog-feed-count")).toHaveCount(0);
      await expect(main.getByTestId("catalog-feed-url")).toBeVisible();
      await visual(page, info, "google-instagram-erro-de-leitura");
    } finally {
      await query("grant select on public.product_images to anon");
      await dropCatalog(seeded);
    }
  });
});
