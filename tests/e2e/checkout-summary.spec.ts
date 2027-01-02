import { expect, test, type Locator, type Page } from "@playwright/test";

import { localAuthAdmin } from "./local-auth-mail";
import { addBuyerProduct, query, seedBuyerProduct, slug, tenantId, unique, watchErrors } from "./local-commerce";

// Sem o Supabase local descartável, estes casos não têm banco: o job `e2e` os pula e o `supabase-http` os roda.
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

// PNG sintético 1x1 (cor sólida), enviado só ao storage local descartável.
const SYNTHETIC_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/**
 * JON-222 ordem visual 2 (B e C) — resumo do checkout.
 * B: a partir de lg, resumo e botão acompanham a rolagem, com miniatura em cada linha.
 * C: no celular, resumo recolhido no topo com itens, total e o mesmo rótulo do resumo do fim.
 */
const THEMES = [
  { name: "commerce claro", template: "commerce", color: null },
  { name: "fashion escuro", template: "fashion", color: null },
  { name: "loja amarela", template: "commerce", color: "#FDE047" },
] as const;

async function contrastOf(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const ch = (v: number) => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * ch(r!) + 0.7152 * ch(g!) + 0.0722 * ch(b!);
    };
    let bgEl: Element | null = el;
    let bg = [255, 255, 255];
    while (bgEl) {
      const parts = parse(getComputedStyle(bgEl).backgroundColor);
      if (parts.length >= 3 && (parts.length < 4 || parts[3]! > 0.95)) {
        bg = parts.slice(0, 3);
        break;
      }
      bgEl = bgEl.parentElement;
    }
    const fg = parse(getComputedStyle(el).color).slice(0, 3);
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (a! + 0.05) / (b! + 0.05);
  });
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

async function noDuplicateIds(page: Page) {
  const dupes = await page.evaluate(() => {
    const seen = new Map<string, number>();
    document.querySelectorAll("[id]").forEach((el) => seen.set(el.id, (seen.get(el.id) ?? 0) + 1));
    return [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  });
  expect(dupes).toEqual([]);
}

test.describe("resumo do checkout", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  test("celular: resumo recolhido no topo, mesmo total do fim, muda depois do CEP; desktop: resumo acompanha a rolagem com miniaturas", async ({ page, browser }) => {
    const errors = watchErrors(page);
    const tid = await tenantId();
    const suffix = unique();
    const before = (await query("select storefront_template, primary_color from public.tenants where id = $1", [tid])).rows[0] as {
      storefront_template: string;
      primary_color: string | null;
    };
    const settings = (await query("select enabled from public.shipping_settings where tenant_id = $1", [tid])).rows[0] as { enabled: boolean } | undefined;
    const otherMethods = (await query("select id from public.shipping_methods where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
    try {
      await query("update public.shipping_methods set status = 'inactive' where id = any($1::uuid[])", [otherMethods]);
      await query("insert into public.shipping_settings(tenant_id, enabled) values ($1, true) on conflict (tenant_id) do update set enabled = true", [tid]);
      await query("insert into public.shipping_methods(tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'flat_rate', $2, 19.9, 5, 'active', 0)", [
        tid,
        "Correio " + suffix,
      ]);
      // Um produto com foto cadastrada e um sem foto (substituto).
      const withPhoto = await seedBuyerProduct(5);
      const photoPath = `${tid}/products/${withPhoto.productId}/e2e-resumo.png`;
      const upload = await localAuthAdmin().storage.from("product-media").upload(photoPath, SYNTHETIC_PNG, { contentType: "image/png", upsert: true });
      expect(upload.error).toBeNull();
      await query("update public.products set main_image = $2 where id = $1", [withPhoto.productId, photoPath]);
      const withoutPhoto = await seedBuyerProduct(5);
      await addBuyerProduct(page, withPhoto.productSlug);
      await addBuyerProduct(page, withoutPhoto.productSlug);
      await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));

      for (const theme of THEMES) {
        await query("update public.tenants set storefront_template = $2, primary_color = $3 where id = $1", [tid, theme.template, theme.color]);

        // C — celular.
        for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
          await page.setViewportSize(size);
          await page.goto(`/loja/${slug}/checkout`);
          const mini = page.getByTestId("checkout-mini-summary");
          const summary = mini.locator("summary");
          await expect(mini, `${theme.name} ${size.width}px`).toBeVisible();
          // No topo: antes do primeiro campo do formulário.
          const miniBox = (await mini.boundingBox())!;
          expect(miniBox.y).toBeLessThan((await page.getByLabel("Nome completo", { exact: true }).boundingBox())!.y);
          expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          await expect(page.getByTestId("checkout-mini-summary-count")).toHaveText("2 itens");
          const label = page.getByTestId("checkout-mini-summary-total-label");
          const total = page.getByTestId("checkout-mini-summary-total");
          const bottomLabel = page.getByTestId("order-summary-total-label");
          await expect(label).toHaveText("Total sem frete");
          await expect(total).toHaveText(/^R\$\s?240,00$/);
          await expect(bottomLabel).toHaveText("Total sem frete");
          for (const el of [label, total, page.getByTestId("checkout-mini-summary-count")]) {
            expect(await contrastOf(el), `${theme.name} ${size.width}px contraste`).toBeGreaterThanOrEqual(4.5);
          }

          // Fechado por padrão; teclado abre, foco visível, estado nativo (aberto/fechado) para o leitor de tela.
          await expect(mini).not.toHaveAttribute("open", "");
          await expect(mini.getByTestId("order-summary-thumb").first()).toBeHidden();
          await summary.focus();
          await page.keyboard.press("Enter");
          await expect(mini).toHaveAttribute("open", "");
          expect(await summary.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
          await expect(mini.getByTestId("order-summary-thumb")).toHaveCount(2);
          await expect(mini.getByText(withPhoto.name)).toBeVisible();
          await expect(mini.getByText(withoutPhoto.name)).toBeVisible();
          await summary.click();
          await expect(mini).not.toHaveAttribute("open", "");

          // Depois do CEP: o total do topo muda junto com o do fim, com o mesmo rótulo.
          await page.getByLabel("CEP", { exact: true }).fill("01310100");
          await expect(label).toHaveText("Total");
          await expect(total).toHaveText(/^R\$\s?259,90$/);
          await expect(bottomLabel).toHaveText("Total");
          expect(await total.textContent()).toBe(await page.locator("[data-testid=order-summary-total-label] + span").textContent());

          await noHorizontalScroll(page);
          await noDuplicateIds(page);
          await expect(page.getByTestId("order-summary-shipping")).toHaveCount(1);
        }

        // B — computador.
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.goto(`/loja/${slug}/checkout`);
        await expect(page.getByTestId("checkout-mini-summary")).toBeHidden();
        const column = page.getByTestId("checkout-summary-column");
        await expect(column.getByTestId("order-summary-thumb")).toHaveCount(2);
        await expect(column.getByTestId("order-summary-thumb-empty")).toHaveCount(1);
        await expect(column.locator('[data-testid="order-summary-thumb"] img')).toHaveAttribute("alt", "");
        // Rola até o fim do formulário (o comprador no último campo): a coluna direita não pode ficar vazia.
        await page.evaluate(() => {
          const form = document.querySelector("[data-testid=checkout-summary-column]")!.closest("form")!;
          window.scrollTo(0, form.getBoundingClientRect().bottom + window.scrollY - window.innerHeight);
        });
        await page.waitForTimeout(150);
        expect(await page.evaluate(() => window.scrollY), `${theme.name}: a página rolou`).toBeGreaterThan(300);
        const headerBottom = await page.locator("header").first().evaluate((el) => el.getBoundingClientRect().bottom);
        const columnTop = await column.evaluate((el) => el.getBoundingClientRect().top);
        expect(columnTop, `${theme.name}: resumo abaixo do cabeçalho`).toBeGreaterThanOrEqual(headerBottom);
        expect(columnTop, `${theme.name}: resumo na tela depois de rolar`).toBeLessThan(720);
        await expect(column.getByRole("button", { name: /Finalizar pedido|Continuar no WhatsApp/ })).toBeInViewport();
        await noHorizontalScroll(page);

        // Resumo mais alto que a tela: a coluna rola e o botão continua alcançável.
        await page.setViewportSize({ width: 1280, height: 420 });
        await page.goto(`/loja/${slug}/checkout`);
        expect(await column.evaluate((el) => el.scrollHeight > el.clientHeight), `${theme.name}: coluna com rolagem própria`).toBe(true);
        const button = column.getByRole("button", { name: /Finalizar pedido|Continuar no WhatsApp/ });
        await button.scrollIntoViewIfNeeded();
        await expect(button).toBeInViewport();
      }

      // Sem JavaScript, o <details> nativo abre e fecha.
      const noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 }, storageState: await page.context().storageState() });
      const plain = await noJs.newPage();
      await plain.goto(`/loja/${slug}/checkout`);
      const mini = plain.getByTestId("checkout-mini-summary");
      await expect(plain.getByTestId("checkout-mini-summary-count")).toHaveText("2 itens");
      await mini.locator("summary").click();
      await expect(mini).toHaveAttribute("open", "");
      await expect(mini.getByText(withPhoto.name)).toBeVisible();
      await noJs.close();

      expect(errors).toEqual([]);
    } finally {
      await query("delete from public.shipping_methods where tenant_id = $1 and name like $2", [tid, "% " + suffix]);
      await query("update public.shipping_methods set status = 'active' where id = any($1::uuid[])", [otherMethods]);
      await query("update public.shipping_settings set enabled = $2 where tenant_id = $1", [tid, settings?.enabled ?? false]);
      await query("update public.tenants set storefront_template = $2, primary_color = $3 where id = $1", [tid, before.storefront_template, before.primary_color]);
    }
  });
});
