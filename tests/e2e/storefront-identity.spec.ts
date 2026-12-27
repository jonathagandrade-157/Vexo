import { expect, test, type Page } from "@playwright/test";

import { addBuyerProduct, fillCheckout, login, query, resetCheckoutRateLimit, seedBuyerProduct, slug, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-222 ordem visual 1 — a loja não perde o tema em nenhuma página da
 * compra, mostra só entrega e pagamento reais, some com seções vazias e
 * usa a fonte de texto. Cada teste muda a loja do laboratório e devolve
 * o estado original no `finally` (workers: 1).
 */
test.describe("identidade da loja na compra", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");
  test.beforeEach(async () => { await resetCheckoutRateLimit(); });

  const shell = (page: Page) => page.locator("[data-storefront]").filter({ visible: true });

  async function expectStoreFrame(page: Page, template: string, theme: "light" | "dark") {
    await expect(shell(page)).toHaveAttribute("data-storefront-template", template);
    await expect(shell(page)).toHaveAttribute("data-theme", theme);
    // 360 px (e qualquer outra largura): nada passa da borda.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    // Fonte de texto, não monoespaçada, nos botões e menus da vitrine.
    const fonts = await shell(page).locator(".font-label").evaluateAll((nodes) => nodes.slice(0, 20).map((n) => getComputedStyle(n).fontFamily));
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) expect(font).not.toMatch(/mono/i);
  }

  for (const [template, theme] of [["commerce", "light"], ["fashion", "dark"]] as const) {
    test(`${template}: tema ${theme === "light" ? "claro" : "escuro"} em home, produto, carrinho, checkout e pedido`, async ({ page }, info) => {
      const errors = watchErrors(page);
      const tid = await tenantId();
      const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
      try {
        const item = await seedBuyerProduct(5);
        await page.goto("/loja/" + slug);
        await expectStoreFrame(page, template, theme);

        await addBuyerProduct(page, item.productSlug);
        await expectStoreFrame(page, template, theme);
        // Foco visível no botão de comprar (teclado).
        const buy = page.getByRole("button", { name: /adicionar ao carrinho/i });
        await buy.focus();
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement!); return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) }; });
        expect(ring.style).not.toBe("none");
        expect(ring.width).toBeGreaterThan(0);

        await page.goto("/loja/" + slug + "/carrinho");
        await expectStoreFrame(page, template, theme);

        await fillCheckout(page);
        await expectStoreFrame(page, template, theme);
        await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
        await expectStoreFrame(page, template, theme);
        await visual(page, info, `identidade-${template}-pedido`);
        expect(errors).toEqual([]);
      } finally {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
      }
    });
  }

  test("produto mostra só entrega e pagamento cadastrados, sem recriar o conteúdo depois de carregar", async ({ page }) => {
    const errors = watchErrors(page);
    const tid = await tenantId();
    const item = await seedBuyerProduct(5);
    const suffix = unique();
    const settings = (await query("select enabled from public.shipping_settings where tenant_id = $1", [tid])).rows[0] as { enabled: boolean } | undefined;
    try {
      // Sem frete configurado: nenhuma linha de entrega; pagamento é o do checkout (WhatsApp, sem Mercado Pago).
      await query("update public.shipping_settings set enabled = false where tenant_id = $1", [tid]);
      await page.goto("/loja/" + slug + "/produto/" + item.productSlug);
      const block = page.getByTestId("product-purchase-info").filter({ visible: true });
      await expect(block.getByTestId("product-purchase-delivery")).toHaveCount(0);
      await expect(block.getByTestId("product-purchase-payment")).toContainText("Pedido pelo WhatsApp, com PIX, dinheiro ou cartão combinados com a loja");
      await expect(block).not.toContainText(/troca|devolu|garantia|selo/i);

      // Com frete ligado e duas modalidades ativas (e uma inativa, que não aparece).
      await query(
        "insert into public.shipping_settings(tenant_id, enabled) values ($1, true) on conflict (tenant_id) do update set enabled = true",
        [tid],
      );
      await query(
        `insert into public.shipping_methods(tenant_id, type, name, price, estimated_days, status, sort_order) values
           ($1, 'flat_rate', $2, 19.9, 5, 'active', 0),
           ($1, 'pickup', $3, 0, null, 'active', 1),
           ($1, 'flat_rate', $4, 9, 2, 'inactive', 2)`,
        [tid, "Correio " + suffix, "Retirada " + suffix, "Inativa " + suffix],
      );
      await page.reload();
      const delivery = block.getByTestId("product-purchase-delivery");
      await expect(delivery).toContainText("Entrega ou retirada");
      await expect(delivery).toContainText(new RegExp(`Correio ${suffix}: R\\$\\s?19,90 · até 5 dias úteis`));
      await expect(delivery).toContainText(`Retirada ${suffix}: grátis`);
      await expect(delivery).not.toContainText("Inativa " + suffix);

      // O bloco e a loja são os mesmos nós depois de a página assentar (nada é refeito no cliente).
      await block.evaluate((n) => { (n as HTMLElement).dataset.e2eMark = "1"; });
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(500);
      await expect(block).toHaveAttribute("data-e2e-mark", "1");
      expect(errors).toEqual([]);
    } finally {
      await query("delete from public.shipping_methods where tenant_id = $1 and name like $2", [tid, "% " + suffix]);
      await query("update public.shipping_settings set enabled = $2 where tenant_id = $1", [tid, settings?.enabled ?? false]);
    }
  });

  test("checkout de loja com frete de R$ 19,90: o resumo só afirma o frete que conhece", async ({ page }) => {
    const errors = watchErrors(page);
    const tid = await tenantId();
    const suffix = unique();
    const settings = (await query("select enabled from public.shipping_settings where tenant_id = $1", [tid])).rows[0] as { enabled: boolean } | undefined;
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    const otherMethods = (await query("select id from public.shipping_methods where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
    try {
      await query("update public.tenants set storefront_template = 'commerce' where id = $1", [tid]);
      await query("update public.shipping_methods set status = 'inactive' where id = any($1::uuid[])", [otherMethods]);
      await query("insert into public.shipping_settings(tenant_id, enabled) values ($1, true) on conflict (tenant_id) do update set enabled = true", [tid]);
      await query(
        `insert into public.shipping_methods(tenant_id, type, name, price, estimated_days, status, sort_order) values
           ($1, 'flat_rate', $2, 19.9, 5, 'active', 0), ($1, 'pickup', $3, 0, null, 'active', 1)`,
        [tid, "Correio " + suffix, "Retirada " + suffix],
      );
      const item = await seedBuyerProduct(5);
      await addBuyerProduct(page, item.productSlug);
      await page.route("**/api/address/cep?*", (route) => route.fulfill({ json: { status: "not_found" } }));
      await page.goto("/loja/" + slug + "/checkout");
      const shipping = page.getByTestId("order-summary-shipping").filter({ visible: true });
      const totalLabel = page.getByTestId("order-summary-total-label").filter({ visible: true });

      // Antes do CEP: nada de "Grátis" nem total definitivo.
      await expect(shipping).toHaveText("Informe o CEP");
      await expect(totalLabel).toHaveText("Total sem frete");

      // Texto de exemplo dos campos legível no tema claro (≥ 4,5:1) e mais claro que o valor digitado.
      const contrast = await page.getByLabel("Nome completo", { exact: true }).evaluate((input) => {
        const parse = (c: string) => (c.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
        const lum = ([r, g, b]: number[]) => {
          const ch = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
          return 0.2126 * ch(r!) + 0.7152 * ch(g!) + 0.0722 * ch(b!);
        };
        const ratio = (a: number[], b: number[]) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
        const bg = parse(getComputedStyle(input).backgroundColor);
        return { placeholder: ratio(parse(getComputedStyle(input, "::placeholder").color), bg), value: ratio(parse(getComputedStyle(input).color), bg) };
      });
      expect(contrast.placeholder).toBeGreaterThanOrEqual(4.5);
      expect(contrast.value).toBeGreaterThan(contrast.placeholder + 3);

      // Com o CEP, a primeira modalidade vem escolhida: R$ 19,90 e total com frete.
      await page.getByLabel("CEP", { exact: true }).fill("01310100");
      await expect(shipping).toHaveText(/^R\$\s?19,90$/);
      await expect(totalLabel).toHaveText("Total");
      // Retirada escolhida: só agora "Grátis".
      await page.getByText("Retirada " + suffix).click();
      await expect(shipping).toHaveText("Grátis");
      await expect(totalLabel).toHaveText("Total");

      // Loja sem frete no checkout: "A combinar com a loja" já antes do CEP.
      await query("update public.shipping_settings set enabled = false where tenant_id = $1", [tid]);
      await page.goto("/loja/" + slug + "/checkout");
      await expect(shipping).toHaveText("A combinar com a loja");
      await expect(totalLabel).toHaveText("Total sem frete");

      // O pedido gravado diz o mesmo: confirmação ("com a loja") e painel ("com o cliente"), total sem frete.
      await fillCheckout(page);
      await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible({ timeout: 30_000 });
      await expect(shipping).toHaveText("A combinar com a loja");
      await expect(totalLabel).toHaveText("Total sem frete");
      const orderId = page.url().match(/pedido\/([0-9a-f-]{36})/)![1]!;
      await login(page);
      await page.goto(`/painel/pedidos/${orderId}`);
      await expect(page.getByTestId("order-shipping-total").filter({ visible: true })).toHaveText("A combinar com o cliente");
      await expect(page.getByTestId("order-total-label").filter({ visible: true })).toHaveText("Total sem frete");
      expect(errors).toEqual([]);
    } finally {
      await query("delete from public.shipping_methods where tenant_id = $1 and name like $2", [tid, "% " + suffix]);
      await query("update public.shipping_methods set status = 'active' where id = any($1::uuid[])", [otherMethods]);
      await query("update public.shipping_settings set enabled = $2 where tenant_id = $1", [tid, settings?.enabled ?? false]);
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
    }
  });

  test("sem categoria a seção some; commerce sem banner mostra o primeiro produto na primeira tela", async ({ page }) => {
    const tid = await tenantId();
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    const categories = (await query("select id from public.categories where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
    const banners = (await query("select id from public.storefront_banners where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
    await seedBuyerProduct(5);
    try {
      await query("update public.categories set status = 'inactive' where id = any($1::uuid[])", [categories]);
      await query("update public.storefront_banners set status = 'inactive' where id = any($1::uuid[])", [banners]);
      for (const template of ["commerce", "editorial", "fashion", "premium", "minimal"]) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        await page.goto("/loja/" + slug);
        await expect(shell(page)).toHaveAttribute("data-storefront-template", template);
        await expect(shell(page).locator("#categorias")).toHaveCount(0);
        await expect(shell(page)).not.toContainText("Em breve, categorias");
        // Nem o menu (desktop ou gaveta do celular) aponta para a seção que não existe.
        await expect(page.locator('a[href$="#categorias"]')).toHaveCount(0);
      }
      await query("update public.tenants set storefront_template = 'commerce' where id = $1", [tid]);
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/loja/" + slug);
      const firstCard = shell(page).getByTestId("storefront-card").first();
      const box = await firstCard.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y).toBeLessThan(800);
      // "Destaques da Coleção" com respiro abaixo do hero, no celular e no desktop.
      for (const size of [{ width: 360, height: 800 }, { width: 1280, height: 800 }]) {
        await page.setViewportSize(size);
        await page.goto("/loja/" + slug);
        const hero = await shell(page).getByTestId("storefront-hero").boundingBox();
        const heading = await shell(page).getByRole("heading", { level: 2, name: "Destaques da Coleção" }).boundingBox();
        expect(heading!.y - (hero!.y + hero!.height), `respiro em ${size.width}px`).toBeGreaterThanOrEqual(32);
      }
      await page.setViewportSize({ width: 360, height: 800 });
      await page.goto("/loja/" + slug);
      expect((await shell(page).getByTestId("storefront-card").first().boundingBox())!.y).toBeLessThan(800);
    } finally {
      await query("update public.categories set status = 'active' where id = any($1::uuid[])", [categories]);
      await query("update public.storefront_banners set status = 'active' where id = any($1::uuid[])", [banners]);
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
    }
  });

  test("cor de apoio: faixa no destaque de Premium, Minimal, Editorial e Fashion só quando a loja escolhe uma", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "uma vez");
    const tid = await tenantId();
    const before = (await query("select storefront_template, secondary_color from public.tenants where id = $1", [tid])).rows[0] as { storefront_template: string; secondary_color: string | null };
    const accent = () => page.getByTestId("storefront-hero").getByTestId("storefront-secondary-accent").evaluate((n) => getComputedStyle(n).backgroundColor);
    try {
      for (const template of ["premium", "minimal", "editorial", "fashion"]) {
        await query("update public.tenants set storefront_template = $2, secondary_color = null where id = $1", [tid, template]);
        await page.goto(`/loja/${slug}`);
        // Sem cor de apoio: transparente, a página fica como era.
        expect(await accent(), `${template} sem cor`).toBe("rgba(0, 0, 0, 0)");
        await query("update public.tenants set secondary_color = '#1E8A4C' where id = $1", [tid]);
        await page.goto(`/loja/${slug}`);
        expect(await accent(), `${template} com cor`).toBe("rgb(30, 138, 76)");
        // Decorativa: nenhum texto do destaque fica sobre ela.
        const stripe = (await page.getByTestId("storefront-hero").getByTestId("storefront-secondary-accent").boundingBox())!;
        const title = (await page.getByTestId("storefront-hero").getByRole("heading", { level: 1 }).boundingBox())!;
        expect(title.y + title.height, template).toBeLessThanOrEqual(stripe.y);
      }
    } finally {
      await query("update public.tenants set storefront_template = $2, secondary_color = $3 where id = $1", [tid, before.storefront_template, before.secondary_color]);
    }
  });
});
