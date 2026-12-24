import { expect, test, type Page } from "@playwright/test";

import { login, query, seedPaidAfterCancelOrder, unique, watchErrors } from "./local-commerce";

/**
 * JON-222 rev4/4b — pedido cancelado com pagamento aprovado, no navegador com
 * Supabase local descartável e dados sintéticos.
 *
 * Caminho do lojista: item no resumo do painel → lista filtrada com a
 * marcação → aviso no pedido dizendo o que fazer. Um reembolso posterior
 * tira o aviso; um pedido pago normal nunca tem aviso. Em 360 px nenhuma
 * dessas telas rola na horizontal.
 */
test.describe("Pagamento recebido em pedido cancelado", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  async function noHorizontalScroll(page: Page) {
    const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    expect(size.scroll, "sem rolagem horizontal").toBeLessThanOrEqual(size.width);
  }

  test("painel → lista filtrada → aviso no pedido; reembolso tira o aviso", async ({ page }) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const order = await seedPaidAfterCancelOrder();

    // Pedido normal pago, mesma loja: nunca recebe aviso.
    const normalId = (
      await query(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente sintético pago', $3, '11912345678', '{"zip":"01310100","street":"Av. Paulista","number":"1000","neighborhood":"Bela Vista","city":"São Paulo","state":"SP"}', 80, 80) returning id`,
        [order.tenantId, "PED-PAGO-" + unique().toUpperCase(), "pago-" + unique() + "@example.test"],
      )
    ).rows[0].id as string;
    await query("select create_payment_for_order($1, $2, 'mercadopago')", [order.tenantId, normalId]);
    await query("select attach_payment_preference($1, $2, $3)", [order.tenantId, normalId, "pref-e2e-" + unique()]);
    await query("select apply_payment_update($1, $2, 'mercadopago', $3, 'APPROVED', 'pix', 80)", [order.tenantId, normalId, "mp-" + unique()]);

    await login(page);

    // 1. Resumo do painel.
    await page.goto("/painel");
    const card = page.getByTestId("paid-after-cancel-card");
    await expect(card).toBeVisible();
    await expect(card.getByRole("heading")).toHaveText(/^\d+ pedidos? cancelados? com pagamento recebido$/);
    await expect(card).toContainText("devolva o valor ao cliente ou combine com ele");
    await noHorizontalScroll(page);

    // 2. Lista filtrada pelo link do card (mesma consulta da contagem).
    await card.getByRole("link", { name: "Ver pedidos" }).click();
    await expect(page).toHaveURL(/\/painel\/pedidos\?alerta=cancelado-com-pagamento$/);
    await expect(page.getByRole("status").filter({ hasText: "Mostrando só pedidos cancelados com pagamento recebido" })).toBeVisible();
    await expect(page.getByLabel("Só cancelados com pagamento")).toBeChecked();
    const row = page.getByText(order.orderNumber).filter({ visible: true }).first();
    await expect(row).toBeVisible();
    await expect(page.getByTestId("paid-after-cancel-badge").filter({ visible: true }).first()).toHaveText(/Cancelado com pagamento/);
    await expect(page.getByText(/PED-PAGO-/).filter({ visible: true })).toHaveCount(0);
    await noHorizontalScroll(page);

    // 3. Aviso destacado no pedido, com o que fazer.
    await page.goto(`/painel/pedidos/${order.orderId}`);
    // Visível: durante o streaming o mesmo nó pode existir duas vezes por um instante (uma cópia oculta).
    const alert = page.getByTestId("paid-after-cancel-alert").filter({ visible: true });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert.getByRole("heading")).toHaveText("Pagamento recebido depois do cancelamento");
    // Fatos vindos do banco: o pagamento recusado já tinha cancelado o título, então o valor não consta como recebido.
    await expect(alert).toContainText("O pagamento foi aprovado depois que o pedido foi cancelado. O pedido continua cancelado e não foi reaberto.");
    await expect(alert).toContainText("As unidades que o pedido reservou voltaram ao estoque no cancelamento.");
    await expect(alert).toContainText("No financeiro, o valor não está registrado como recebido.");
    await expect(alert).not.toContainText("estoque não foi baixado");
    await expect(alert).toContainText("O que fazer: Confira o pagamento no provedor e devolva o valor ao cliente");
    await expect(alert).toContainText("R$");
    await noHorizontalScroll(page);

    // 3b. Pago e depois cancelado: o título foi liquidado na aprovação e continua assim.
    const paidFirstId = (
      await query(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente sintético pago antes', $3, '11912345678', '{"zip":"01310100","street":"Av. Paulista","number":"1000","neighborhood":"Bela Vista","city":"São Paulo","state":"SP"}', 90, 90) returning id`,
        [order.tenantId, "PED-ANTES-" + unique().toUpperCase(), "antes-" + unique() + "@example.test"],
      )
    ).rows[0].id as string;
    await query("select create_payment_for_order($1, $2, 'mercadopago')", [order.tenantId, paidFirstId]);
    await query("select attach_payment_preference($1, $2, $3)", [order.tenantId, paidFirstId, "pref-e2e-" + unique()]);
    await query("select apply_payment_update($1, $2, 'mercadopago', $3, 'APPROVED', 'pix', 90)", [order.tenantId, paidFirstId, "mp-" + unique()]);
    await query("update public.orders set status = 'CANCELLED' where id = $1", [paidFirstId]);
    await page.goto(`/painel/pedidos/${paidFirstId}`);
    const paidFirstAlert = page.getByTestId("paid-after-cancel-alert").filter({ visible: true });
    await expect(paidFirstAlert).toBeVisible();
    await expect(paidFirstAlert).toContainText("No financeiro, o valor está registrado como recebido.");
    await expect(paidFirstAlert).not.toContainText("não entrou no financeiro");
    await noHorizontalScroll(page);

    // 4. Pedido pago normal: sem aviso.
    await page.goto(`/painel/pedidos/${normalId}`);
    await expect(page.getByRole("heading", { level: 1, name: /^Pedido PED-PAGO-/ })).toBeVisible();
    await expect(page.getByTestId("paid-after-cancel-alert")).toHaveCount(0);

    // 5. O provedor confirma o reembolso: o aviso some do pedido e da lista filtrada.
    await query("select apply_payment_update($1, $2, 'mercadopago', $3, 'REFUNDED', 'pix', 120)", [order.tenantId, order.orderId, order.paymentId]);
    await page.goto(`/painel/pedidos/${order.orderId}`);
    await expect(page.getByRole("heading", { level: 1, name: `Pedido ${order.orderNumber}` })).toBeVisible();
    await expect(page.getByTestId("paid-after-cancel-alert")).toHaveCount(0);
    await page.goto("/painel/pedidos?alerta=cancelado-com-pagamento");
    await expect(page.getByRole("status").filter({ hasText: "Mostrando só pedidos cancelados" })).toBeVisible();
    await expect(page.getByText(order.orderNumber).filter({ visible: true })).toHaveCount(0);

    expect(errors).toEqual([]);
  });
});
