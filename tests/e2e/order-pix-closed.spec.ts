/**
 * JON-222 — Pix de pedido pelo WhatsApp só enquanto espera a loja.
 *
 * Antes, o QR e o copia e cola continuavam na página do pedido depois de a
 * loja confirmar o pagamento e depois do cancelamento: risco de o comprador
 * pagar duas vezes. Pedido real pelo checkout, com a prova de posse no link.
 */
import { expect, test, type Page } from "@playwright/test";

import { addBuyerProduct, fillCheckout, query, resetCheckoutRateLimit, seedBuyerProduct, slug, watchErrors } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

type PixSettings = { pix_enabled: boolean; pix_key: string | null; pix_key_type: string | null; pix_recipient_name: string | null; address_city: string | null };

async function placePixOrder(page: Page) {
  await resetCheckoutRateLimit();
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  await fillCheckout(page);
  await page.locator('input[name="paymentPreference"][value="pix"]').check();
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
  const url = page.url();
  const orderId = new URL(url).pathname.split("/").at(-1)!;
  const tenantId = (await query("select tenant_id from public.orders where id = $1", [orderId])).rows[0].tenant_id as string;
  return { url, orderId, tenantId };
}

async function owner(tenantId: string) {
  return (
    await query(
      "select m.user_id from public.tenant_members m join public.roles r on r.id = m.role_id where m.tenant_id = $1 and r.key = 'OWNER' and m.status = 'active' limit 1",
      [tenantId],
    )
  ).rows[0].user_id as string;
}

const pixPanel = (page: Page) => page.getByRole("heading", { name: "Pagamento via PIX" });
const copyPaste = (page: Page) => page.getByText("PIX Copia e Cola", { exact: true });
const sendOrder = (page: Page) => page.getByRole("link", { name: /Enviar pedido/ });

test.describe("Pix de pedido pelo WhatsApp encerrado", () => {
  let tenantId: string;
  let previous: PixSettings;

  test.beforeEach(async () => {
    const row = (await query("select id, pix_enabled, pix_key, pix_key_type, pix_recipient_name, address_city from public.tenants where slug = $1", [slug])).rows[0];
    tenantId = row.id as string;
    previous = row as PixSettings;
    await query(
      "update public.tenants set pix_enabled = true, pix_key = 'pix-sintetico@example.test', pix_key_type = 'email', pix_recipient_name = 'Loja Sintetica', address_city = coalesce(address_city, 'Sao Paulo') where id = $1",
      [tenantId],
    );
  });

  test.afterEach(async () => {
    await query("update public.tenants set pix_enabled = $2, pix_key = $3, pix_key_type = $4, pix_recipient_name = $5, address_city = $6 where id = $1", [
      tenantId,
      previous.pix_enabled,
      previous.pix_key,
      previous.pix_key_type,
      previous.pix_recipient_name,
      previous.address_city,
    ]);
  });

  test("aguardando mostra o Pix; depois de a loja confirmar, o Pix e o pedido de mensagem somem", async ({ page }) => {
    const errors = watchErrors(page);
    const order = await placePixOrder(page);
    await expect(pixPanel(page)).toBeVisible();
    await expect(copyPaste(page)).toBeVisible();
    await expect(sendOrder(page)).toBeVisible();

    await query("select public.confirm_external_payment($1, $2, 'Pix conferido (sintético)')", [order.tenantId, order.orderId], await owner(order.tenantId));
    await page.goto(order.url);
    await expect(page.getByRole("heading", { name: "Pedido recebido!" })).toBeVisible();
    await expect(page.getByText("Pagamento confirmado pela loja.", { exact: true })).toBeVisible();
    await expect(pixPanel(page)).toHaveCount(0);
    await expect(copyPaste(page)).toHaveCount(0);
    await expect(sendOrder(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("cancelado: sem Pix e sem pedido de mensagem; cancelado e depois pago fala da devolução sem afirmar a ordem", async ({ page }) => {
    const errors = watchErrors(page);
    const order = await placePixOrder(page);
    await expect(pixPanel(page)).toBeVisible();

    await query("select public.update_order_status($1, $2, 'CANCELLED', 'Cancelado (sintético)')", [order.tenantId, order.orderId], await owner(order.tenantId));
    await page.goto(order.url);
    await expect(page.getByRole("heading", { name: "Pedido cancelado" })).toBeVisible();
    await expect(page.getByText("Este pedido foi cancelado. Fale com a loja se tiver alguma dúvida.", { exact: true })).toBeVisible();
    await expect(pixPanel(page)).toHaveCount(0);
    await expect(copyPaste(page)).toHaveCount(0);
    await expect(sendOrder(page)).toHaveCount(0);

    // Pagamento que a loja registra depois do cancelamento (o pedido não reabre).
    await query("update public.orders set payment_status = 'APPROVED' where id = $1", [order.orderId]);
    await page.goto(order.url);
    await expect(page.getByRole("heading", { name: "Pedido cancelado" })).toBeVisible();
    await expect(page.getByText("Este pedido foi cancelado e o pagamento consta como aprovado. Fale com a loja para combinar a devolução.", { exact: true })).toBeVisible();
    await expect(page.getByText(/depois do cancelamento/)).toHaveCount(0);
    await expect(pixPanel(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("pago e depois cancelado pelas funções reais: mesma frase neutra, sem Pix", async ({ page }) => {
    const errors = watchErrors(page);
    const order = await placePixOrder(page);
    await expect(pixPanel(page)).toBeVisible();
    const as = await owner(order.tenantId);

    await query("select public.confirm_external_payment($1, $2, 'Pix conferido (sintético)')", [order.tenantId, order.orderId], as);
    await query("select public.update_order_status($1, $2, 'CANCELLED', 'Cancelado depois de pago (sintético)')", [order.tenantId, order.orderId], as);
    await page.goto(order.url);
    await expect(page.getByRole("heading", { name: "Pedido cancelado" })).toBeVisible();
    await expect(page.getByText("Este pedido foi cancelado e o pagamento consta como aprovado. Fale com a loja para combinar a devolução.", { exact: true })).toBeVisible();
    await expect(page.getByText(/depois do cancelamento/)).toHaveCount(0);
    await expect(pixPanel(page)).toHaveCount(0);
    await expect(copyPaste(page)).toHaveCount(0);
    await expect(sendOrder(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
