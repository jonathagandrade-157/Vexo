/**
 * JON-222 "Meus pedidos": o comprador entra com o e-mail da compra e um
 * código. E-mails vão para o Resend falso em loopback (tests/e2e/resend-stub.mjs).
 */
import { expect, test, type Page } from "@playwright/test";

import { addBuyerProduct, fillCheckout, query, resetCheckoutRateLimit, seedBuyerProduct, slug, unique, watchErrors } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1" || !process.env.E2E_RESEND_STUB_URL, "Only disposable loopback services.");

const REJECTED = "Código incorreto ou vencido. Peça um novo.";

async function placeOrder(page: Page) {
  await resetCheckoutRateLimit();
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  const email = await fillCheckout(page);
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
  const orderId = new URL(page.url()).pathname.split("/").at(-1)!;
  const row = (await query("select order_number from public.orders where id = $1", [orderId])).rows[0];
  return { email, orderNumber: row.order_number as string };
}

async function codeSentTo(email: string): Promise<string | null> {
  const response = await fetch(`${process.env.E2E_RESEND_STUB_URL}/__emails?to=${encodeURIComponent(email)}`);
  const emails = (await response.json()) as { subject: string; text: string }[];
  const last = emails.filter((item) => item.subject.startsWith("Seu código")).at(-1);
  return last ? (/\b(\d{6})\b/.exec(last.text)?.[1] ?? null) : null;
}

async function resetBuyerLimits() {
  await query("delete from public.rate_limit_counters where key like 'buyer:%'");
}

async function requestCode(page: Page, email: string) {
  await page.goto(`/loja/${slug}/meus-pedidos`);
  await page.getByTestId("buyer-email-input").fill(email);
  await page.getByRole("button", { name: "Receber código por e-mail" }).click();
  await expect(page.getByTestId("buyer-code-form")).toBeVisible();
}

test.describe("Meus pedidos do comprador", () => {
  test.beforeEach(resetBuyerLimits);

  test("pelo rodapé: e-mail, código, lista com o pedido e a página do pedido; sair", async ({ page }) => {
    const errors = watchErrors(page);
    const order = await placeOrder(page);
    await page.goto(`/loja/${slug}`);
    await page.getByTestId("footer-my-orders").click();
    await expect(page).toHaveURL(new RegExp(`/loja/${slug}/meus-pedidos$`));
    await page.getByTestId("buyer-email-input").fill(order.email.toUpperCase());
    await page.getByRole("button", { name: "Receber código por e-mail" }).click();
    await expect(page.getByTestId("buyer-code-form")).toBeVisible();
    await expect.poll(() => codeSentTo(order.email)).not.toBeNull();
    const code = (await codeSentTo(order.email))!;

    await page.getByTestId("buyer-code-input").fill(code === "000000" ? "111111" : "000000");
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-access-error")).toHaveText(REJECTED);

    await page.getByTestId("buyer-code-input").fill(code);
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-orders-list")).toBeVisible();
    const card = page.getByTestId("buyer-order").filter({ hasText: order.orderNumber });
    await expect(card).toHaveCount(1);
    await expect(card).not.toContainText("Rua");
    await card.click();
    await expect(page).toHaveURL(/\/pedido\/.*acesso=/);
    await expect(page.getByText(order.orderNumber).first()).toBeVisible();

    await page.goto(`/loja/${slug}/meus-pedidos`);
    await page.getByRole("button", { name: "Sair" }).click();
    await expect(page.getByTestId("buyer-email-form")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("e-mail sem pedido: a mesma tela e a mesma resposta, e nenhum e-mail sai", async ({ page }) => {
    const nobody = `ninguem-${unique()}@example.test`;
    await requestCode(page, nobody);
    await expect(page.getByTestId("buyer-code-form")).toContainText("Se houver pedidos com");
    await page.getByTestId("buyer-code-input").fill("123456");
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-access-error")).toHaveText(REJECTED);
    expect(await codeSentTo(nobody)).toBeNull();
  });

  test("código pedido num navegador não vale em outro", async ({ page, browser }) => {
    const order = await placeOrder(page);
    await requestCode(page, order.email);
    await expect.poll(() => codeSentTo(order.email)).not.toBeNull();
    const code = (await codeSentTo(order.email))!;

    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await requestCode(otherPage, order.email);
    await expect.poll(async () => (await codeSentTo(order.email)) !== code).toBe(true);
    // O outro navegador usa o código do primeiro: não vale ali, e o primeiro continua valendo.
    await otherPage.getByTestId("buyer-code-input").fill(code);
    await otherPage.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(otherPage.getByTestId("buyer-access-error")).toHaveText(REJECTED);
    await other.close();

    await page.getByTestId("buyer-code-input").fill(code);
    await page.getByRole("button", { name: "Ver meus pedidos" }).click();
    await expect(page.getByTestId("buyer-orders-list")).toBeVisible();
  });
});
