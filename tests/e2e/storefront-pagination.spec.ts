import { expect, test, type Page } from "@playwright/test";

import { query, slug, tenantId, watchErrors } from "./local-commerce";

/**
 * JON-222 visual 4 (item D) — lista paginada no servidor, 24 por página, com
 * mais de 1.000 produtos sintéticos (o teto de linhas da API local é 1.000).
 * Total real; ordem, categoria e busca valem para o catálogo inteiro antes do
 * corte; links de página funcionam sem JavaScript e mantêm os filtros; trocar
 * um filtro volta à página 1; página fora do intervalo mostra a última.
 */

const TOTAL = 1200;

function money(text: string): number {
  return Number(text.replace(/[^\d,]/g, "").replace(",", "."));
}

/** Preço cobrado de cada card da lista (o primeiro valor: promocional quando houver). */
async function listPrices(page: Page): Promise<number[]> {
  const texts = await page.locator("#produtos").getByTestId("storefront-card-price").evaluateAll((nodes) => nodes.map((n) => n.querySelector("span")?.textContent ?? ""));
  return texts.map(money);
}

test.describe("lista paginada da vitrine", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "uma vez, com larguras no próprio teste"));

  test("mais de 1.000 produtos: total real, 24 por página, ordem antes do corte, filtros nos links e sem JavaScript", async ({ page, browser }) => {
    test.setTimeout(240000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const tag = "pag" + Date.now().toString(36);
    const cats = (
      await query("insert into public.categories(tenant_id, name, slug, status) select $1, 'Paginada ' || g, $2 || '-' || g, 'active' from generate_series(1, 3) g order by g returning id, slug", [tid, tag])
    ).rows as { id: string; slug: string }[];
    await query(
      `insert into public.products(tenant_id, name, slug, price, promotional_price, status, category_id, created_at)
       select $1, 'Item ' || $2 || ' ' || lpad(g::text, 4, '0'), $2 || '-' || g, 10 + (g * 37 % 990),
              case when g % 7 = 0 then round((10 + (g * 37 % 990)) * 0.5, 2) end,
              'active', ($3::uuid[])[1 + g % 3], now() - (g || ' seconds')::interval
       from generate_series(1, $4::int) g`,
      [tid, tag, cats.map((c) => c.id), TOTAL],
    );
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    try {
      await query("update public.tenants set storefront_template = 'commerce' where id = $1", [tid]);
      const catalog = (await query("select count(*)::int n from public.products where tenant_id = $1 and status = 'active'", [tid])).rows[0].n as number;
      expect(catalog).toBeGreaterThan(1000);
      const label = (n: number) => `${new Intl.NumberFormat("pt-BR").format(n)} produtos`;
      const list = page.locator("#produtos");
      const pager = page.getByTestId("listing-pagination");

      // Página inicial: total real (acima do teto de 1.000) e só 24 cards na lista.
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/loja/${slug}`);
      await expect(page.getByTestId("listing-count")).toHaveText(label(catalog));
      await expect(list.getByTestId("storefront-card")).toHaveCount(24);
      await expect(page.getByTestId("listing-page-status")).toHaveText(`Página 1 de ${Math.ceil(catalog / 24)}`);

      // Busca no catálogo inteiro: os 1.200 (não 1.000) e página 2 mantendo a busca.
      await page.goto(`/loja/${slug}?q=${tag}`);
      await expect(page.getByTestId("listing-count")).toHaveText(label(TOTAL));
      await expect(list.getByTestId("storefront-card")).toHaveCount(24);
      await expect(pager.getByRole("link", { name: "Página 2", exact: true })).toHaveAttribute("href", `/loja/${slug}?q=${tag}&pagina=2#produtos`);

      // Categoria: só ela, total real.
      await page.goto(`/loja/${slug}?categoria=${cats[0]!.slug}`);
      await expect(page.getByTestId("listing-count")).toHaveText(label(TOTAL / 3));

      // Menor preço no catálogo inteiro (preço cobrado), em ordem através das páginas.
      const min = Number((await query("select min(effective_price) m from public.products where tenant_id = $1 and status = 'active' and slug like $2", [tid, tag + "-%"])).rows[0].m);
      await page.goto(`/loja/${slug}?q=${tag}&ordem=menor-preco`);
      const first = await listPrices(page);
      expect(first[0]).toBe(min);
      expect(first).toEqual([...first].sort((a, b) => a - b));
      await pager.getByRole("link", { name: "Página 2", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`\\?q=${tag}&ordem=menor-preco&pagina=2`));
      const second = await listPrices(page);
      expect(second[0]).toBeGreaterThanOrEqual(first.at(-1)!);
      await page.goto(`/loja/${slug}?q=${tag}&ordem=maior-preco&pagina=3`);
      const desc = await listPrices(page);
      expect(desc).toEqual([...desc].sort((a, b) => b - a));

      // Trocar a ordem na página 3 volta para a 1 (o formulário não leva `pagina`).
      await Promise.all([page.waitForURL(/ordem=nome/), page.getByLabel("Ordenar por").selectOption("nome")]);
      expect(new URL(page.url()).searchParams.get("pagina")).toBeNull();
      await expect(page.getByTestId("listing-page-status")).toHaveText("Página 1 de 50");

      // Página fora do intervalo: a última, sem erro.
      await page.goto(`/loja/${slug}?q=${tag}&pagina=999`);
      await expect(page.getByTestId("listing-page-status")).toHaveText("Página 50 de 50");
      await expect(list.getByTestId("storefront-card")).toHaveCount(24);
      await page.goto(`/loja/${slug}?q=${tag}&pagina=abc`);
      await expect(page.getByTestId("listing-page-status")).toHaveText("Página 1 de 50");

      // Celular: alvos de 44 px nas páginas.
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto(`/loja/${slug}?q=${tag}&pagina=2`);
      for (const box of await pager.locator("a, [aria-current=page]").evaluateAll((n) => n.map((e) => e.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);

      // Sem JavaScript: link de página comum, mantém busca e ordem.
      const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } });
      try {
        const plain = await context.newPage();
        await plain.goto(`/loja/${slug}?q=${tag}&ordem=maior-preco`);
        await plain.getByTestId("listing-pagination").getByRole("link", { name: "Próxima" }).click();
        await expect(plain).toHaveURL(new RegExp(`\\?q=${tag}&ordem=maior-preco&pagina=2`));
        await expect(plain.getByTestId("listing-page-status")).toHaveText("Página 2 de 50");
        await expect(plain.locator("#produtos").getByTestId("storefront-card")).toHaveCount(24);
      } finally {
        await context.close();
      }
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
      await query("delete from public.products where tenant_id = $1 and slug like $2", [tid, tag + "-%"]);
      await query("delete from public.categories where id = any($1::uuid[])", [cats.map((c) => c.id)]);
    }
  });
});
