import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { addBuyerProduct, fillCheckout, login, otherSlug, query, resetCheckoutRateLimit, seedBuyerProduct, seedPaidAfterCancelOrder, slug, unique, watchErrors } from "./local-commerce";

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
  await page.getByRole("main").getByRole("button", { name: "Continuar no WhatsApp", exact: true }).click();
  await expect(page.getByRole("main").getByRole("heading", { name: "Pedido criado com sucesso!" })).toBeVisible();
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

/**
 * Pedido com cartão/Pix pelo provedor, aprovado e depois reembolsado, pelo mesmo caminho do
 * webhook (`apply_payment_update`): o reembolso muda só payment_status, o pedido segue PAID.
 */
async function seedPaidThenRefundedOrder() {
  const tenant = (await query("select id from public.tenants where slug = $1", [slug])).rows[0].id as string;
  const orderNumber = "PED-REEMB-" + unique().toUpperCase();
  const address = { zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
  const orderId = (
    await query(
      `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
       values ($1, $2, 'Cliente sintético reembolsado', 'reembolso-' || $3 || '@example.test', '11912345678', $4, 120, 120) returning id`,
      [tenant, orderNumber, unique(), address],
    )
  ).rows[0].id as string;
  await query("select create_payment_for_order($1, $2, 'mercadopago')", [tenant, orderId]);
  await query("select attach_payment_preference($1, $2, $3)", [tenant, orderId, "pref-e2e-" + unique()]);
  const paymentId = "mp-" + unique();
  await query("select apply_payment_update($1, $2, 'mercadopago', $3, 'APPROVED', 'pix', 120)", [tenant, orderId, paymentId]);
  await query("select apply_payment_update($1, $2, 'mercadopago', $3, 'REFUNDED', 'pix', 120)", [tenant, orderId, paymentId]);
  const row = (await query("select status, payment_status from public.orders where id = $1", [orderId])).rows[0];
  expect(row, "reembolso mantém o pedido PAID").toEqual({ status: "PAID", payment_status: "REFUNDED" });
  return { tenantId: tenant, orderId, orderNumber };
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
    const task = page.getByRole("main").getByTestId(`panel-task-${key}`);
    await expect(task).toBeVisible({ timeout: 5000 });
    // O número vem do título ("3 pedidos pagos…"), não do texto do ícone (ligaduras como "inventory_2").
    const shown = Number(/(?:^|\s)(\d+) (?:pedidos?|pagamentos?|retiradas?|produtos?)\b/.exec(await task.innerText())?.[1]);
    expect(shown).toBeGreaterThan(0);
    const href = (await task.getAttribute("href"))!;
    await task.click();
    await page.waitForURL((url) => url.pathname + url.search === href);
    const path = new URL(page.url()).pathname;
    const total = page.getByRole("main").getByTestId(TOTAL_TESTID[path] ?? `no-total-for-${path}`);
    await expect(total).toBeVisible({ timeout: 5000 });
    expect(Number(await total.getAttribute("data-total"))).toBe(shown);
    if (expectInList) await expect(page.getByRole("main").getByText(expectInList).filter({ visible: true }).first()).toBeVisible({ timeout: 5000 });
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
    // Pago e depois reembolsado (segue PAID, com payment_status REFUNDED): não pode virar "pago para preparar".
    const refunded = await seedPaidThenRefundedOrder();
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

    // O reembolsado não está entre os "pagos para preparar" (a contagem acima já bateu com esta lista).
    await page.goto("/painel/pedidos?alerta=preparar");
    await expect(page.getByRole("main").getByTestId("ready-to-prepare-filter")).toBeVisible();
    await expect(page.getByRole("main").getByText(toPrepare.orderNumber).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByRole("main").getByText(refunded.orderNumber).filter({ visible: true })).toHaveCount(0);

    // Os filtros mostram só o que pede a tarefa: o pedido já confirmado não está entre os "para confirmar".
    await page.goto("/painel/pedidos?alerta=confirmar-pagamento");
    await expect(page.getByRole("main").getByTestId("awaiting-payment-filter")).toBeVisible();
    await expect(page.getByRole("main").getByText(toPrepare.orderNumber).filter({ visible: true })).toHaveCount(0);
    // A lista de "pago após cancelar" desta loja não traz o pedido da outra.
    await page.goto("/painel/pedidos?alerta=cancelado-com-pagamento");
    await expect(page.getByRole("main").getByText(otherStore.orderNumber).filter({ visible: true })).toHaveCount(0);

    // Celular de 360 px: a primeira tarefa aparece sem rolar.
    if (info.project.name === "mobile-360") {
      await page.goto("/painel");
      const first = page.getByRole("main").getByTestId("panel-tasks").getByRole("link").first();
      const box = await first.boundingBox();
      expect(box, "primeira tarefa na tela").not.toBeNull();
      expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    }

    // Loja que já vendeu: sem "Comece a vender".
    await page.goto("/painel");
    await expect(page.getByRole("main").getByTestId("panel-tasks")).toBeVisible();
    await expect(page.getByRole("main").getByTestId("start-selling")).toHaveCount(0);

    if (info.project.name === "chromium") {
      // Menu em 1280 x 720: sem o antigo botão de IA (levava a "em breve") e cada item
      // alcançável pelo teclado, dentro da tela (a lista rola).
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto("/painel");
      const sidebar = page.getByRole("navigation", { name: "Menu do painel" }).and(page.locator('[data-testid="panel-sidebar"]'));
      await expect(sidebar).toBeVisible();
      await expect(sidebar.getByText("Only Seller AI Spark")).toHaveCount(0);
      // Menu em grupos (JON-266 F): abre todos os grupos para conferir que cada item continua alcançável pelo teclado e à vista.
      const closed = sidebar.locator('button[aria-expanded="false"]');
      while ((await closed.count()) > 0) await closed.first().click();
      // Espera as transições de abrir os grupos acabarem: o foco rola a lista até o item com o layout da hora, e um
      // grupo ainda abrindo (máquina lenta) muda a altura depois (flake de "Suporte visível com o foco", 1 em 252).
      await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
      const names = (await sidebar.getByRole("link").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
      expect(names.some((n) => n.includes("Equipe"))).toBe(true);
      const reached = new Set<string>();
      await page.locator("body").focus();
      for (let i = 0; i < 80 && reached.size < names.length; i++) {
        await page.keyboard.press("Tab");
        const focused = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el?.closest('[data-testid="panel-sidebar"]') || el.tagName !== "A") return null;
          const r = el.getBoundingClientRect();
          const list = el.closest('[data-testid="panel-sidebar"]')!.querySelector("div.overflow-y-auto");
          return { text: el.innerText.replace(/\s+/g, " ").trim(), inView: r.top >= 0 && r.bottom <= innerHeight, geometry: `top=${Math.round(r.top)} bottom=${Math.round(r.bottom)} innerHeight=${innerHeight} scrollTop=${Math.round(list?.scrollTop ?? -1)} scrollHeight=${list?.scrollHeight ?? -1}` };
        });
        if (focused) {
          expect(focused.inView, `${focused.text} visível com o foco (${focused.geometry})`).toBe(true);
          reached.add(focused.text);
        }
      }
      expect([...reached].sort()).toEqual([...names].sort());
    }

    // Capturas (uma vez só, no perfil de computador): 360 e 1280, claro e escuro.
    if (info.project.name === "chromium") {
      for (const scheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
          await page.goto("/painel");
          await expect(page.locator("html")).toHaveAttribute("data-theme", scheme);
          await expect(page.getByRole("main").getByTestId("panel-tasks")).toBeVisible();
          await capture(page, info, `depois-painel-${width}-${scheme === "light" ? "claro" : "escuro"}`);
        }
      }
    }
    expect(errors).toEqual([]);
  });

  test("menu sem Marketing (só levava a 'em breve')", async ({ page }) => {
    await login(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/painel");
    const sidebar = page.getByRole("navigation", { name: "Menu do painel" }).and(page.locator('[data-testid="panel-sidebar"]'));
    await expect(sidebar.locator('a[href="/painel/pedidos"]')).toBeVisible();
    await expect(sidebar.locator('a[href="/painel/marketing"]')).toHaveCount(0);
    await expect(sidebar).not.toContainText("Marketing");
  });

  test("função sem acesso a produtos não vê a tarefa de estoque; sem acesso a nada, não vê o bloco", async ({ page }) => {
    await seedBuyerProduct(0);
    const operator = process.env.E2E_OPERATOR_EMAIL ?? roleEmails().OPERATOR;
    await login(page, operator);
    await page.goto("/painel");
    await expect(page.getByRole("main").getByTestId("panel-task-out_of_stock")).toHaveCount(0);

    await page.context().clearCookies();
    await login(page, roleEmails().SUPPORT);
    await page.goto("/painel");
    await expect(page.getByRole("main").getByRole("heading", { level: 1, name: "Loja E2E" })).toBeVisible();
    await expect(page.getByRole("main").getByTestId("panel-tasks")).toHaveCount(0);
    await expect(page.getByRole("main").getByTestId("panel-tasks-done")).toHaveCount(0);
  });
});
