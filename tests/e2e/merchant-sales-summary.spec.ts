import { expect, test, type Page } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * Card "Vendas — todos os canais" no painel, contra o Supabase local
 * descartável. O pedido do Mercado Livre é injetado pela mesma função que a
 * sincronização usa (sales_channel_upsert_order, como service_role): nada é
 * lido nem escrito no Mercado Livre.
 *
 * A loja de teste é compartilhada com outras specs, então o teste mede a
 * diferença: com o painel aberto, uma venda paga de R$ 10 entra e o total
 * sobe R$ 10 sozinho (sem recarregar a página); cancelada, volta.
 */

function cents(text: string): number {
  const digits = text.replace(/[^\d,]/g, "").replace(",", ".");
  return Math.round(Number.parseFloat(digits) * 100);
}

async function totalCents(page: Page) {
  return cents((await page.getByTestId("sales-total").textContent()) ?? "");
}

async function channelCents(page: Page, channel: string) {
  return cents((await page.locator(`[data-testid="sales-channel"][data-channel="${channel}"]`).getByTestId("sales-channel-amount").textContent()) ?? "");
}

function mlOrder(id: string, status: string, updatedAt: string, paidAt: string) {
  return {
    external_order_id: id,
    external_status: status,
    vexo_status: status === "paid" ? "PAID" : "CANCELLED",
    currency: "BRL",
    total_amount: 10,
    paid_amount: 10,
    ordered_at: paidAt,
    external_updated_at: updatedAt,
    external_closed_at: paidAt,
    shipping_id: null,
    shipment_known: false,
    items: [{ external_item_id: "MLB" + id, external_variation_id: null, seller_sku: null, title: "Venda painel", quantity: 1, unit_price: 10 }],
  };
}

async function connectMl(tid: string, tag: string) {
  await query("update public.sales_channel_connections set status='disconnected' where tenant_id=$1 and channel='mercadolivre' and status<>'disconnected'", [tid]);
  return (
    await query(
      "select public.sales_channel_connect($1,'mercadolivre',$2,'LOJA_PAINEL','MLB','a','r',now()+interval '6 hours',now()+interval '180 days') as id",
      [tid, "E2E-SUM-" + tag],
    )
  ).rows[0].id as string;
}

async function sell(connectionId: string, orderId: string, status: string, paidAt: Date, offsetMs = 0) {
  await query("select public.sales_channel_upsert_order($1,$2::jsonb)", [
    connectionId,
    JSON.stringify(mlOrder(orderId, status, new Date(paidAt.getTime() + offsetMs).toISOString(), paidAt.toISOString())),
  ]);
}

/**
 * O card só aparece depois da primeira venda da loja (regra do "O que fazer agora", JON-247: sem venda, a fila de
 * primeiros passos vem no lugar). O spec não pode depender de outro spec ter vendido antes: com o CI dividido em
 * partes, ele cai em partes onde nada vendeu. Semeia uma venda paga própria antes de abrir o painel.
 */
async function seedFirstSale(connectionId: string) {
  await sell(connectionId, "6" + Date.now().toString().slice(-9), "paid", new Date());
}

test.describe("Painel: vendas de todos os canais", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("tempo real: venda nova no Mercado Livre soma no total em segundos, sem recarregar; cancelada, sai", async ({ page }, info) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const connectionId = await connectMl(tid, unique());
    await seedFirstSale(connectionId);

    await login(page);
    await page.goto("/painel");
    const card = page.getByTestId("sales-summary");
    await expect(card.getByRole("heading", { name: "Vendas — todos os canais" })).toBeVisible();
    // A loja online sempre; o Mercado Livre porque está conectado. PDV, Shopee e TikTok Shop só
    // aparecem ligados ou com venda no período (regra: tests/unit/sales-summary.test.ts).
    for (const label of ["Loja online", "Mercado Livre"]) {
      await expect(card.getByRole("link", { name: label })).toBeVisible();
    }
    await expect(card.getByRole("link", { name: "Hoje" })).toHaveAttribute("aria-current", "page");
    await expect(card.getByTestId("live-status")).toHaveAttribute("data-state", "live", { timeout: 15000 });
    const before = await totalCents(page);
    const mlBefore = await channelCents(page, "mercadolivre");

    // Venda paga agora no Mercado Livre, com o painel aberto: aparece em segundos
    // (bem antes da reserva de 30 s).
    const now = new Date();
    const orderId = "8" + Date.now().toString().slice(-9);
    const startedAt = Date.now();
    await sell(connectionId, orderId, "paid", now);
    await expect.poll(() => totalCents(page), { timeout: 10000 }).toBe(before + 1000);
    expect(Date.now() - startedAt).toBeLessThan(10000);
    expect(await channelCents(page, "mercadolivre")).toBe(mlBefore + 1000);
    await visual(page, info, "painel-vendas");

    // Cancelada: o valor volta, também na hora.
    await sell(connectionId, orderId, "cancelled", now, 60_000);
    await expect.poll(() => totalCents(page), { timeout: 10000 }).toBe(before);

    // Período troca pela URL e mantém o card.
    await card.getByRole("link", { name: "Este mês" }).click();
    await expect(page).toHaveURL(/periodo=mes/);
    await expect(page.getByTestId("sales-summary").getByRole("link", { name: "Este mês" })).toHaveAttribute("aria-current", "page");
    expect(await totalCents(page)).toBeGreaterThanOrEqual(before);

    await query("update public.sales_channel_connections set status='disconnected' where id=$1", [connectionId]);
    expect(errors).toEqual([]);
  });

  test("reserva: sem tempo real, a venda aparece em até 30 s", async ({ page }) => {
    test.setTimeout(120000);
    const tid = await tenantId();
    const connectionId = await connectMl(tid, unique());
    await seedFirstSale(connectionId);

    // Derruba o WebSocket do Realtime de propósito.
    await page.routeWebSocket(/\/realtime\//, (ws) => ws.close());
    await page.clock.install();
    await login(page);
    await page.goto("/painel");
    const card = page.getByTestId("sales-summary");
    await expect(card.getByRole("heading", { name: "Vendas — todos os canais" })).toBeVisible();
    await expect(card.getByTestId("live-status")).not.toHaveAttribute("data-state", "live");
    const before = await totalCents(page);

    const orderId = "7" + Date.now().toString().slice(-9);
    await sell(connectionId, orderId, "paid", new Date());
    await page.clock.fastForward(31_000);
    await expect.poll(() => totalCents(page)).toBe(before + 1000);

    await sell(connectionId, orderId, "cancelled", new Date(), 60_000);
    await query("update public.sales_channel_connections set status='disconnected' where id=$1", [connectionId]);
  });
});
