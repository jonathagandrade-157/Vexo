import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * Shopee no navegador, contra o Supabase local descartável. Catálogo e
 * pedido são injetados pelas mesmas funções que a leitura da API usa
 * (sales_channel_upsert_listings e sales_channel_upsert_order, como
 * service_role): nada é lido nem escrito na Shopee.
 *
 * Roteiro: loja Shopee conectada, atualização de estoque ativada no painel
 * da Shopee, vínculo de uma variação pelo catálogo ANTES de qualquer venda,
 * venda paga baixa uma vez (5 → 4), reimportação não baixa de novo,
 * cancelamento antes da coleta devolve uma vez (4 → 5).
 */

async function seedBag(tid: string, tag: string) {
  const product = (
    await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,90,'active') returning id", [tid, "Bolsa canal " + tag, "bolsa-canal-" + tag])
  ).rows[0].id as string;
  const color = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Cor',0) returning id", [tid, product])).rows[0].id as string;
  const variant = async (value: string, position: number, stock: number) => {
    const valueId = (
      await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,$3,$4) returning id", [tid, color, value, position])
    ).rows[0].id as string;
    const id = (
      await query(
        "insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,90,$4::uuid[],true) returning id",
        [tid, product, `BOL-${value}-${tag}`, [valueId]],
      )
    ).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,$4)", [tid, product, id, stock]);
    return id;
  };
  return { product, blue: await variant("Azul", 0, 10), black: await variant("Preta", 1, 5) };
}

async function stockOf(variantId: string) {
  return (await query("select stock_quantity from public.product_inventory where variant_id=$1", [variantId])).rows[0].stock_quantity as number;
}

function shopeeOrder(id: string, item: string, status: string, updatedAt: string, payTime: string, logistics: string) {
  return {
    external_order_id: id,
    external_pack_id: null,
    external_status: status,
    external_status_detail: null,
    vexo_status: status === "CANCELLED" ? "CANCELLED" : "PAID",
    currency: "BRL",
    total_amount: 90,
    paid_amount: 90,
    ordered_at: payTime,
    external_updated_at: updatedAt,
    external_closed_at: payTime,
    shipping_id: "OFG" + id,
    shipment_known: true,
    shipment_status: logistics,
    shipment_shipped_at: null,
    items: [
      {
        external_item_id: item,
        external_variation_id: "22",
        seller_sku: null,
        title: "Bolsa de couro",
        variation_label: "Cor: Preta",
        quantity: 1,
        unit_price: 90,
        currency: "BRL",
      },
    ],
  };
}

test.describe("Shopee: catálogo e estoque local", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("vínculo pelo catálogo antes da venda; venda paga baixa uma vez e cancelamento antes da coleta devolve", async ({ page }, info) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const tag = unique();
    const item = String(Date.now()).slice(-9);

    // Uma conexão por loja e canal: reconectar com outra loja fecha a ativação anterior.
    const connectionId = (
      await query(
        "select public.sales_channel_connect($1,'shopee',$2,'Loja Shopee E2E','BR','access-local','refresh-local',now()+interval '4 hours',now()+interval '30 days') as id",
        [tid, "E2E-SHP-" + tag],
      )
    ).rows[0].id as string;
    const bag = await seedBag(tid, tag);
    const listing = (variation: string, label: string, stock: number) => ({
      external_item_id: item,
      external_variation_id: variation,
      title: "Bolsa de couro " + tag,
      item_sku: "BOL",
      variation_sku: `BOL-${label.toUpperCase()}-SHP`,
      variation_label: "Cor: " + label,
      item_status: "NORMAL",
      variation_status: "MODEL_NORMAL",
      channel_stock: stock,
      gtin: null,
      external_updated_at: new Date().toISOString(),
    });
    await query("select public.sales_channel_upsert_listings($1,$2::jsonb)", [connectionId, JSON.stringify([listing("21", "Azul", 3), listing("22", "Preta", 2)])]);

    await login(page);

    // 1. Card da Shopee conectado e painel de estoque próprio.
    await page.goto("/painel/canais");
    const card = page.locator('[data-channel="shopee"]').first();
    await expect(card.getByText("Conectado", { exact: true })).toBeVisible();
    await expect(card).toContainText("Loja Shopee E2E");
    const panel = page.getByRole("region", { name: "Atualização do estoque local — Shopee" });
    await expect(panel.getByTestId("stock-sync-state")).toHaveText(/^(Desativada|Pausada)\.$/);
    await panel.getByRole("button", { name: "Ativar atualização de estoque" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Ativar", exact: true }).click();
    await expect(panel.getByTestId("stock-sync-state")).toContainText("Ativa desde");
    await visual(page, info, "shopee-canal-ativo");

    // 2. Catálogo: vincula a variação Preta antes de qualquer venda.
    await card.getByRole("link", { name: "Ver anúncios e vínculos" }).click();
    await expect(page.getByRole("heading", { name: "Anúncios — Shopee" })).toBeVisible();
    await page.getByRole("main").getByLabel("Buscar").fill(tag);
    await page.getByRole("button", { name: "Filtrar" }).click();
    const rows = page.getByTestId("channel-listing");
    await expect(rows).toHaveCount(2);
    const blackRow = rows.filter({ hasText: "Cor: Preta" });
    await expect(blackRow).toContainText("Sem vínculo com o catálogo da Only Seller.");
    await expect(blackRow).toContainText("Estoque no Shopee: 2");
    await blackRow.getByLabel(/Procurar variação para/).fill("Bolsa canal " + tag);
    const option = blackRow.getByRole("button", { name: new RegExp(`Selecionar Bolsa canal ${tag} — Preta`) });
    await expect(option).toBeVisible();
    await option.click();
    await visual(page, info, "shopee-anuncio-vinculo");
    await blackRow.getByRole("button", { name: "Confirmar vínculo" }).click();
    await expect(rows.filter({ hasText: "Cor: Preta" })).toContainText(`Vinculado a Bolsa canal ${tag} — Preta`);
    expect(await stockOf(bag.black)).toBe(5);

    // 3. Venda paga depois da ativação: baixa direto, uma vez.
    const payTime = (
      await query("select (max(started_at) + interval '1 second') as t from public.sales_channel_stock_activations where connection_id=$1", [connectionId])
    ).rows[0].t.toISOString() as string;
    const orderSn = "26" + tag.replace(/[^0-9A-Za-z]/g, "").slice(-10).toUpperCase();
    const at = (s: number) => new Date(Date.parse(payTime) + s * 1000).toISOString();
    await query("select public.sales_channel_upsert_order($1,$2::jsonb)", [connectionId, JSON.stringify(shopeeOrder(orderSn, item, "READY_TO_SHIP", at(10), payTime, "LOGISTICS_READY"))]);
    expect(await stockOf(bag.black)).toBe(4);
    await query("select public.sales_channel_upsert_order($1,$2::jsonb)", [connectionId, JSON.stringify(shopeeOrder(orderSn, item, "PROCESSED", at(20), payTime, "LOGISTICS_REQUEST_CREATED"))]);
    expect(await stockOf(bag.black)).toBe(4);
    expect(await stockOf(bag.blue)).toBe(10);

    await page.goto("/painel/canais/pedidos?channel=shopee");
    const orderLink = page.getByRole("link", { name: orderSn }).first();
    await expect(orderLink).toBeVisible();
    await orderLink.click();
    await expect(page.getByRole("heading", { name: new RegExp(orderSn) })).toBeVisible();
    await expect(page.getByText("Processado").first()).toBeVisible();
    await expect(page.getByTestId("line-status")).toHaveText("Estoque baixado");
    await expect(page.getByTestId("movements")).toContainText("−1");

    // 4. Cancelado antes da coleta: devolve uma vez.
    await query("select public.sales_channel_upsert_order($1,$2::jsonb)", [connectionId, JSON.stringify(shopeeOrder(orderSn, item, "CANCELLED", at(30), payTime, "LOGISTICS_REQUEST_CANCELED"))]);
    await query("select public.sales_channel_upsert_order($1,$2::jsonb)", [connectionId, JSON.stringify(shopeeOrder(orderSn, item, "CANCELLED", at(40), payTime, "LOGISTICS_REQUEST_CANCELED"))]);
    expect(await stockOf(bag.black)).toBe(5);
    await page.reload();
    await expect(page.getByTestId("line-status")).toHaveText("Estornado");
    await expect(page.getByTestId("movements")).toContainText("+1");
    await expect(page.getByText("Envio programado e cancelado").first()).toBeVisible();
    await visual(page, info, "shopee-pedido-estornado");

    // 5. Pausa a atualização da Shopee para a próxima execução partir do mesmo estado.
    await page.goto("/painel/canais");
    await panel.getByRole("button", { name: "Pausar atualização de estoque" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Pausar", exact: true }).click();
    await expect(panel.getByTestId("stock-sync-state")).toHaveText("Pausada.");

    expect(errors).toEqual([]);
  });
});
