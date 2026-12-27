import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { addBuyerProduct, fillCheckout, login, otherSlug, query, resetCheckoutRateLimit, seedBuyerProduct, seedPaidAfterCancelOrder, unique, watchErrors } from "./local-commerce";

/**
 * JON-222 visual 5 F — "Para fazer agora" no início do painel, com Supabase
 * local descartável e dados sintéticos. Cada número é o total da lista que
 * o link abre; pedido de outra loja não entra; a função sem permissão não
 * vê a tarefa; em 360 px a primeira tarefa aparece sem rolar. Leitura que
 * falha e loja sem pedido: tests/unit/panel-tasks.test.tsx.
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const roleEmails = () => JSON.parse(process.env.E2E_ROLE_EMAILS ?? "{}") as Record<string, string>;

async function ownerOf(tenantId: string): Promise<string> {
  return (await query("select m.user_id from public.tenant_members m join public.roles r on r.id = m.role_id where m.tenant_id = $1 and r.key = 'OWNER' and m.status = 'active' limit 1", [tenantId])).rows[0].user_id as string;
}

/** Pedido pelo WhatsApp, pelo checkout de verdade: pagamento combinado com a loja (EXTERNAL). */
async function placeWhatsAppOrder(page: Page) {
  await resetCheckoutRateLimit();
  const item = await seedBuyerProduct(5);
  await addBuyerProduct(page, item.productSlug);
  await fillCheckout(page);
  await page.getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
  const orderId = new URL(page.url()).pathname.split("/").at(-1)!;
  const row = (await query("select tenant_id, order_number from public.orders where id = $1", [orderId])).rows[0] as { tenant_id: string; order_number: string };
  return { orderId, tenantId: row.tenant_id, orderNumber: row.order_number };
}

type Order = Awaited<ReturnType<typeof placeWhatsAppOrder>>;

async function confirmPayment(order: Order) {
  await query("select public.confirm_external_payment($1, $2, 'Pix conferido (sintético)')", [order.tenantId, order.orderId], await ownerOf(order.tenantId));
}

/** Em preparação, com um volume na etapa pedida (conferido para despachar, ou pronto para retirar). */
async function withPackage(order: Order, stage: "packed" | "ready_for_pickup") {
  await confirmPayment(order);
  await query("select public.update_order_status($1, $2, 'PREPARING', 'Separando (sintético)')", [order.tenantId, order.orderId], await ownerOf(order.tenantId));
  const fulfillmentId = (
    await query("insert into public.fulfillments (tenant_id, source_type, source_id, source_ref, channel) values ($1, 'site_order', $2, $3, 'Site') returning id", [order.tenantId, order.orderId, order.orderNumber])
  ).rows[0].id as string;
  await query("insert into public.fulfillment_packages (tenant_id, fulfillment_id, number, method, status, pickup_code) values ($1, $2, 1, $3, $4, $5)", [
    order.tenantId,
    fulfillmentId,
    stage === "packed" ? "shipping" : "pickup",
    stage,
    stage === "packed" ? null : "482913",
  ]);
}

const TOTAL_TESTID: Record<string, string> = {
  "/painel/pedidos": "orders-total",
  "/painel/expedicao": "fulfillment-stage",
  "/painel/produtos": "out-of-stock-filter",
};

/** O número da tarefa no painel é o total da lista que o link abre (repete se outro teste mexer na loja no meio). */
async function expectCountMatchesList(page: Page, key: string, expectInList?: string) {
  await expect(async () => {
    await page.goto("/painel");
    const task = page.getByTestId(`panel-task-${key}`);
    await expect(task).toBeVisible({ timeout: 5000 });
    // O número vem do título ("3 pedidos pagos…"), não do texto do ícone (ligaduras como "inventory_2").
    const shown = Number(/(?:^|\s)(\d+) (?:pedidos?|pagamentos?|retiradas?|produtos?)\b/.exec(await task.innerText())?.[1]);
    expect(shown).toBeGreaterThan(0);
    const href = (await task.getAttribute("href"))!;
    await task.click();
    await page.waitForURL((url) => url.pathname + url.search === href);
    const path = new URL(page.url()).pathname;
    const total = page.getByTestId(TOTAL_TESTID[path] ?? `no-total-for-${path}`);
    await expect(total).toBeVisible({ timeout: 5000 });
    expect(Number(await total.getAttribute("data-total"))).toBe(shown);
    if (expectInList) await expect(page.getByText(expectInList).filter({ visible: true }).first()).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 60_000 });
}

async function capture(page: Page, info: TestInfo, label: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: info.outputPath(label + ".png"), fullPage: true });
}

test.describe("Para fazer agora", () => {
  test("cada número é o total da lista; outra loja não entra; permissões; 360 px; capturas", async ({ page }, info) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);

    const awaiting = await placeWhatsAppOrder(page);
    const toPrepare = await placeWhatsAppOrder(page);
    await confirmPayment(toPrepare);
    const toShip = await placeWhatsAppOrder(page);
    await withPackage(toShip, "packed");
    const toPickUp = await placeWhatsAppOrder(page);
    await withPackage(toPickUp, "ready_for_pickup");
    const outOfStock = await seedBuyerProduct(0);
    // Pedido de outra loja que entraria em "pago após cancelar": não pode aparecer aqui.
    const otherStore = await seedPaidAfterCancelOrder(otherSlug);

    await login(page);
    await expectCountMatchesList(page, "confirm_payment", awaiting.orderNumber);
    await expectCountMatchesList(page, "prepare", toPrepare.orderNumber);
    await expectCountMatchesList(page, "ship", toShip.orderNumber);
    await expectCountMatchesList(page, "pickup", toPickUp.orderNumber);
    await expectCountMatchesList(page, "out_of_stock", outOfStock.name);

    // Os filtros mostram só o que pede a tarefa: o pedido já confirmado não está entre os "para confirmar".
    await page.goto("/painel/pedidos?alerta=confirmar-pagamento");
    await expect(page.getByTestId("awaiting-payment-filter")).toBeVisible();
    await expect(page.getByText(toPrepare.orderNumber).filter({ visible: true })).toHaveCount(0);
    // A lista de "pago após cancelar" desta loja não traz o pedido da outra.
    await page.goto("/painel/pedidos?alerta=cancelado-com-pagamento");
    await expect(page.getByText(otherStore.orderNumber).filter({ visible: true })).toHaveCount(0);

    // Celular de 360 px: a primeira tarefa aparece sem rolar.
    if (info.project.name === "mobile-360") {
      await page.goto("/painel");
      const first = page.getByTestId("panel-tasks").getByRole("link").first();
      const box = await first.boundingBox();
      expect(box, "primeira tarefa na tela").not.toBeNull();
      expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    }

    // Capturas (uma vez só, no perfil de computador): 360 e 1280, claro e escuro.
    if (info.project.name === "chromium") {
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
          await page.goto("/painel");
          await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
          await expect(page.getByTestId("panel-tasks")).toBeVisible();
          await capture(page, info, `depois-painel-${width}-${scheme === "light" ? "claro" : "escuro"}`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  test("função sem acesso a produtos não vê a tarefa de estoque; sem acesso a nada, não vê o bloco", async ({ page }) => {
    await seedBuyerProduct(0);
    const operator = process.env.E2E_OPERATOR_EMAIL ?? roleEmails().OPERATOR;
    await login(page, operator);
    await page.goto("/painel");
    await expect(page.getByTestId("panel-task-out_of_stock")).toHaveCount(0);

    await page.context().clearCookies();
    await login(page, roleEmails().SUPPORT);
    await page.goto("/painel");
    await expect(page.getByRole("heading", { level: 1, name: "Loja E2E" })).toBeVisible();
    await expect(page.getByTestId("panel-tasks")).toHaveCount(0);
    await expect(page.getByTestId("panel-tasks-done")).toHaveCount(0);
  });
});
