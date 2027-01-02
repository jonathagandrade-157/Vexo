import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { addBuyerProduct, fillCheckout, query, resetCheckoutRateLimit, seedBuyerProduct, slug, unique, watchErrors } from "./local-commerce";

test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

async function capture(page: Page, info: TestInfo, label: string) {
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
  const dir = process.env.E2E_CAPTURE_DIR;
  const file = dir ? path.join(dir, `${label}.png`) : info.outputPath(`${label}.png`);
  if (dir) mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
}

/** Pedido real pelo checkout (WhatsApp): a página do pedido abre com a prova de posse no link. */
async function placeOrder(page: Page, payment: "cash" | "pix" = "cash") {
  await resetCheckoutRateLimit();
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  await fillCheckout(page);
  if (payment === "pix") await page.locator('input[name="paymentPreference"][value="pix"]').check();
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
  const url = page.url();
  const orderId = new URL(url).pathname.split("/").at(-1)!;
  const row = (await query("select tenant_id, order_number from public.orders where id = $1", [orderId])).rows[0] as { tenant_id: string; order_number: string };
  return { url, orderId, tenantId: row.tenant_id, orderNumber: row.order_number };
}

async function ownerOf(tenantId: string): Promise<string> {
  return (await query("select m.user_id from public.tenant_members m join public.roles r on r.id = m.role_id where m.tenant_id = $1 and r.key = 'OWNER' and m.status = 'active' limit 1", [tenantId])).rows[0].user_id as string;
}

/** A loja confirma o pagamento externo pelo mesmo caminho do painel (status PAID e pagamento APPROVED, com motivo). */
async function confirmPayment(order: { orderId: string; tenantId: string }) {
  await query("select public.confirm_external_payment($1, $2, 'Pix conferido (sintético)')", [order.tenantId, order.orderId], await ownerOf(order.tenantId));
}

/** Cancela pela função real do painel (grava a mudança de status na auditoria, com a data). */
async function cancelOrder(order: { orderId: string; tenantId: string }) {
  await query("select public.update_order_status($1, $2, 'CANCELLED', 'Cancelado (sintético)')", [order.tenantId, order.orderId], await ownerOf(order.tenantId));
}

/** Pagamento que a loja registra depois de o pedido já estar cancelado (o pedido não reabre). */
async function confirmPaymentAfterCancel(order: { orderId: string; tenantId: string }) {
  await query("update public.orders set payment_status = 'APPROVED' where id = $1", [order.orderId]);
  await query(
    // Dois segundos depois do cancelamento: a ordem fica clara mesmo com as duas gravações no mesmo milissegundo.
    `insert into public.audit_logs (tenant_id, actor_type, action, resource_type, resource_id, after, created_at)
     values ($1, 'system', 'ORDER_PAYMENT_CONFIRMED', 'order', $2, '{"payment_status":"APPROVED"}', clock_timestamp() + interval '2 seconds')`,
    [order.tenantId, order.orderId],
  );
}

/** Nome e produto fictícios legíveis para as capturas; `createdAgo` recua a data do pedido. */
async function fictional(order: { orderId: string }, createdAgo?: string) {
  await query("update public.orders set customer_name = 'Marina Alves' where id = $1", [order.orderId]);
  await query("update public.order_items set product_name = 'Camiseta de algodão azul', variant_label = null where order_id = $1", [order.orderId]);
  if (createdAgo) await query("update public.orders set created_at = now() - $2::interval where id = $1", [order.orderId, createdAgo]);
}

/** Eventos anteriores com data passada (a auditoria só aceita inclusão; a mudança final fica com a hora real). */
async function pastEvents(order: { orderId: string; tenantId: string }, events: { action: string; status?: string; ago: string }[]) {
  for (const event of events) {
    await query(
      `insert into public.audit_logs (tenant_id, actor_type, action, resource_type, resource_id, after, created_at)
       values ($1, 'system', $3, 'order', $2, $4, now() - $5::interval)`,
      [order.tenantId, order.orderId, event.action, event.status ? { status: event.status } : {}, event.ago],
    );
  }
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
    // Confirmado e um volume enviado: o topo diz que está a caminho e não pede mais para enviar a mensagem.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido enviado");
    await expect(page.getByTestId("order-headline-message")).toHaveText("Seu pedido está a caminho.");
    await expect(page.getByRole("link", { name: /Enviar pedido/ })).toHaveCount(0);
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
      await expect(cards.nth(0).getByTestId("tracking-copy")).toHaveAccessibleName(/Copiado/);
      await expect(cards.nth(0).getByTestId("tracking-copy")).toHaveAttribute("data-state", "ok");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(tracking);
      // Área de transferência bloqueada: o aviso aparece na tela, não só para leitor de tela.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("bloqueado")) } });
      });
      await cards.nth(0).getByTestId("tracking-copy").click();
      await expect(cards.nth(0).getByTestId("tracking-copy-failed")).toBeVisible();
      await expect(cards.nth(0).getByTestId("tracking-copy-failed")).toHaveText("Não deu para copiar. Selecione o código e copie.");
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
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido entregue");
    await expect(page.getByText(/já está sendo preparado/)).toHaveCount(0);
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
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pronto para retirada");

    await query("update public.fulfillment_packages set status = 'delivered', delivered_at = now(), picked_up_by = 'Cliente sintético' where fulfillment_id = $1", [fulfillmentId]);
    await page.goto(order.url);
    await expect(step(page, "picked_up")).toHaveAttribute("data-latest", "true");
    await expect(page.getByTestId("pickup-code")).toHaveCount(0);
    await expect(page.getByText("482913")).toHaveCount(0);
    await expect(page.getByText("Cliente sintético", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido retirado");
  });

  test("retirada sem endereço cadastrado: oferece o contato da loja", async ({ page }) => {
    const order = await placeOrder(page);
    await query("update public.orders set shipping_provider = 'pickup' where id = $1", [order.orderId]);
    const before = (await query("select address_street from public.tenants where id = $1", [order.tenantId])).rows[0].address_street as string | null;
    await query("update public.tenants set address_street = null where id = $1", [order.tenantId]);
    try {
      await page.goto(order.url);
      const block = page.getByTestId("pickup-without-address");
      await expect(block).toContainText("Retire seu pedido diretamente na loja.");
      await expect(block).toContainText("Fale com a loja para combinar o local e o horário:");
      await expect(block.getByRole("link", { name: /WhatsApp/ })).toBeVisible();
    } finally {
      await query("update public.tenants set address_street = $2 where id = $1", [order.tenantId, before]);
    }
  });

  test("pago depois do cancelamento (as duas datas): o pagamento vem depois de \"Pedido cancelado\" e o topo fala da devolução", async ({ page }) => {
    const order = await placeOrder(page);
    await cancelOrder(order);
    await confirmPaymentAfterCancel(order);
    await page.goto(order.url);
    await expect(steps(page)).toHaveCount(3);
    await expect(steps(page).nth(1)).toHaveAttribute("data-step", "cancelled");
    await expect(steps(page).nth(2)).toHaveAttribute("data-step", "paid");
    await expect(steps(page).nth(2)).toContainText("Pagamento recebido depois do cancelamento");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido cancelado");
    await expect(page.getByTestId("order-headline-message")).toHaveText("Seu pagamento chegou depois do cancelamento. Fale com a loja para combinar a devolução.");
    await expect(page.getByText(/^Obrigado,/)).toHaveCount(0);
  });

  test("pago e depois cancelado pelas funções reais: pagamento antes do cancelamento e frase neutra", async ({ page }) => {
    const order = await placeOrder(page);
    await confirmPayment(order);
    await cancelOrder(order);
    await page.goto(order.url);
    await expect(steps(page).nth(1)).toHaveAttribute("data-step", "paid");
    await expect(steps(page).last()).toHaveAttribute("data-step", "cancelled");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido cancelado");
    await expect(page.getByTestId("order-headline-message")).toHaveText("Este pedido foi cancelado e o pagamento consta como aprovado. Fale com a loja para combinar a devolução.");
    await expect(page.getByText(/depois do cancelamento/)).toHaveCount(0);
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
    await expect(page.getByText(/^Obrigado,/)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Enviar pedido/ })).toHaveCount(0);
  });

  // A vitrine segue o tema da loja, não o do aparelho: as capturas ficam no tema claro da loja de teste.
  // Nome e produto fictícios legíveis; datas diferentes por etapa (eventos anteriores gravados com data passada
  // na auditoria sintética; a última mudança fica com a hora real).
  test("capturas 360 e 1280: todos os estados", async ({ page }, info) => {
    test.skip(info.project.name !== "chromium", "larguras definidas no próprio teste");

    async function shoot(url: string, label: string, ready: () => Promise<void>) {
      for (const width of [360, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(url);
        await ready();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        await capture(page, info, `${label}-${width}`);
      }
    }
    const timelineVisible = () => expect(page.getByTestId("order-timeline")).toBeVisible();

    // Aguardando pagamento, com Pix.
    const pixBefore = (await query("select pix_enabled, pix_key, pix_key_type, pix_recipient_name, address_city from public.tenants where slug = $1", [slug])).rows[0];
    await query(
      "update public.tenants set pix_enabled = true, pix_key = 'pix-sintetico@example.test', pix_key_type = 'email', pix_recipient_name = 'Loja Sintetica', address_city = coalesce(address_city, 'Sao Paulo') where slug = $1",
      [slug],
    );
    try {
      const waiting = await placeOrder(page, "pix");
      await fictional(waiting);
      await shoot(waiting.url, "pedido-aguardando-pix", () => expect(page.getByRole("heading", { name: "Pagamento via Pix" })).toBeVisible());
    } finally {
      await query("update public.tenants set pix_enabled = $2, pix_key = $3, pix_key_type = $4, pix_recipient_name = $5, address_city = $6 where slug = $1", [
        slug,
        pixBefore.pix_enabled,
        pixBefore.pix_key,
        pixBefore.pix_key_type,
        pixBefore.pix_recipient_name,
        pixBefore.address_city,
      ]);
    }

    // Pago e em separação.
    const preparing = await placeOrder(page);
    await fictional(preparing, "26 hours");
    await pastEvents(preparing, [{ action: "ORDER_PAYMENT_CONFIRMED", ago: "25 hours" }, { action: "ORDER_STATUS_CHANGED", status: "PAID", ago: "25 hours" }]);
    await query("update public.orders set status = 'PREPARING', payment_status = 'APPROVED' where id = $1", [preparing.orderId]);
    await shoot(preparing.url, "pedido-pago-em-separacao", timelineVisible);

    // Enviado, um volume.
    const shipped = await placeOrder(page);
    await fictional(shipped, "3 days");
    await pastEvents(shipped, [
      { action: "ORDER_PAYMENT_CONFIRMED", ago: "70 hours" },
      { action: "ORDER_STATUS_CHANGED", status: "PAID", ago: "70 hours" },
      { action: "ORDER_STATUS_CHANGED", status: "PREPARING", ago: "2 days" },
    ]);
    await query("update public.orders set status = 'SHIPPED', payment_status = 'APPROVED' where id = $1", [shipped.orderId]);
    await seedPackages(shipped, [{ status: "shipped", tracking: "BR987654321BR", carrier: "Correios" }]);
    await query("update public.fulfillment_packages set packed_at = now() - interval '30 hours', shipped_at = now() - interval '26 hours' where tenant_id = $1 and tracking_code = 'BR987654321BR'", [shipped.tenantId]);
    await shoot(shipped.url, "pedido-enviado", () => expect(page.getByTestId("tracking-code")).toBeVisible());

    // Entregue.
    const delivered = await placeOrder(page);
    await fictional(delivered, "5 days");
    await pastEvents(delivered, [
      { action: "ORDER_PAYMENT_CONFIRMED", ago: "118 hours" },
      { action: "ORDER_STATUS_CHANGED", status: "PAID", ago: "118 hours" },
      { action: "ORDER_STATUS_CHANGED", status: "PREPARING", ago: "4 days" },
      { action: "ORDER_STATUS_CHANGED", status: "SHIPPED", ago: "3 days" },
    ]);
    await query("update public.orders set status = 'DELIVERED', payment_status = 'APPROVED' where id = $1", [delivered.orderId]);
    await seedPackages(delivered, [{ status: "delivered", tracking: "BR555444333BR", carrier: "Correios" }]);
    await query(
      "update public.fulfillment_packages set packed_at = now() - interval '80 hours', shipped_at = now() - interval '3 days', delivered_at = now() - interval '20 hours' where tenant_id = $1 and tracking_code = 'BR555444333BR'",
      [delivered.tenantId],
    );
    await shoot(delivered.url, "pedido-entregue", () => expect(page.getByRole("heading", { level: 1 })).toHaveText("Pedido entregue"));

    // Dois volumes em etapas diferentes.
    const twoBoxes = await placeOrder(page);
    await fictional(twoBoxes, "2 days");
    await pastEvents(twoBoxes, [
      { action: "ORDER_PAYMENT_CONFIRMED", ago: "46 hours" },
      { action: "ORDER_STATUS_CHANGED", status: "PAID", ago: "46 hours" },
    ]);
    await query("update public.orders set status = 'PREPARING', payment_status = 'APPROVED' where id = $1", [twoBoxes.orderId]);
    await seedPackages(twoBoxes, [{ status: "shipped", tracking: "BR123456789BR", carrier: "Correios" }, { status: "picking" }]);
    await shoot(twoBoxes.url, "pedido-dois-volumes", timelineVisible);

    // Retirada na loja.
    const pickup = await placeOrder(page);
    await fictional(pickup, "28 hours");
    await query("update public.orders set shipping_provider = 'pickup' where id = $1", [pickup.orderId]);
    await pastEvents(pickup, [{ action: "ORDER_PAYMENT_CONFIRMED", ago: "27 hours" }]);
    await query("update public.orders set status = 'PAID', payment_status = 'APPROVED' where id = $1", [pickup.orderId]);
    await seedPackages(pickup, [{ status: "ready_for_pickup", method: "pickup", pickupCode: "482913" }]);
    await shoot(pickup.url, "pedido-retirada", () => expect(page.getByTestId("pickup-code")).toBeVisible());

    // Cancelado.
    const cancelled = await placeOrder(page);
    await fictional(cancelled, "30 hours");
    await query("update public.orders set status = 'CANCELLED' where id = $1", [cancelled.orderId]);
    await shoot(cancelled.url, "pedido-cancelado", timelineVisible);

    // Pago depois do cancelamento.
    const paidAfterCancel = await placeOrder(page);
    await fictional(paidAfterCancel, "2 days");
    await cancelOrder(paidAfterCancel);
    await confirmPaymentAfterCancel(paidAfterCancel);
    await shoot(paidAfterCancel.url, "pedido-pago-apos-cancelamento", () => expect(page.getByTestId("order-headline-message")).toContainText("devolução"));
  });
});
