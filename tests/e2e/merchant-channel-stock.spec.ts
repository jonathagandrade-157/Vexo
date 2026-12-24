import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * Estoque local x pedidos do Mercado Livre, no navegador, contra o Supabase
 * local descartável. O pedido do canal é injetado pela mesma função que a
 * sincronização usa (sales_channel_upsert_order, como service_role): nada é
 * lido nem escrito no Mercado Livre.
 *
 * Roteiro: ativa a atualização de estoque, recebe venda paga de 2 camisetas M
 * sem vínculo, vê a pendência, confere que a sugestão pelo SKU NÃO baixa nada
 * sozinha, confirma o vínculo (10 → 8, G intacta), recebe cancelamento após
 * o envio, vê a revisão e devolve ao estoque uma única vez (8 → 10).
 */

async function seedShirt(tid: string, tag: string) {
  const product = (
    await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,59.9,'active') returning id", [tid, "Camiseta canal " + tag, "canal-" + tag])
  ).rows[0].id as string;
  const option = async (name: string, position: number) =>
    (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,$3,$4) returning id", [tid, product, name, position])).rows[0].id as string;
  const value = async (optionId: string, v: string, position: number) =>
    (await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,$3,$4) returning id", [tid, optionId, v, position])).rows[0]
      .id as string;
  const color = await option("Cor", 0);
  const size = await option("Tamanho", 1);
  const black = await value(color, "Preta", 0);
  const variant = async (sizeValue: string, position: number, sku: string, stock: number) => {
    const sizeId = await value(size, sizeValue, position);
    const id = (
      await query(
        "insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,50,$4::uuid[],true) returning id",
        [tid, product, sku, [black, sizeId].sort()],
      )
    ).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,$4)", [tid, product, id, stock]);
    return id;
  };
  return { product, m: await variant("M", 0, "CAM-M-" + tag, 10), g: await variant("G", 1, "CAM-G-" + tag, 5), skuM: "CAM-M-" + tag };
}

async function stockOf(variantId: string) {
  return (await query("select stock_quantity from public.product_inventory where variant_id=$1", [variantId])).rows[0].stock_quantity as number;
}

function orderPayload(id: string, status: string, updatedAt: string, closedAt: string, sku: string, shipment: { status: string; shippedAt: string | null } | null) {
  return {
    external_order_id: id,
    external_status: status,
    vexo_status: status === "paid" ? "PAID" : "CANCELLED",
    currency: "BRL",
    total_amount: 100,
    paid_amount: status === "paid" ? 100 : 0,
    ordered_at: closedAt,
    external_updated_at: updatedAt,
    external_closed_at: closedAt,
    shipping_id: "SHIP-" + id,
    shipment_known: shipment !== null,
    shipment_status: shipment?.status ?? null,
    shipment_shipped_at: shipment?.shippedAt ?? null,
    items: [{ external_item_id: "MLB" + id, external_variation_id: "777", seller_sku: sku, title: "Camiseta básica anúncio", variation_label: "Cor: Preta · Tamanho: M", quantity: 2, unit_price: 50 }],
  };
}

async function upsert(connectionId: string, payload: unknown) {
  return (await query("select public.sales_channel_upsert_order($1,$2::jsonb) as r", [connectionId, JSON.stringify(payload)])).rows[0].r as string;
}

test.describe("Estoque local pelos pedidos do Mercado Livre", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("vínculo confirmado pelo lojista baixa uma vez; cancelamento após envio fica em revisão e devolve uma vez", async ({ page }, info) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const tag = unique();
    const account = "E2E-ML-" + tag;

    // Uma conexão do Mercado Livre por loja: a de execuções anteriores sai.
    await query(
      "update public.sales_channel_connections set status='disconnected' where tenant_id=$1 and channel='mercadolivre' and status<>'disconnected'",
      [tid],
    );
    const connectionId = (
      await query(
        "select public.sales_channel_connect($1,'mercadolivre',$2,'LOJA_E2E','MLB','access-local','refresh-local',now()+interval '6 hours',now()+interval '180 days') as id",
        [tid, account],
      )
    ).rows[0].id as string;
    const shirt = await seedShirt(tid, tag);

    await login(page);

    // 1. Ativação explícita no painel de canais.
    await page.goto("/painel/canais");
    // Um painel por conexão: a loja pode ter Shopee conectada por outro teste.
    const mlPanel = page.getByRole("region", { name: "Atualização do estoque local — Mercado Livre" });
    // Projetos de viewport reutilizam a loja: o histórico da conexão é preservado.
    await expect(mlPanel.getByTestId("stock-sync-state")).toHaveText(/^(Desativada|Pausada)\.$/);
    await mlPanel.getByRole("button", { name: "Ativar atualização de estoque" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Ativar", exact: true }).click();
    await expect(mlPanel.getByTestId("stock-sync-state")).toContainText("Ativa desde");
    await visual(page, info, "canal-estoque-ativo");

    // 2. Venda paga confirmada no canal depois da ativação, sem vínculo.
    const closedAt = (
      await query("select (max(started_at) + interval '1 second') as t from public.sales_channel_stock_activations where connection_id=$1", [connectionId])
    ).rows[0].t.toISOString() as string;
    const externalId = "9" + Date.now().toString().slice(-9);
    await upsert(connectionId, orderPayload(externalId, "paid", closedAt, closedAt, shirt.skuM, null));

    await page.goto("/painel/canais/pedidos?stock=attention");
    const orderLink = page.getByRole("link", { name: externalId }).first();
    await expect(orderLink).toBeVisible();
    await orderLink.click();
    await expect(page.getByRole("heading", { name: new RegExp(externalId) })).toBeVisible();
    await expect(page.getByTestId("line-status")).toHaveText("Precisa de ação");
    await expect(page.getByText("Item sem vínculo com o catálogo. Confirme a variação correspondente.").first()).toBeVisible();

    // 3. Sugestão pelo SKU aparece, mas nada baixa sem confirmar.
    const suggestion = page.getByRole("button", { name: /Selecionar Camiseta canal .* — Preta \/ M/ }).first();
    await expect(suggestion).toBeVisible();
    await expect(page.getByText("Sugestão pelo SKU do anúncio").first()).toBeVisible();
    expect(await stockOf(shirt.m)).toBe(10);
    await expect(page.getByRole("button", { name: "Confirmar vínculo" })).toBeDisabled();
    await suggestion.click();
    await expect(page.getByRole("status").filter({ hasText: "Selecionado:" })).toContainText("Preta / M");
    await visual(page, info, "canal-estoque-vinculo");
    await page.getByRole("button", { name: "Confirmar vínculo" }).click();

    await expect(page.getByTestId("line-status")).toHaveText("Estoque baixado");
    await expect(page.getByTestId("line-link")).toContainText("Preta / M");
    await expect(page.getByTestId("movements")).toContainText("−2");
    expect(await stockOf(shirt.m)).toBe(8);
    expect(await stockOf(shirt.g)).toBe(5);

    // Reimportar o mesmo pedido pago não baixa de novo.
    const later = new Date(Date.parse(closedAt) + 60_000).toISOString();
    await upsert(connectionId, orderPayload(externalId, "paid", later, closedAt, shirt.skuM, null));
    expect(await stockOf(shirt.m)).toBe(8);

    // 4. Cancelamento depois do envio, sem retorno confirmado: revisão visível.
    const cancelledAt = new Date(Date.parse(closedAt) + 120_000).toISOString();
    await upsert(connectionId, orderPayload(externalId, "cancelled", cancelledAt, closedAt, shirt.skuM, { status: "shipped", shippedAt: later }));
    expect(await stockOf(shirt.m)).toBe(8);
    await page.reload();
    await expect(page.getByText("Em revisão").first()).toBeVisible();
    await expect(page.getByTestId("stock-reason")).toContainText(/envio/i);
    await visual(page, info, "canal-estoque-revisao");

    await page.getByRole("button", { name: "Devolver ao estoque" }).click();
    await page.getByRole("dialog").filter({ hasText: "voltou e está disponível" }).getByRole("button", { name: "Devolver ao estoque" }).click();
    await expect(page.getByText(/Revisão resolvida em .* devolvido ao estoque/)).toBeVisible();
    await expect(page.getByTestId("movements")).toContainText("+2");
    expect(await stockOf(shirt.m)).toBe(10);
    expect(await stockOf(shirt.g)).toBe(5);

    // Novo cancelamento repetido não devolve de novo.
    await upsert(connectionId, orderPayload(externalId, "cancelled", new Date(Date.parse(cancelledAt) + 60_000).toISOString(), closedAt, shirt.skuM, { status: "shipped", shippedAt: later }));
    expect(await stockOf(shirt.m)).toBe(10);
    const moves = await query("select kind, quantity, variant_id from public.sales_channel_stock_movements m join public.sales_channel_orders o on o.id=m.order_id where o.external_order_id=$1 order by kind desc", [externalId]);
    expect(moves.rows).toEqual([
      { kind: "sale", quantity: 2, variant_id: shirt.m },
      { kind: "reversal", quantity: 2, variant_id: shirt.m },
    ]);

    // 5. Pausa preserva o histórico de ativações.
    await page.goto("/painel/canais");
    await mlPanel.getByRole("button", { name: "Pausar atualização de estoque" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Pausar", exact: true }).click();
    await expect(mlPanel.getByTestId("stock-sync-state")).toHaveText("Pausada.");
    await mlPanel.getByText("Histórico de ativações").click();
    await expect(mlPanel.getByText(/pausada por/).first()).toBeVisible();

    expect(errors).toEqual([]);
  });
});
