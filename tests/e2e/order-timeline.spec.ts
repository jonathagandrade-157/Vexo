import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { addBuyerProduct, fillCheckout, query, resetCheckoutRateLimit, seedBuyerProduct, unique, watchErrors } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

async function capture(page: Page, info: TestInfo, label: string) {
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
  const dir = process.env.E2E_CAPTURE_DIR;
  const file = dir ? path.join(dir, `${label}.png`) : info.outputPath(`${label}.png`);
  if (dir) mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
}

/** Pedido real pelo checkout (WhatsApp): a página do pedido abre com a prova de posse no link. */
async function placeOrder(page: Page) {
  await resetCheckoutRateLimit();
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
  const url = page.url();
  const orderId = new URL(url).pathname.split("/").at(-1)!;
  const row = (await query("select tenant_id, order_number from public.orders where id = $1", [orderId])).rows[0] as { tenant_id: string; order_number: string };
  return { url, orderId, tenantId: row.tenant_id, orderNumber: row.order_number };
}

/** A loja confirma o pagamento externo pelo mesmo caminho do painel (status PAID e pagamento APPROVED, com motivo). */
async function confirmPayment(order: { orderId: string; tenantId: string }) {
  const owner = (await query("select m.user_id from public.tenant_members m join public.roles r on r.id = m.role_id where m.tenant_id = $1 and r.key = 'OWNER' and m.status = 'active' limit 1", [order.tenantId])).rows[0].user_id as string;
  await query("select public.confirm_external_payment($1, $2, 'Pix conferido (sintético)')", [order.tenantId, order.orderId], owner);
}

const steps = (page: Page) => page.getByTestId("order-timeline-step");
const step = (page: Page, key: string) => page.locator(`[data-testid="order-timeline-step"][data-step="${key}"]`);

/** Volumes da expedição como a loja os registra (fulfillment_packages). */
async function seedPackages(
  order: { orderId: string; tenantId: string; orderNumber: string },
  packages: { status: string; tracking?: string; carrier?: string; method?: "shipping" | "pickup"; pickupCode?: string }[],
) {
  const fulfillmentId = (
    await query(
      `insert into public.fulfillments (tenant_id, source_type, source_id, source_ref, channel, customer_name, status)
       values ($1, 'site_order', $2, $3, 'site', 'Cliente sintético', 'partial') returning id`,
      [order.tenantId, order.orderId, order.orderNumber],
    )
  ).rows[0].id as string;
  for (const [index, pkg] of packages.entries()) {
    await query(
      `insert into public.fulfillment_packages (tenant_id, fulfillment_id, number, method, status, carrier, tracking_code, pickup_code, packed_at, shipped_at, delivered_at)
       values ($1, $2, $3, $7, $4, $5, $6, $8,
               case when $4 in ('packed', 'ready_for_pickup', 'shipped', 'delivered') then now() end,
               case when $4 in ('shipped', 'delivered') then now() end,
               case when $4 = 'delivered' then now() end)`,
      [order.tenantId, fulfillmentId, index + 1, pkg.status, pkg.carrier ?? null, pkg.tracking ?? null, pkg.method ?? "shipping", pkg.pickupCode ?? null],
    );
  }
  return fulfillmentId;
}

test.describe("linha do tempo do pedido (comprador)", () => {
  test("recebido, confirmado, em preparação, dois volumes com rastreio e entrega", async ({ page, context }, info) => {
    const errors = watchErrors(page);
    const order = await placeOrder(page);

    await expect(page.getByTestId("order-timeline")).toBeVisible();
    await expect(steps(page)).toHaveCount(5);
    await expect(step(page, "received")).toHaveAttribute("data-state", "done");
    await expect(step(page, "received")).toHaveAttribute("data-latest", "true");
    await expect(step(page, "paid")).toContainText("Pagamento confirmado pela loja");
    await expect(step(page, "paid")).toHaveAttribute("data-state", "upcoming");
    await expect(page.getByTestId("order-timeline-packages")).toHaveCount(0);

    // A loja confirma o pagamento e começa a separar: as mudanças de status ficam registradas com a data.
    await confirmPayment(order);
    await query("update public.orders set status = 'PREPARING' where id = $1", [order.orderId]);
    const tracking = "BR" + unique().toUpperCase().slice(0, 9) + "BR";
    const fulfillmentId = await seedPackages(order, [{ status: "shipped", tracking, carrier: "Correios" }, { status: "picking" }]);
    await page.goto(order.url);
    await expect(step(page, "paid")).toHaveAttribute("data-state", "done");
    await expect(step(page, "paid").locator("time")).toHaveCount(1);
    await expect(step(page, "preparing")).toHaveAttribute("data-state", "done");
    await expect(step(page, "preparing").locator("time")).toHaveCount(1);
    // Confirmado: o topo não pede mais para enviar a mensagem.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido recebido!");
    await expect(page.getByText("Pagamento confirmado pela loja.", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Enviar pedido/ })).toHaveCount(0);
    await expect(step(page, "shipped")).toHaveAttribute("data-latest", "true");
    await expect(step(page, "shipped")).toContainText("1 de 2 volumes enviados");
    await expect(step(page, "delivered")).toHaveAttribute("data-state", "upcoming");
    const cards = page.getByTestId("order-timeline-package");
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toContainText("Volume 1 de 2");
    await expect(cards.nth(0)).toContainText("Correios");
    await expect(cards.nth(0).getByTestId("tracking-code")).toHaveText(tracking);
    await expect(cards.nth(1)).toContainText("Em separação");
    await expect(cards.nth(1).getByTestId("tracking-code")).toHaveCount(0);

    if (info.project.name === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await cards.nth(0).getByTestId("tracking-copy").click();
      await expect(cards.nth(0).getByTestId("tracking-copy")).toContainText("Copiado");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(tracking);
    }

    // O código não aparece para outro comprador: sem a prova de posse, a página é a de pedido não encontrado.
    const bare = new URL(order.url);
    bare.search = "";
    await page.goto(bare.toString());
    await expect(page.getByTestId("order-timeline")).toHaveCount(0);
    await expect(page.getByText(tracking)).toHaveCount(0);

    // Os dois volumes chegaram: entregue, com a data do último.
    await query("update public.fulfillment_packages set status = 'delivered', delivered_at = now() where fulfillment_id = $1 and number = 1", [fulfillmentId]);
    await query(
      "update public.fulfillment_packages set status = 'delivered', tracking_code = $2, carrier = 'Correios', delivered_at = now() where fulfillment_id = $1 and number = 2",
      [fulfillmentId, tracking.replace(/^BR/, "BX")],
    );
    await page.goto(order.url);
    await expect(step(page, "delivered")).toHaveAttribute("data-state", "done");
    await expect(step(page, "delivered")).toHaveAttribute("data-latest", "true");
    await expect(step(page, "delivered").locator("time")).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test("retirada na loja: pronto com o código para mostrar, depois retirado sem o código", async ({ page }) => {
    const order = await placeOrder(page);
    await query("update public.orders set shipping_provider = 'pickup' where id = $1", [order.orderId]);
    await page.goto(order.url);
    await expect(steps(page)).toHaveCount(5);
    await expect(step(page, "preparing")).toContainText("Separando o pedido");
    await expect(step(page, "ready")).toHaveAttribute("data-state", "upcoming");

    await confirmPayment(order);
    const fulfillmentId = await seedPackages(order, [{ status: "ready_for_pickup", method: "pickup", pickupCode: "482913" }]);
    await page.goto(order.url);
    await expect(step(page, "ready")).toHaveAttribute("data-latest", "true");
    await expect(step(page, "ready").locator("time")).toHaveCount(1);
    await expect(page.getByTestId("pickup-code")).toContainText("482913");
    await expect(page.getByTestId("order-timeline-package")).toContainText("Retirada");

    await query("update public.fulfillment_packages set status = 'delivered', delivered_at = now(), picked_up_by = 'Cliente sintético' where fulfillment_id = $1", [fulfillmentId]);
    await page.goto(order.url);
    await expect(step(page, "picked_up")).toHaveAttribute("data-latest", "true");
    await expect(page.getByTestId("pickup-code")).toHaveCount(0);
    await expect(page.getByText("482913")).toHaveCount(0);
    await expect(page.getByText("Cliente sintético", { exact: true })).toHaveCount(0);
  });

  test("cancelado: a linha termina no cancelamento, sem etapas futuras", async ({ page }) => {
    const order = await placeOrder(page);
    await query("update public.orders set status = 'CANCELLED' where id = $1", [order.orderId]);
    await page.goto(order.url);
    await expect(steps(page)).toHaveCount(2);
    await expect(step(page, "cancelled")).toHaveAttribute("data-state", "stopped");
    await expect(step(page, "cancelled")).toContainText("Pedido cancelado");
    await expect(step(page, "cancelled").locator("time")).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido cancelado");
    await expect(page.getByRole("link", { name: /^Enviar pedido/ })).toHaveCount(0);
  });

  // A vitrine segue o tema da loja, não o do aparelho: as capturas ficam no tema claro da loja de teste.
  test("capturas 360 e 1280: envio em dois volumes, retirada e cancelado", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste");
    const order = await placeOrder(page);
    await confirmPayment(order);
    await query("update public.orders set status = 'PREPARING' where id = $1", [order.orderId]);
    await seedPackages(order, [{ status: "shipped", tracking: "BR123456789BR", carrier: "Correios" }, { status: "picking" }]);
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(order.url);
      await expect(page.getByTestId("order-timeline")).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await capture(page, info, `pedido-dois-volumes-${width}`);
    }
    const pickup = await placeOrder(page);
    await query("update public.orders set shipping_provider = 'pickup' where id = $1", [pickup.orderId]);
    await confirmPayment(pickup);
    await seedPackages(pickup, [{ status: "ready_for_pickup", method: "pickup", pickupCode: "482913" }]);
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(pickup.url);
      await expect(page.getByTestId("pickup-code")).toBeVisible();
      await capture(page, info, `pedido-retirada-${width}`);
    }
    const cancelled = await placeOrder(page);
    await query("update public.orders set status = 'CANCELLED' where id = $1", [cancelled.orderId]);
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(cancelled.url);
      await expect(page.getByTestId("order-timeline")).toBeVisible();
      await capture(page, info, `pedido-cancelado-${width}`);
    }
  });
});
