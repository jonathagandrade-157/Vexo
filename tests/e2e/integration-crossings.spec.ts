/**
 * JON-222, integração (vendas 1 + visual 5 + comprador 1 sobre a candidata):
 * os cruzamentos entre as partes, com dados sintéticos no laboratório local.
 * - pedido com cupom no "Meus pedidos" e na página do pedido (linha do tempo e desconto);
 * - pedido de total zero (cupom de 100%) em "Para fazer agora" do painel;
 * - rodapé com "Meus pedidos" nos 8 modelos de loja.
 */
import { createHash, randomBytes } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { addBuyerProduct, fillCheckout, login, query, resetCheckoutRateLimit, seedBuyerProduct, slug, tenantId, unique } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

async function seedCoupon(percentOff: number) {
  const code = `CRUZA${percentOff}${unique().slice(0, 4).toUpperCase()}`;
  await query("insert into public.coupons (tenant_id, code, kind, percent_off) values ($1, $2, 'percent', $3)", [await tenantId(), code, percentOff]);
  return code;
}

async function orderWithCoupon(page: Page, percentOff: number) {
  await resetCheckoutRateLimit();
  await query("delete from public.rate_limit_counters where key like 'coupon:%'");
  const code = await seedCoupon(percentOff);
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  await page.goto(`/loja/${slug}/carrinho`);
  if (!(await page.getByTestId("coupon-input").isVisible())) await page.getByTestId("coupon-toggle").click();
  await page.getByTestId("coupon-input").fill(code);
  await page.getByTestId("coupon-apply").click();
  await expect(page.getByTestId("coupon-applied")).toContainText(code);
  const email = await fillCheckout(page);
  await expect(page.getByTestId("order-summary-discount")).toContainText(`Desconto (${code})`);
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
  const order = (await query("select id, order_number, total::text as total, discount_total::text as discount from public.orders where lower(customer_email) = $1", [email])).rows[0] as {
    id: string;
    order_number: string;
    total: string;
    discount: string;
  };
  return { code, email, order };
}

async function buyerSession(context: BrowserContext, email: string) {
  const token = randomBytes(32).toString("base64url");
  await query(
    `insert into public.buyer_sessions (tenant_id, email, token_hash, expires_at) select id, $2, $3, now() + interval '1 day' from public.tenants where slug = $1`,
    [slug, email, createHash("sha256").update(token).digest("hex")],
  );
  await context.addCookies([{ name: `vexo_buyer_session_${slug}`, value: token, url: "http://127.0.0.1:3100" }]);
}

const brl = (value: string) => new RegExp(`R\\$\\s${Number(value).toFixed(2).replace(".", ",")}`);

test.describe("integração JON-222: cruzamentos", () => {
  test("pedido com cupom: total com desconto no Meus pedidos; desconto e linha do tempo na página do pedido", async ({ page, context }) => {
    const { email, order } = await orderWithCoupon(page, 10);
    expect(Number(order.discount)).toBe(12);
    expect(Number(order.total)).toBe(108);

    await buyerSession(context, email);
    await page.goto(`/loja/${slug}/meus-pedidos`);
    const card = page.getByTestId("buyer-order").filter({ hasText: `Pedido ${order.order_number}` });
    await expect(card).toContainText(brl(order.total));
    await card.click();
    await expect(page.getByTestId("order-timeline")).toBeVisible();
    // A página do pedido mostra o desconto gravado (o código fica no checkout e no painel).
    await expect(page.getByTestId("order-summary-discount")).toContainText(/Desconto\s*-\s*R\$\s12,00/);
  });

  test("pedido de total zero (cupom de 100%): aparece em Para fazer agora e abre na lista com R$ 0,00", async ({ page, browser }) => {
    const { email, order } = await orderWithCoupon(page, 100);
    expect(Number(order.total)).toBe(0);

    const panel = await browser.newContext();
    const panelPage = await panel.newPage();
    await login(panelPage);
    await panelPage.goto("/painel");
    // Dentro do main: o streaming do Next deixa, por instantes, uma cópia oculta fora dele (JON-256).
    const task = panelPage.getByRole("main").getByTestId("panel-task-confirm_payment");
    await expect(task).toBeVisible();
    await expect(task).not.toContainText("não carregou");
    await task.click();
    const row = panelPage.getByText(order.order_number, { exact: true }).filter({ visible: true }).first();
    await expect(row).toBeVisible();
    await expect(panelPage.locator("main")).toContainText(/R\$\s0,00/);
    await panel.close();

    // Comprador: o pedido de R$ 0,00 aparece no "Meus pedidos", sem erro.
    await buyerSession(page.context(), email);
    await page.goto(`/loja/${slug}/meus-pedidos`);
    await expect(page.getByTestId("buyer-order").filter({ hasText: `Pedido ${order.order_number}` })).toContainText(/R\$\s0,00/);
  });

  test("rodapé com Meus pedidos nos 8 modelos", async ({ page }) => {
    const tid = await tenantId();
    const before = (await query("select storefront_template from public.tenants where id = $1", [tid])).rows[0].storefront_template as string;
    try {
      for (const template of ["commerce", "editorial", "minimal", "premium", "fashion", "mercado", "tecnologia", "beleza"]) {
        await query("update public.tenants set storefront_template = $2 where id = $1", [tid, template]);
        await page.goto(`/loja/${slug}`);
        const link = page.getByTestId("footer-my-orders");
        await expect(link, template).toBeVisible();
        await expect(link, template).toHaveAttribute("href", `/loja/${slug}/meus-pedidos`);
        const box = await link.boundingBox();
        expect(box?.height ?? 0, template).toBeGreaterThanOrEqual(44);
      }
    } finally {
      await query("update public.tenants set storefront_template = $2 where id = $1", [tid, before]);
    }
  });
});
