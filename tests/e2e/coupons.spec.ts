import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { addBuyerProduct, fillCheckout, login, query, resetCheckoutRateLimit, seedBuyerProduct, slug, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-222 Vendas 1 — cupom de desconto, parte 3 (telas).
 * Loja: "Tem um cupom?" no carrinho e no checkout, linha "Desconto (CÓDIGO)",
 * novo total e aviso quando o carrinho muda e o cupom deixa de valer.
 * Painel: estado vazio, criação, código repetido, limites, pausa e usos.
 * Tudo no banco local descartável, com dados sintéticos.
 */

async function seedCoupon(fields: { kind?: "percent" | "fixed" | "free_shipping"; percentOff?: number; amountOff?: number; minSubtotal?: number } = {}) {
  const code = ("E2E" + unique()).toUpperCase();
  const kind = fields.kind ?? "percent";
  await query(
    "insert into public.coupons (tenant_id, code, kind, percent_off, amount_off, min_subtotal) values ($1, $2, $3, $4, $5, $6)",
    [await tenantId(), code, kind, kind === "percent" ? (fields.percentOff ?? 10) : null, kind === "fixed" ? (fields.amountOff ?? 10) : null, fields.minSubtotal ?? 0],
  );
  return code;
}

async function resetCouponRateLimit() {
  await query("delete from public.rate_limit_counters where key like 'coupon:%'");
}

async function capture(page: Page, info: TestInfo, label: string) {
  const dir = process.env.E2E_CAPTURE_DIR;
  const file = dir ? path.join(dir, label + ".png") : info.outputPath(label + ".png");
  if (dir) mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const cartCoupon = (page: Page) => page.getByTestId("coupon-field");

async function applyCoupon(page: Page, code: string) {
  const toggle = page.getByTestId("coupon-toggle");
  if (!(await page.getByTestId("coupon-input").isVisible())) await toggle.click();
  await page.getByTestId("coupon-input").fill(code);
  await page.getByTestId("coupon-apply").click();
}

test.describe("cupom: comprador", () => {
  test.beforeEach(async () => {
    await resetCheckoutRateLimit();
    await resetCouponRateLimit();
  });

  test("erro, mínimo, desconto, aviso quando o carrinho muda e pedido com o desconto", async ({ page }) => {
    const errors = watchErrors(page);
    const code = await seedCoupon({ percentOff: 10, minSubtotal: 200 });
    const item = await seedBuyerProduct(10);
    await addBuyerProduct(page, item.productSlug);

    await page.goto("/loja/" + slug + "/carrinho");
    await expect(cartCoupon(page)).toBeVisible();
    // Recolhido por padrão: o botão de compra continua sendo o destaque.
    await expect(page.getByTestId("coupon-input")).toBeHidden();

    await applyCoupon(page, "NAOEXISTE1");
    await expect(page.getByTestId("coupon-error")).toHaveText("Cupom inválido. Confira o código.");
    await expect(page.getByTestId("coupon-input")).toHaveAttribute("aria-invalid", "true");

    await applyCoupon(page, code.toLowerCase());
    await expect(page.getByTestId("coupon-error")).toHaveText(/a partir de R\$\s200,00 em produtos/);
    await expect(page.getByTestId("cart-discount")).toHaveCount(0);

    // Carrinho com 240,00: o cupom vale (digitado em minúsculas, normalizado).
    await page.getByRole("button", { name: "Aumentar quantidade" }).click();
    await expect(page.getByText(/2 itens/)).toBeVisible();
    await applyCoupon(page, code.toLowerCase());
    await expect(page.getByTestId("coupon-applied")).toContainText(code + " aplicado");
    await expect(page.getByTestId("cart-discount")).toContainText(`Desconto (${code})`);
    await expect(page.getByTestId("cart-discount")).toContainText(/R\$\s24,00/);
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s216,00/);

    // O carrinho mudou para 120,00: o cupom deixa de valer e a tela avisa por quê.
    await page.getByRole("button", { name: "Diminuir quantidade" }).click();
    await expect(page.getByTestId("coupon-warning")).toContainText(`O cupom ${code} deixou de valer`);
    await expect(page.getByTestId("coupon-warning")).toContainText(/a partir de R\$\s200,00/);
    await expect(page.getByTestId("cart-discount")).toHaveCount(0);

    // Voltou a cumprir a regra: o desconto volta sozinho.
    await page.getByRole("button", { name: "Aumentar quantidade" }).click();
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s216,00/);
    await expect(page.getByTestId("coupon-warning")).toHaveCount(0);

    // Checkout: mesma linha de desconto e o pedido grava o desconto conferido no banco.
    const email = await fillCheckout(page);
    await expect(page.getByTestId("order-summary-discount")).toContainText(`Desconto (${code})`);
    await expect(page.getByTestId("order-summary-discount")).toContainText(/R\$\s24,00/);
    await expect(page.getByTestId("coupon-applied")).toContainText(code);
    await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    const order = (await query("select subtotal, discount_total, coupon_code from public.orders where customer_email = $1", [email])).rows[0];
    expect(order).toEqual({ subtotal: "240.00", discount_total: "24.00", coupon_code: code });
    expect(errors).toEqual([]);
  });

  test("remover o cupom volta ao total sem desconto", async ({ page }) => {
    const code = await seedCoupon({ kind: "fixed", amountOff: 15 });
    const item = await seedBuyerProduct(10);
    await addBuyerProduct(page, item.productSlug);
    await page.goto("/loja/" + slug + "/carrinho");
    await applyCoupon(page, code);
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s105,00/);
    await page.getByTestId("coupon-remove").click();
    await expect(page.getByTestId("cart-discount")).toHaveCount(0);
    await expect(page.getByTestId("coupon-toggle")).toBeVisible();
    await page.goto("/loja/" + slug + "/checkout");
    await expect(page.getByTestId("order-summary-discount")).toHaveCount(0);
  });
});

test.describe("cupom: painel", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "o painel tem um único estado por loja"));

  test("estado vazio na loja sem cupons", async ({ page }) => {
    const other = (JSON.parse(process.env.E2E_ROLE_EMAILS ?? "{}") as Record<string, string>).OTHER_OWNER;
    test.skip(!other, "conta da outra loja indisponível");
    await login(page, other);
    await page.goto("/painel/cupons");
    await expect(page.getByRole("heading", { name: "Cupons", exact: true })).toBeVisible();
    await expect(page.getByText("Nenhum cupom ainda")).toBeVisible();
    await expect(page.getByTestId("coupon-create-form")).toBeVisible();
  });

  test("criação, código repetido, limites, pausa e usos", async ({ page }) => {
    const errors = watchErrors(page);
    await login(page);
    await expect(page.getByRole("link", { name: "Cupons" }).first()).toBeAttached();
    await page.goto("/painel/cupons");
    const code = ("PAINEL" + unique()).toUpperCase().slice(0, 20);

    if (!(await page.getByTestId("coupon-create-form").isVisible())) await page.getByTestId("coupon-new-toggle").click();
    await page.getByTestId("coupon-form-code").fill(code);
    await page.getByTestId("coupon-form-percentOff").fill("0");
    await page.getByTestId("coupon-form-save").click();
    await expect(page.getByTestId("coupon-form-message")).toHaveText("Confira os campos destacados.");
    await expect(page.getByText("Use um percentual maior que zero.")).toBeVisible();

    await page.getByTestId("coupon-form-percentOff").fill("12,5".replace(",", "."));
    await page.getByTestId("coupon-form-minSubtotal").fill("50");
    await page.getByTestId("coupon-form-usageLimit").fill("3");
    await page.getByTestId("coupon-form-save").click();
    await expect(page.getByTestId("coupon-form-message")).toHaveText(`Cupom ${code} criado.`);
    const card = page.getByTestId("coupon-card").filter({ hasText: code });
    await expect(card).toBeVisible();
    await expect(card.getByTestId("coupon-card-state")).toHaveText("Ativo");
    await expect(card).toContainText("12,5% de desconto · a partir de R$");
    await expect(card.getByTestId("coupon-card-uses")).toHaveText("0 de 3");

    await page.getByTestId("coupon-form-code").fill(code.toLowerCase());
    await page.getByTestId("coupon-form-percentOff").fill("5");
    await page.getByTestId("coupon-form-save").click();
    await expect(page.getByTestId("coupon-form-message")).toHaveText("Já existe um cupom com esse código.");

    // Dois usos reservados: o limite não pode descer abaixo disso.
    await query("update public.coupons set uses_count = 2 where tenant_id = $1 and code = $2", [await tenantId(), code]);
    await page.reload();
    await card.getByTestId("coupon-limits-toggle").click();
    await card.getByTestId("coupon-limits-usageLimit").fill("1");
    await card.getByTestId("coupon-limits-save").click();
    await expect(card.getByTestId("coupon-card-message")).toHaveText("O limite total não pode ficar abaixo dos usos já feitos.");
    await card.getByTestId("coupon-limits-usageLimit").fill("10");
    await card.getByTestId("coupon-limits-perCustomerLimit").fill("1");
    await card.getByTestId("coupon-limits-save").click();
    await expect(card.getByTestId("coupon-card-message")).toHaveText(`Limites do cupom ${code} salvos.`);
    await expect(card.getByTestId("coupon-card-uses")).toHaveText("2 de 10 · 1 por cliente");

    await card.getByTestId("coupon-toggle-status").click();
    await expect(card.getByTestId("coupon-card-state")).toHaveText("Pausado");
    await expect(card.getByTestId("coupon-toggle-status")).toHaveText("Reativar");
    await card.getByTestId("coupon-toggle-status").click();
    await expect(card.getByTestId("coupon-card-state")).toHaveText("Ativo");

    const audit = (
      await query(
        "select action from public.audit_logs where tenant_id = $1 and resource_type = 'coupons' and resource_id = (select id::text from public.coupons where tenant_id = $1 and code = $2) order by created_at",
        [await tenantId(), code],
      )
    ).rows.map((r) => r.action);
    expect(audit).toEqual(["COUPON_CREATED", "COUPON_UPDATED", "COUPON_PAUSED", "COUPON_ACTIVATED"]);
    expect(errors).toEqual([]);
  });
});

test.describe("cupom: capturas 360, 390 e 1280", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  for (const width of [360, 390, 1280]) {
    test(`carrinho, checkout e painel em ${width}px`, async ({ page }, info) => {
      await resetCheckoutRateLimit();
      await resetCouponRateLimit();
      await page.setViewportSize({ width, height: width < 800 ? 800 : 900 });
      const code = await seedCoupon({ percentOff: 15 });
      const item = await seedBuyerProduct(10);
      await addBuyerProduct(page, item.productSlug);

      await page.goto("/loja/" + slug + "/carrinho");
      await applyCoupon(page, "ERRADO123");
      await expect(page.getByTestId("coupon-error")).toBeVisible();
      await noHorizontalScroll(page);
      await capture(page, info, `cupom-carrinho-erro-${width}`);

      await applyCoupon(page, code);
      await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s102,00/);
      await noHorizontalScroll(page);
      await capture(page, info, `cupom-carrinho-ok-${width}`);

      await page.goto("/loja/" + slug + "/checkout");
      await expect(page.getByTestId("order-summary-discount")).toContainText(`Desconto (${code})`);
      if (width < 1024) await page.getByTestId("checkout-mini-summary").locator("summary").click();
      await noHorizontalScroll(page);
      await capture(page, info, `cupom-checkout-${width}`);

      await login(page);
      await page.goto("/painel/cupons");
      await expect(page.getByTestId("coupon-card").first()).toBeVisible();
      await noHorizontalScroll(page);
      await capture(page, info, `cupom-painel-${width}`);
    });
  }
});
