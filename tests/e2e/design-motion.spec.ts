import { expect, test, type Page } from "@playwright/test";

import { login, query, slug, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-266 (parte B) — movimento e gaveta, no navegador, em movimento normal e reduzido:
 *  - gaveta de categorias no celular (vaul): abre com a duração do token (200 ms), navega, fecha; no computador só os chips;
 *  - aviso com "Desfazer" depois de mudar o status em lote (sonner): desfaz exatamente os produtos do lote;
 *  - com `prefers-reduced-motion`, a gaveta e o aviso não animam.
 */
test.describe("movimento: gaveta de categorias e desfazer", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  const MODES = [
    { name: "movimento normal", reduced: false },
    { name: "movimento reduzido", reduced: true },
  ] as const;

  async function seedCategories(tid: string, tag: string, count: number) {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(
        (
          await query("insert into public.categories(tenant_id, name, slug, status) values ($1, $2, $3, 'active') returning id", [tid, `Gaveta ${i} ${tag}`, `gaveta-${i}-${tag}`])
        ).rows[0].id as string,
      );
    }
    return ids;
  }

  const transitionSeconds = (page: Page, selector: string) =>
    page.locator(selector).first().evaluate((el) => Number.parseFloat(getComputedStyle(el).transitionDuration.split(",")[0]!));

  for (const mode of MODES) {
    test(`gaveta de categorias no celular, chips no computador (${mode.name})`, async ({ page }) => {
      test.setTimeout(120_000);
      const errors = watchErrors(page);
      const tid = await tenantId();
      const tag = unique();
      const ids = await seedCategories(tid, tag, 8);
      try {
        await page.emulateMedia({ reducedMotion: mode.reduced ? "reduce" : "no-preference" });
        await page.setViewportSize({ width: 360, height: 800 });
        await page.goto(`/loja/${slug}?todos=1`);
        const button = page.getByRole("main").getByTestId("results-filter-button");
        await expect(button).toBeVisible();
        await expect(page.getByRole("main").getByTestId("results-categories")).toBeHidden();
        await button.click();
        const sheet = page.getByRole("dialog", { name: "Categorias" });
        await expect(sheet).toBeVisible();
        const seconds = await transitionSeconds(page, "[data-vaul-drawer]");
        if (mode.reduced) expect(seconds, "gaveta instantânea").toBeLessThan(0.001);
        else expect(seconds, "gaveta no token --dur-enter (200 ms), não nos 500 ms do vaul").toBeCloseTo(0.2, 2);
        for (const link of await sheet.getByRole("link").all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);

        // Esc fecha e devolve o foco ao botão; abrir de novo e escolher uma categoria navega e fecha.
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
        await expect(button).toBeFocused();
        await button.click();
        await Promise.all([page.waitForURL(new RegExp(`categoria=gaveta-3-${tag}`)), page.getByRole("dialog", { name: "Categorias" }).getByRole("link", { name: `Gaveta 3 ${tag}` }).click()]);
        await expect(page.getByRole("dialog", { name: "Categorias" })).toBeHidden();
        await expect(page.getByRole("main").getByTestId("storefront-results").getByRole("heading", { level: 1 })).toHaveText(`Gaveta 3 ${tag}`);
        await expect(page.getByRole("main").getByTestId("results-filter-button")).toContainText(`Gaveta 3 ${tag}`);

        await page.setViewportSize({ width: 1280, height: 800 });
        await expect(page.getByRole("main").getByTestId("results-filter-button")).toBeHidden();
        await expect(page.getByRole("main").getByTestId("results-categories")).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        await query("delete from public.categories where id = any($1::uuid[])", [ids]);
      }
    });

    test(`mudar o status em lote avisa e o Desfazer devolve o lote (${mode.name})`, async ({ page, isMobile }) => {
      test.setTimeout(150_000);
      const errors = watchErrors(page);
      const tid = await tenantId();
      const tag = unique();
      const make = async (name: string) => {
        const id = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,50,'active') returning id", [tid, `${name} ${tag}`, `desfazer-${name}-${tag}`.toLowerCase()])).rows[0].id as string;
        await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,5)", [tid, id]);
        return id;
      };
      const a = await make("Abajur");
      const b = await make("Biombo");
      try {
        await page.emulateMedia({ reducedMotion: mode.reduced ? "reduce" : "no-preference" });
        await login(page);
        await page.goto("/painel/produtos");
        const card = (id: string) => page.locator(`[data-testid="catalog-card"][data-product-id="${id}"]`);
        for (const id of [a, b]) {
          const select = card(id).getByTestId("catalog-card-select");
          if (isMobile) await select.tap();
          else await select.click();
        }
        await expect(page.getByRole("main").getByTestId("catalog-selected-count")).toHaveText("2 selecionados");
        await page.getByRole("main").getByTestId("catalog-batch-deactivate").click();
        await expect(card(a).getByTestId("catalog-card-status")).toHaveText("Inativo");
        await expect(card(b).getByTestId("catalog-card-status")).toHaveText("Inativo");

        const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Status de 2 produtos alterado" });
        await expect(toast).toBeVisible();
        const seconds = await transitionSeconds(page, "[data-sonner-toast]");
        if (mode.reduced) expect(seconds, "aviso instantâneo").toBeLessThan(0.001);
        else expect(seconds, "aviso no token --dur-enter").toBeCloseTo(0.2, 2);

        await toast.getByRole("button", { name: "Desfazer" }).click();
        await expect(card(a).getByTestId("catalog-card-status")).toHaveText("Ativo");
        await expect(card(b).getByTestId("catalog-card-status")).toHaveText("Ativo");
        // A tela já mostra o resultado no toque (atualização otimista, JON-266 D); o banco é a prova final, depois que o servidor assenta.
        await expect
          .poll(async () => (await query("select count(*)::int as n from public.products where id = any($1::uuid[]) and status = 'active'", [[a, b]])).rows[0].n)
          .toBe(2);
        // Desfazer não gera outro aviso de desfazer (sem corrente infinita).
        await expect(page.locator("[data-sonner-toast]").filter({ hasText: "alterado" })).toHaveCount(0, { timeout: 4000 });
        expect(errors).toEqual([]);
      } finally {
        await query("delete from public.products where id = any($1::uuid[])", [[a, b]]);
      }
    });
  }
});
