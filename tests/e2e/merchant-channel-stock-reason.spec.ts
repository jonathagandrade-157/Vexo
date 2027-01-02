import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-222 etapa 5 no navegador: a conferência de saldo do canal mostra ao
 * lojista o motivo de cada envio de estoque que falhou ou foi recusado, em
 * texto, nunca o código interno. Dados sintéticos, Supabase local.
 */
test.describe("Motivo do envio de estoque na conferência do canal", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("envio sem resposta e envio recusado aparecem com o motivo", async ({ page }, info) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const tag = unique();
    const owner = (await query("select id from auth.users where email=$1", [process.env.E2E_OWNER_EMAIL!])).rows[0].id as string;
    const account = "E2E-MOTIVO-" + tag;
    const connectionId = (
      await query(
        "select public.sales_channel_connect($1,'shopee',$2,'Loja Shopee E2E','BR','access-local','refresh-local',now()+interval '4 hours',now()+interval '30 days') as id",
        [tid, account],
      )
    ).rows[0].id as string;

    const seeds = [
      { name: "Caneca motivo " + tag, item: "cnc-" + tag, status: "failed", code: "timeout" },
      { name: "Garrafa motivo " + tag, item: "grf-" + tag, status: "blocked", code: "sku_required" },
    ];
    for (const s of seeds) {
      const product = (
        await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,40,'active') returning id", [tid, s.name, "motivo-" + unique()])
      ).rows[0].id as string;
      await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,5)", [tid, product]);
      await query(
        "insert into public.sales_channel_listings(tenant_id,connection_id,channel,external_account_id,external_item_id,title,channel_stock) values($1,$2,'shopee',$3,$4,$5,5)",
        [tid, connectionId, account, s.item, s.name],
      );
      await query(
        "insert into public.sales_channel_listing_links(tenant_id,channel,external_account_id,external_item_id,external_variation_id,product_id,variant_id,confirmed_by) values($1,'shopee',$2,$3,'',$4,null,$5)",
        [tid, account, s.item, product, owner],
      );
      await query(
        "insert into public.sales_channel_stock_publications(tenant_id,connection_id,channel,external_item_id,external_variation_id,product_id,desired_quantity,status,attempts,last_error_code) values($1,$2,'shopee',$3,'',$4,5,$5,1,$6)",
        [tid, connectionId, s.item, product, s.status, s.code],
      );
    }

    await login(page);
    await page.goto("/painel/canais");
    const section = page.locator("#estoque-shopee, section").filter({ has: page.getByTestId("stock-divergences") }).first();
    const row = (name: string) => section.getByTestId("stock-divergence").filter({ hasText: name });
    await expect(row(seeds[0]!.name).getByTestId("stock-divergence-reason")).toHaveText(
      "O canal não respondeu a tempo. Vamos reenviar o mesmo saldo; nada é somado em dobro.",
    );
    await expect(row(seeds[1]!.name).getByTestId("stock-divergence-reason")).toHaveText("O anúncio precisa de SKU vinculado para receber o estoque.");
    await expect(section.getByText("timeout", { exact: true })).toHaveCount(0);
    await row(seeds[0]!.name).scrollIntoViewIfNeeded();
    await visual(page, info, "canal-motivo-envio-estoque");

    await query("update public.sales_channel_connections set status='disconnected' where id=$1", [connectionId]);
    expect(errors).toEqual([]);
  });
});
