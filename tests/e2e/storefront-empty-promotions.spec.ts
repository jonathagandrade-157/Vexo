import { expect, test } from "@playwright/test";

import { query, seedBuyerProduct, slug, tenantId } from "./local-commerce";

/**
 * JON-222 visual 4 (correção do item A) — sem promoção ativa, nenhum modelo
 * mostra "Nenhuma promoção no momento." nem o link "Promoções" (que levava a
 * uma seção vazia), na página inicial e nas demais páginas da loja. Com uma
 * promoção, seção e link voltam.
 */

const TEMPLATES = ["commerce", "premium", "minimal", "editorial", "fashion", "mercado", "tecnologia", "beleza"] as const;

test.describe("loja sem promoção", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "uma vez; larguras no próprio teste"));

  test("8 modelos: sem seção vazia nem link 'Promoções'; com promoção, os dois voltam", async ({ page }) => {
    test.setTimeout(180000);
    const tid = await tenantId();
    const product = await seedBuyerProduct(3);
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    // Os testes rodam um de cada vez: tira as promoções da loja e devolve no fim.
    const promos = (
      await query("update public.products p set promotional_price = null from (select id, promotional_price from public.products where tenant_id = $1 and promotional_price is not null) old where p.id = old.id returning p.id, old.promotional_price", [tid])
    ).rows as { id: string; promotional_price: string }[];
    const promoLink = (scope: ReturnType<typeof page.locator>) => scope.getByRole("link", { name: "Promoções", exact: true });
    try {
      for (const template of TEMPLATES) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          await page.goto(`/loja/${slug}`);
          const label = `${template} ${width}`;
          await expect(page.locator("main").first(), label).toBeVisible();
          await expect(page.getByText("Nenhuma promoção", { exact: false }), label).toHaveCount(0);
          await expect(page.locator("#promocoes"), label).toHaveCount(0);
          await expect(promoLink(page.locator("body")), label).toHaveCount(0);
        }
      }
      // Fora da página inicial o cabeçalho também não oferece o link.
      await page.goto(`/loja/${slug}/carrinho`);
      await expect(promoLink(page.locator("body"))).toHaveCount(0);

      await query("update public.products set promotional_price = round(price * 0.8, 2) where id = $1", [product.productId]);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`/loja/${slug}`);
      await expect(page.locator("#promocoes")).toBeVisible();
      await expect(promoLink(page.locator("header").first()).first()).toHaveAttribute("href", /#promocoes$/);
      await page.goto(`/loja/${slug}/carrinho`);
      await expect(promoLink(page.locator("header").first()).first()).toBeAttached();
    } finally {
      await query("update public.products set promotional_price = null where id = $1", [product.productId]);
      for (const row of promos) await query("update public.products set promotional_price = $2 where id = $1", [row.id, row.promotional_price]);
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
    }
  });
});
