/**
 * JON-222 visual 5, parte D (JON-265: Inter e JetBrains Mono viraram Geist e Geist Mono): no painel do
 * lojista, menus, botões e rótulos usam Geist; a monoespaçada (Geist Mono) fica só em códigos (aqui, o código do cupom e
 * o número do pedido). Textos que mudam de largura não criam rolagem lateral.
 */
import { expect, test } from "@playwright/test";

import { addBuyerProduct, fillCheckout, login, query, resetCheckoutRateLimit, seedBuyerProduct, tenantId, unique } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

test("painel em Geist, códigos em Geist Mono, sem rolagem lateral a 360 px", async ({ page }) => {
  const code = ("FONTE" + unique()).toUpperCase();
  await query("insert into public.coupons (tenant_id, code, kind, percent_off) values ($1, $2, 'percent', 10)", [await tenantId(), code]);
  await resetCheckoutRateLimit();
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();

  await login(page);
  await page.goto("/painel/cupons");
  const card = page.getByTestId("coupon-card").filter({ hasText: code });
  expect(await card.getByTestId("coupon-card-code").evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/Geist.?Mono/i);
  expect(await card.getByTestId("coupon-link-toggle").evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/Geist/i);
  expect(await card.getByTestId("coupon-link-toggle").evaluate((element) => getComputedStyle(element).fontFamily)).not.toMatch(/mono/i);

  await page.goto("/painel/pedidos");
  const number = page.locator("td.font-mono, span.font-mono").first();
  expect(await number.evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/Geist.?Mono/i);

  // Itens do menu lateral (font-label) em Geist.
  await page.setViewportSize({ width: 1280, height: 800 });
  const navLabel = page.getByTestId("panel-sidebar").locator(".font-label").first();
  expect(await navLabel.evaluate((element) => getComputedStyle(element).fontFamily)).toMatch(/Geist(?!.?Mono)/i);

  await page.setViewportSize({ width: 360, height: 780 });
  for (const path of ["/painel", "/painel/pedidos", "/painel/produtos", "/painel/cupons"]) {
    await page.goto(path);
    await expect(page.locator("main").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
  }
});
