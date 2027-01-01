import { mkdirSync } from "node:fs";
import path from "node:path";

import { chromium, expect, test, type Page, type TestInfo } from "@playwright/test";

import { addBuyerProduct, fillCheckout, hydrated, login, query, resetCheckoutRateLimit, seedBuyerProduct, slug, tenantId, unique, watchErrors } from "./local-commerce";

// Sem o Supabase local descartável, estes casos não têm banco: o job `e2e` os pula e o `supabase-http` os roda.
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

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

/** Espera as transições (setas que giram ao abrir) terminarem antes da foto. */
async function animationsSettled(page: Page) {
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
}

async function capture(page: Page, info: TestInfo, label: string) {
  await animationsSettled(page);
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

    // Abaixo do mínimo não é erro: o código fica guardado e o aviso neutro diz quanto falta.
    await applyCoupon(page, code.toLowerCase());
    await expect(page.getByTestId("coupon-applied")).toContainText(code + " guardado");
    await expect(page.getByTestId("coupon-warning")).toHaveText(new RegExp(`Faltam R\\$\\s80,00 em produtos para usar o cupom ${code}\\.`));
    await expect(page.getByTestId("coupon-warning")).toHaveAttribute("data-tone", "neutral");
    await expect(page.getByTestId("coupon-error")).toHaveCount(0);
    await expect(page.getByTestId("cart-discount")).toHaveCount(0);

    // Carrinho com 240,00: o cupom guardado passa a valer sozinho.
    await page.getByRole("button", { name: "Aumentar quantidade" }).click();
    await expect(page.getByText(/2 itens/)).toBeVisible();
    await expect(page.getByTestId("coupon-applied")).toContainText(code + " aplicado");
    await expect(page.getByTestId("cart-discount")).toContainText(`Desconto (${code})`);
    await expect(page.getByTestId("cart-discount")).toContainText(/R\$\s24,00/);
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s216,00/);

    // O carrinho mudou para 120,00: o cupom deixa de valer e a tela avisa por quê.
    await page.getByRole("button", { name: "Diminuir quantidade" }).click();
    await expect(page.getByTestId("coupon-warning")).toHaveText(new RegExp(`Faltam R\\$\\s80,00 em produtos para usar o cupom ${code}\\.`));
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

/** Liga o frete calculado com um único método de R$ 19,90 e devolve como desfazer. */
async function withFlatShipping() {
  const tid = await tenantId();
  const suffix = unique();
  const settings = (await query("select enabled from public.shipping_settings where tenant_id = $1", [tid])).rows[0] as { enabled: boolean } | undefined;
  const others = (await query("select id from public.shipping_methods where tenant_id = $1 and status = 'active'", [tid])).rows.map((r) => r.id as string);
  await query("update public.shipping_methods set status = 'inactive' where id = any($1::uuid[])", [others]);
  await query("insert into public.shipping_settings(tenant_id, enabled) values ($1, true) on conflict (tenant_id) do update set enabled = true", [tid]);
  await query("insert into public.shipping_methods(tenant_id, type, name, price, estimated_days, status, sort_order) values ($1, 'flat_rate', $2, 19.9, 5, 'active', 0)", [tid, "Correio " + suffix]);
  return async () => {
    await query("delete from public.shipping_methods where tenant_id = $1 and name = $2", [tid, "Correio " + suffix]);
    await query("update public.shipping_methods set status = 'active' where id = any($1::uuid[])", [others]);
    await query("update public.shipping_settings set enabled = $2 where tenant_id = $1", [tid, settings?.enabled ?? false]);
  };
}

const CHECKOUT_FIELDS = ["Nome completo", "E-mail", "Telefone / WhatsApp", "CEP", "Endereço", "Número", "Bairro", "Cidade"] as const;

async function checkoutValues(page: Page) {
  const values: string[] = [];
  for (const label of CHECKOUT_FIELDS) values.push(await page.getByLabel(label, { exact: true }).inputValue());
  values.push(await page.getByLabel("Estado", { exact: true }).inputValue());
  return values;
}

test.describe("cupom: checkout", () => {
  test.beforeEach(async () => {
    await resetCheckoutRateLimit();
    await resetCouponRateLimit();
  });

  test("frete grátis até o pedido gravado", async ({ page }) => {
    const restore = await withFlatShipping();
    try {
      const code = await seedCoupon({ kind: "free_shipping" });
      const item = await seedBuyerProduct(10);
      await addBuyerProduct(page, item.productSlug);
      await page.goto("/loja/" + slug + "/carrinho");
      await applyCoupon(page, code);
      await expect(page.getByTestId("coupon-applied")).toContainText(code + " aplicado");

      const email = await fillCheckout(page);
      await expect(page.getByTestId("order-summary-shipping")).toHaveText(`Grátis (cupom ${code})`);
      await expect(page.locator("[data-testid=order-summary-total-label] + span")).toHaveText(/R\$\s120,00/);
      await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
      const order = (await query("select subtotal, shipping_total, coupon_shipping_discount, discount_total, total, coupon_code from public.orders where customer_email = $1", [email])).rows[0];
      expect(order).toEqual({ subtotal: "120.00", shipping_total: "0.00", coupon_shipping_discount: "19.90", discount_total: "0.00", total: "120.00", coupon_code: code });
    } finally {
      await restore();
    }
  });

  test("frete grátis com mínimo: um centavo abaixo diz quanto falta; no valor exato vale; sem frete pelo site, nenhuma promessa", async ({ page }) => {
    const item = await seedBuyerProduct(10);
    await addBuyerProduct(page, item.productSlug);
    const restore = await withFlatShipping();
    try {
      const below = await seedCoupon({ kind: "free_shipping", minSubtotal: 120.01 });
      await page.goto("/loja/" + slug + "/carrinho");
      await applyCoupon(page, below);
      await expect(page.getByTestId("coupon-warning")).toHaveText(new RegExp(`Faltam R\\$\\s0,01 em produtos para ganhar frete grátis com o cupom ${below}\\.`));
      await expect(page.getByTestId("cart-free-shipping")).toHaveCount(0);

      const exact = await seedCoupon({ kind: "free_shipping", minSubtotal: 120 });
      await page.getByTestId("coupon-remove").click();
      await expect(page.getByTestId("coupon-toggle")).toBeVisible();
      await applyCoupon(page, exact);
      await expect(page.getByTestId("coupon-applied")).toContainText(exact + " aplicado");
      await expect(page.getByTestId("cart-free-shipping")).toContainText(`Frete grátis com o cupom ${exact}`);
      await expect(page.getByTestId("coupon-warning")).toHaveCount(0);
    } finally {
      await restore();
    }

    // Loja só com retirada (frete pelo site desligado, o padrão do laboratório): o mesmo cupom abaixo do mínimo não promete frete grátis.
    const pickupOnly = await seedCoupon({ kind: "free_shipping", minSubtotal: 120.01 });
    await page.goto("/loja/" + slug + "/carrinho");
    await page.getByTestId("coupon-remove").click();
    await expect(page.getByTestId("coupon-toggle")).toBeVisible();
    await applyCoupon(page, pickupOnly);
    await expect(page.getByTestId("coupon-applied")).toContainText(pickupOnly + " não aplicado");
    await expect(page.getByTestId("coupon-warning")).toContainText("não vale para este pedido");
    await expect(page.getByTestId("coupon-warning")).not.toContainText("Faltam");
    await expect(page.getByTestId("cart-free-shipping")).toHaveCount(0);
  });

  test("aplicar e remover no checkout com nome e endereço preenchidos não apaga nada", async ({ page }) => {
    const code = await seedCoupon({ kind: "fixed", amountOff: 20 });
    const item = await seedBuyerProduct(10);
    await addBuyerProduct(page, item.productSlug);
    const email = await fillCheckout(page);
    const filled = await checkoutValues(page);

    await applyCoupon(page, code);
    await expect(page.getByTestId("order-summary-discount")).toContainText(`Desconto (${code})`);
    expect(await checkoutValues(page)).toEqual(filled);

    await page.getByTestId("coupon-remove").click();
    await expect(page.getByTestId("order-summary-discount")).toHaveCount(0);
    expect(await checkoutValues(page)).toEqual(filled);

    await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    const order = (await query("select discount_total, coupon_code from public.orders where customer_email = $1", [email])).rows[0];
    expect(order).toEqual({ discount_total: "0.00", coupon_code: null });
  });

  test("cupom esgotado entre a prévia e o envio: mensagem clara, nada apagado e pedido sem o cupom depois", async ({ page }) => {
    const code = await seedCoupon({ percentOff: 10 });
    await query("update public.coupons set usage_limit = 1 where code = $1", [code]);
    const item = await seedBuyerProduct(10);
    await addBuyerProduct(page, item.productSlug);
    await page.goto("/loja/" + slug + "/carrinho");
    await applyCoupon(page, code);
    await expect(page.getByTestId("coupon-applied")).toContainText(code + " aplicado");
    const email = await fillCheckout(page);
    await expect(page.getByTestId("order-summary-discount")).toContainText(`Desconto (${code})`);
    const filled = await checkoutValues(page);

    // Outra compra levou o último uso.
    await query("update public.coupons set uses_count = 1 where code = $1", [code]);
    await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Este cupom esgotou. O pedido não foi criado." })).toBeVisible();
    expect((await query("select count(*)::int as n from public.orders where customer_email = $1", [email])).rows[0].n).toBe(0);
    expect(await checkoutValues(page)).toEqual(filled);

    // O resumo passa a mostrar o total sem o desconto, e o envio seguinte cria o pedido sem o cupom.
    await expect(page.getByTestId("order-summary-discount")).toHaveCount(0);
    await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    const order = (await query("select discount_total, coupon_code from public.orders where customer_email = $1", [email])).rows[0];
    expect(order).toEqual({ discount_total: "0.00", coupon_code: null });
  });

  test("sem JavaScript: erro, aplicar e remover no carrinho e no checkout", async ({ browser }, info) => {
    test.skip(info.project.name !== "chromium", "um perfil basta: o comportamento é do servidor");
    const context = await browser.newContext({ javaScriptEnabled: false, baseURL: info.project.use.baseURL });
    const page = await context.newPage();
    try {
      const code = await seedCoupon({ kind: "fixed", amountOff: 15 });
      const item = await seedBuyerProduct(10);
      await page.goto("/loja/" + slug + "/produto/" + item.productSlug);
      // Sem JavaScript de propósito: o botão envia o formulário pelo navegador, então aqui não há hidratação a esperar.
      await page.getByRole("button", { name: /adicionar ao carrinho/i }).click();
      await expect(page).toHaveURL(new RegExp(`/loja/${slug}/carrinho$`));

      // Código errado: volta ao carrinho com a mensagem e o código no campo.
      await page.getByTestId("coupon-toggle").click();
      await page.getByTestId("coupon-input").fill("NAOEXISTE9");
      await page.getByTestId("coupon-apply").click();
      await expect(page).toHaveURL(new RegExp(`/loja/${slug}/carrinho$`));
      await expect(page.getByTestId("coupon-error")).toHaveText("Cupom inválido. Confira o código.");
      await expect(page.getByTestId("coupon-input")).toHaveValue("NAOEXISTE9");

      await page.getByTestId("coupon-input").fill(code);
      await page.getByTestId("coupon-apply").click();
      await expect(page.getByTestId("cart-discount")).toContainText(`Desconto (${code})`);
      await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s105,00/);
      await expect(page.getByTestId("coupon-error")).toHaveCount(0);

      // No checkout, remover volta ao próprio checkout. Limitação conhecida:
      // o cupom é outro formulário, então o que já foi digitado se perde; o
      // aviso (só sem JavaScript) diz isso antes.
      await page.goto("/loja/" + slug + "/checkout");
      await expect(page.getByTestId("order-summary-discount")).toContainText(`Desconto (${code})`);
      await expect(page.getByTestId("coupon-noscript-notice")).toHaveText(/apaga os dados já preenchidos/);
      await page.locator('input[name="customerName"]').fill("Pessoa Sem Script");
      await page.getByTestId("coupon-remove").click();
      await expect(page).toHaveURL(new RegExp(`/loja/${slug}/checkout$`));
      await expect(page.getByTestId("order-summary-discount")).toHaveCount(0);
      await expect(page.locator('input[name="customerName"]')).toHaveValue("");
    } finally {
      await context.close();
    }
  });
});

test.describe("cupom: link", () => {
  test.beforeEach(async () => {
    await resetCheckoutRateLimit();
    await resetCouponRateLimit();
  });

  test("domínio próprio: link, cookie, redirect e desconto no mesmo host; o painel copia o link no domínio", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "um perfil basta: o comportamento é do servidor e do proxy");
    const domain = "cupom-e2e.test";
    const tid = await tenantId();
    await query("delete from public.tenant_domains where domain = $1", [domain]);
    await query("insert into public.tenant_domains (tenant_id, domain, domain_type, is_primary, status) values ($1, $2, 'custom', false, 'active')", [tid, domain]);
    // O navegador resolve o domínio próprio para o servidor local; o Host da requisição continua sendo o do domínio.
    // Em produção o domínio é https e o cookie sai com Secure; aqui o http local é tratado como origem segura.
    const port = new URL(String(info.project.use.baseURL)).port;
    const origin = `http://${domain}:${port}`;
    const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${domain} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=${origin}`] });
    try {
      const code = await seedCoupon({ percentOff: 10 });
      const item = await seedBuyerProduct(10);

      const context = await browser.newContext();
      const shop = await context.newPage();
      await shop.goto(`${origin}/cupom/${code.toLowerCase()}?produto=${item.productSlug}`);
      // Redirect relativo e limpo: mesmo host, sem /loja/<loja>.
      await expect(shop).toHaveURL(`${origin}/produto/${item.productSlug}`);
      await expect(shop.getByTestId("pending-coupon-banner")).toContainText(`Cupom ${code} guardado`);
      // Sem URL: com URL http o Playwright esconde cookies Secure.
      const cookies = await context.cookies();
      expect(cookies.find((cookie) => cookie.name === `vexo_cupom_${slug}`)).toMatchObject({ domain, httpOnly: true, value: code });

      const shopAdd = shop.getByRole("button", { name: /adicionar ao carrinho/i });
      await hydrated(shopAdd);
      await shopAdd.click();
      await expect(shop.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
      await expect(shop.getByTestId("pending-coupon-banner")).toHaveCount(0);
      await shop.goto(`${origin}/carrinho`);
      await expect(shop).toHaveURL(`${origin}/carrinho`);
      await expect(shop.getByTestId("cart-discount")).toContainText(`Desconto (${code})`);
      await expect(shop.getByTestId("cart-total")).toHaveText(/R\$\s108,00/);
      await context.close();

      // Painel: com domínio próprio ativo, o link copiado sai nele.
      await login(page);
      await page.goto("/painel/cupons");
      const card = page.getByTestId("coupon-card").filter({ hasText: code });
      await card.getByTestId("coupon-link-toggle").click();
      await expect(card.getByTestId("coupon-link-url")).toHaveValue(`https://${domain}/cupom/${code}`);
    } finally {
      await browser.close();
      await query("delete from public.tenant_domains where domain = $1", [domain]);
    }
  });

  test("link leva ao produto, guarda o cupom e o desconto entra no primeiro item até o pedido", async ({ page }) => {
    const errors = watchErrors(page);
    const code = await seedCoupon({ percentOff: 10 });
    const item = await seedBuyerProduct(10);

    await page.goto(`/loja/${slug}/cupom/${code.toLowerCase()}?produto=${item.productSlug}`);
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}/produto/${item.productSlug}$`));
    await expect(page.getByTestId("pending-coupon-banner")).toContainText(`Cupom ${code} guardado. O desconto entra quando você adicionar um produto.`);
    // Abrir o link não gasta tentativa nem grava no banco.
    expect((await query("select count(*)::int as n from public.rate_limit_counters where key like 'coupon:%'")).rows[0].n).toBe(0);

    const linkAdd = page.getByRole("button", { name: /adicionar ao carrinho/i });
    await hydrated(linkAdd);
    await linkAdd.click();
    await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();

    await page.goto("/loja/" + slug + "/carrinho");
    await expect(page.getByTestId("pending-coupon-banner")).toHaveCount(0);
    await expect(page.getByTestId("cart-discount")).toContainText(`Desconto (${code})`);
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s108,00/);

    const email = await fillCheckout(page);
    await expect(page.getByTestId("order-summary-discount")).toContainText(`Desconto (${code})`);
    await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
    const order = (await query("select subtotal, discount_total, coupon_code from public.orders where customer_email = $1", [email])).rows[0];
    expect(order).toEqual({ subtotal: "120.00", discount_total: "12.00", coupon_code: code });
    expect(errors).toEqual([]);
  });

  test("destino fora do formato vai para o início da loja; categoria usa o filtro da vitrine", async ({ page }) => {
    const code = await seedCoupon();
    await page.goto(`/loja/${slug}/cupom/${code}?produto=${encodeURIComponent("https://example.test/x")}`);
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}$`));
    await expect(page.getByTestId("pending-coupon-banner")).toContainText(`Cupom ${code} guardado`);

    const response = await page.request.get(`/loja/${slug}/cupom/${code}?categoria=verao`, { maxRedirects: 0 });
    expect(response.status()).toBe(302);
    expect(response.headers()["location"]).toBe(`/loja/${slug}?categoria=verao`);
    expect(response.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    expect(response.headers()["cache-control"]).toContain("no-store");
    expect(response.headers()["set-cookie"]).toMatch(/HttpOnly/i);
  });

  test("carrinho com itens: botão aplica; cupom do link que não vale mantém o atual e avisa no carrinho", async ({ page }) => {
    const current = await seedCoupon({ kind: "fixed", amountOff: 5 });
    const expired = await seedCoupon({ percentOff: 50 });
    await query("update public.coupons set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day' where code = $1", [expired]);
    const fresh = await seedCoupon({ percentOff: 20 });
    const item = await seedBuyerProduct(10);
    await addBuyerProduct(page, item.productSlug);
    await page.goto("/loja/" + slug + "/carrinho");
    await applyCoupon(page, current);
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s115,00/);

    // Link com cupom vencido: o atual continua e o carrinho diz por quê.
    await page.goto(`/loja/${slug}/cupom/${expired}`);
    await page.getByTestId("pending-coupon-apply").click();
    await expect(page.getByTestId("pending-coupon-banner")).toHaveCount(0);
    await page.goto("/loja/" + slug + "/carrinho");
    await expect(page.getByTestId("coupon-link-notice")).toContainText(`O cupom ${expired} do link não entrou`);
    await expect(page.getByTestId("coupon-link-notice")).toContainText(`O cupom ${current} continua aplicado.`);
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s115,00/);

    // Link com cupom válido: substitui o atual, e mexer no campo encerra o aviso.
    await page.goto(`/loja/${slug}/cupom/${fresh}`);
    await page.getByTestId("pending-coupon-apply").click();
    await expect(page.getByTestId("pending-coupon-banner")).toHaveCount(0);
    await page.goto("/loja/" + slug + "/carrinho");
    await expect(page.getByTestId("cart-discount")).toContainText(`Desconto (${fresh})`);
    await expect(page.getByTestId("cart-total")).toHaveText(/R\$\s96,00/);
    await page.getByTestId("coupon-remove").click();
    await expect(page.getByTestId("coupon-link-notice")).toHaveCount(0);
  });
});

test.describe("cupom: painel", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "o painel tem um único estado por loja"));

  test("link do cupom: destino, campo com o link e cópia", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const code = await seedCoupon();
    const item = await seedBuyerProduct(5);
    await login(page);
    await page.goto("/painel/cupons");
    const card = page.getByTestId("coupon-card").filter({ hasText: code });
    await card.getByTestId("coupon-link-toggle").click();
    await expect(card.getByTestId("coupon-link-url")).toHaveValue(new RegExp(`/loja/${slug}/cupom/${code}$`));
    await card.getByTestId("coupon-link-kind").selectOption("product");
    await card.getByTestId("coupon-link-product").selectOption(item.productSlug);
    await expect(card.getByTestId("coupon-link-url")).toHaveValue(new RegExp(`/loja/${slug}/cupom/${code}\\?produto=${item.productSlug}$`));
    await card.getByTestId("coupon-link-copy").click();
    await expect(card.getByTestId("coupon-link-status")).toHaveText("Link copiado.");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await card.getByTestId("coupon-link-url").inputValue());
  });

  test("busca do destino: sem resultado desliga a cópia; resposta atrasada não vale depois da nova busca nem depois de limpar", async ({ page }) => {
    // Mais de 200 categorias ativas: a lista corta e o campo de busca aparece (o mesmo componente da busca de produto).
    const tag = unique();
    const tid = await tenantId();
    await query(
      `insert into public.categories (tenant_id, name, slug)
       select $1, 'Busca ' || $2 || ' ' || lpad(n::text, 3, '0'), 'busca-' || $2 || '-' || lpad(n::text, 3, '0') from generate_series(1, 201) n`,
      [tid, tag],
    );
    try {
      const code = await seedCoupon();
      // Toda busca com "lenta" responde 1,5 s depois; as outras, na hora.
      await page.route("**/painel/cupons", async (route) => {
        const request = route.request();
        if (request.method() === "POST" && request.headers()["next-action"] && (request.postData() ?? "").includes("lenta")) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        await route.continue();
      });
      await login(page);
      await page.goto("/painel/cupons");
      const card = page.getByTestId("coupon-card").filter({ hasText: code });
      await card.getByTestId("coupon-link-toggle").click();
      await card.getByTestId("coupon-link-kind").selectOption("category");
      const search = card.getByTestId("coupon-link-category-search");
      const hint = card.getByTestId("coupon-link-category-hint");
      const select = card.getByTestId("coupon-link-category");
      await expect(hint).toContainText("A lista mostra as 200 primeiras de");
      await expect(hint).toContainText("categorias ativas, por nome");

      // Busca com resultado: o destino passa a ser o primeiro achado.
      await search.fill(`${tag} 201`);
      await expect(hint).toHaveText("1 resultado para a busca.");
      await expect(card.getByTestId("coupon-link-url")).toHaveValue(new RegExp(`/cupom/${code}\\?categoria=busca-${tag}-201$`));

      // 1. Sem resultado: nada de link do destino anterior; cópia desligada.
      await search.fill(`nada-${tag}`);
      await expect(hint).toContainText("Nenhuma categoria ativa com esse nome.");
      await expect(card.getByTestId("coupon-link-url")).toHaveValue("");
      await expect(card.getByTestId("coupon-link-copy")).toBeDisabled();
      await expect(select).toBeDisabled();

      // 2. Resposta atrasada: a busca lenta sai, a nova chega antes; a lenta não sobrescreve quando chegar.
      await search.fill(`lenta ${tag}`);
      await page.waitForTimeout(500);
      await search.fill(`${tag} 150`);
      await expect(hint).toHaveText("1 resultado para a busca.");
      await page.waitForTimeout(1800);
      await expect(hint).toHaveText("1 resultado para a busca.");
      await expect(select.locator("option")).toHaveText([`Busca ${tag} 150`]);
      await expect(card.getByTestId("coupon-link-copy")).toBeEnabled();

      // Limpar o campo com uma busca lenta em voo: volta à lista inicial e a resposta antiga não reaparece.
      await search.fill(`lenta ${tag}`);
      await page.waitForTimeout(500);
      await search.fill("");
      await expect(hint).toContainText("A lista mostra as 200 primeiras de");
      await page.waitForTimeout(1800);
      await expect(hint).toContainText("A lista mostra as 200 primeiras de");
      await expect(select.locator("option")).toHaveCount(200);
      await expect(card.getByTestId("coupon-link-url")).not.toHaveValue("");
    } finally {
      await query("delete from public.categories where tenant_id = $1 and slug like $2", [tid, `busca-${tag}-%`]);
    }
  });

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

    await page.getByTestId("coupon-form-percentOff").fill("12,5");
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
    await expect(card.getByTestId("coupon-toggle-status")).toHaveAccessibleName("Reativar");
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

test.describe("cupom: capturas extras", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste"));

  /** Códigos curtos e reais de vitrine; recriados a cada rodada no banco local. */
  async function namedCoupon(code: string, fields: { kind?: "percent" | "fixed" | "free_shipping"; percentOff?: number; minSubtotal?: number } = {}) {
    const tid = await tenantId();
    await query("delete from public.coupons c where c.tenant_id = $1 and c.code = $2 and not exists (select 1 from public.orders o where o.coupon_id = c.id)", [tid, code]);
    await query("update public.coupons set code = code || '-' || substr(md5(random()::text), 1, 4) where tenant_id = $1 and code = $2", [tid, code]);
    const kind = fields.kind ?? "percent";
    await query("insert into public.coupons (tenant_id, code, kind, percent_off, min_subtotal) values ($1, $2, $3, $4, $5)", [
      tid,
      code,
      kind,
      kind === "percent" ? (fields.percentOff ?? 10) : null,
      fields.minSubtotal ?? 0,
    ]);
    return code;
  }

  test("painel escuro, novo cupom com erros, link e estado vazio", async ({ page }, info) => {
    await namedCoupon("VERAO10", { percentOff: 10 });
    await namedCoupon("FRETEGRATIS", { kind: "free_shipping" });
    await page.emulateMedia({ colorScheme: "dark" });
    await login(page);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/painel/cupons");
      await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
      const card = page.getByTestId("coupon-card").filter({ hasText: "VERAO10" });
      await card.getByTestId("coupon-link-toggle").click();
      await expect(card.getByTestId("coupon-link-url")).toHaveValue(/\/cupom\/VERAO10$/);
      await noHorizontalScroll(page);
      await capture(page, info, `cupom-painel-escuro-${width}`);

      if (!(await page.getByTestId("coupon-create-form").isVisible())) await page.getByTestId("coupon-new-toggle").click();
      await page.getByTestId("coupon-form-code").fill("VERAO10");
      await page.getByTestId("coupon-form-percentOff").fill("12,345");
      await page.getByTestId("coupon-form-minSubtotal").fill("cem");
      await page.getByTestId("coupon-form-save").click();
      await expect(page.getByText("Use no máximo 2 casas decimais.").first()).toBeVisible();
      await noHorizontalScroll(page);
      await capture(page, info, `cupom-novo-erros-escuro-${width}`);
    }

    const other = (JSON.parse(process.env.E2E_ROLE_EMAILS ?? "{}") as Record<string, string>).OTHER_OWNER;
    if (other) {
      await page.emulateMedia({ colorScheme: "light" });
      await page.context().clearCookies();
      await login(page, other);
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/painel/cupons");
        await expect(page.getByText("Nenhum cupom ainda")).toBeVisible();
        await capture(page, info, `cupom-vazio-${width}`);
      }
    }
  });

  test("celular: faixa do link, aviso de cupom que não vale e carrinho com o teclado aberto", async ({ page }, info) => {
    await resetCheckoutRateLimit();
    await resetCouponRateLimit();
    await namedCoupon("VERAO10", { percentOff: 10, minSubtotal: 200 });
    const item = await seedBuyerProduct(10);
    await page.setViewportSize({ width: 360, height: 800 });

    await page.goto(`/loja/${slug}/cupom/VERAO10?produto=${item.productSlug}`);
    await expect(page.getByTestId("pending-coupon-banner")).toBeVisible();
    await noHorizontalScroll(page);
    await capture(page, info, "cupom-link-faixa-360");

    const stripAdd = page.getByRole("button", { name: /adicionar ao carrinho/i });
    await hydrated(stripAdd);
    await stripAdd.click();
    await expect(page.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
    await page.goto("/loja/" + slug + "/carrinho");
    // 120,00 abaixo do mínimo: o código ficou gravado e o carrinho diz por quê.
    await expect(page.getByTestId("coupon-warning")).toHaveText(/Faltam R\$\s80,00 em produtos para usar o cupom VERAO10\./);
    await noHorizontalScroll(page);
    await capture(page, info, "cupom-aviso-360");

    await page.getByRole("button", { name: "Aumentar quantidade" }).click();
    await expect(page.getByTestId("cart-discount")).toContainText("Desconto (VERAO10)");
    await capture(page, info, "cupom-carrinho-verao10-360");
    await page.getByTestId("coupon-remove").click();
    await expect(page.getByTestId("coupon-toggle")).toBeVisible();

    // Teclado aberto: sobra cerca de metade da altura de um celular de 360 px.
    await page.setViewportSize({ width: 360, height: 400 });
    await page.getByTestId("coupon-toggle").click();
    const input = page.getByTestId("coupon-input");
    await input.focus();
    await input.pressSequentially("verao10");
    const box = (await input.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(400);
    const apply = (await page.getByTestId("coupon-apply").boundingBox())!;
    expect(apply.y + apply.height).toBeLessThanOrEqual(400);
    await noHorizontalScroll(page);
    await animationsSettled(page);
    await page.screenshot({ path: info.outputPath("cupom-carrinho-teclado-360.png") });
  });
});
