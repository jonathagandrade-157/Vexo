import { createHash } from "node:crypto";

import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-193 no navegador (Supabase local descartável): regra do Mercado Livre
 * configurada na tela; venda de R$ 100 com R$ 45 de mercadoria, 14% de
 * comissão e R$ 6 de frete mostra R$ 35 de margem e repasse previsto de
 * R$ 80; o repasse de R$ 77 aparece com diferença de R$ 3; custo ausente de
 * uma venda do PDV é informado na tela e a margem se completa.
 */
test.describe("Margem e rentabilidade", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("regra por canal, margem do pedido, previsto x recebido e custo ausente", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const ownerId = (await query("select id from auth.users where email = $1", [process.env.E2E_OWNER_EMAIL])).rows[0].id as string;

    await login(page);
    await page.goto("/painel/financeiro");
    await page.getByTestId("finance-margin-link").click();
    await expect(page.getByRole("heading", { name: "Margem e rentabilidade", exact: true })).toBeVisible();

    // Regra do Mercado Livre: 14%, frete de R$ 6, descontados no repasse.
    const ml = page.getByTestId("fee-rule-mercadolivre");
    await ml.getByTestId("fee-commission-mercadolivre").fill("14");
    await ml.getByTestId("fee-shipping-mercadolivre").fill("6,00");
    await expect(ml.getByTestId("fee-withheld-mercadolivre")).toBeChecked();
    await ml.getByTestId("fee-save-mercadolivre").click();
    await expect(ml.getByTestId("fee-message-mercadolivre")).toContainText("Regra salva");
    await ml.getByTestId("fee-commission-mercadolivre").fill("abc");
    await ml.getByTestId("fee-save-mercadolivre").click();
    await expect(ml.getByTestId("fee-message-mercadolivre")).toContainText("percentual entre 0% e 100%");

    // Pedido do Mercado Livre: livro R$ 60 (custo 27) + garrafa 500 ml R$ 40 (custo 18).
    const book = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,60,'active') returning id", [tid, "Livro " + s, "livro-" + s])).rows[0].id as string;
    const bottle = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,40,'active') returning id", [tid, "Garrafa " + s, "garrafa-" + s])).rows[0].id as string;
    const option = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Capacidade',0) returning id", [tid, bottle])).rows[0].id as string;
    const ml500 = (await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,'500 ml',0) returning id", [tid, option])).rows[0].id as string;
    const v500 = (await query("insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,40,array[$4]::uuid[],true) returning id", [tid, bottle, "GAR-500-" + s, ml500])).rows[0].id as string;
    const dryer = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,150,'active') returning id", [tid, "Secador " + s, "secador-" + s])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity,average_cost_cents) values($1,$2,null,20,2700),($1,$3,$4,20,1800),($1,$5,null,20,null)", [tid, book, bottle, v500, dryer]);

    let conn = (await query("select id, external_account_id from public.sales_channel_connections where tenant_id = $1 and channel = 'mercadolivre'", [tid])).rows[0] as { id: string; external_account_id: string } | undefined;
    if (!conn) {
      const account = "E2E-ML-" + s;
      const id = (await query("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tid, account])).rows[0].id as string;
      conn = { id, external_account_id: account };
    }
    await query(
      "insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id) values ($1,'mercadolivre',$2,$3,'',$4,null), ($1,'mercadolivre',$2,$5,'V500',$6,$7)",
      [tid, conn.external_account_id, "MLB-L-" + s, book, "MLB-G-" + s, bottle, v500],
    );
    const external = "2" + s.replace(/\D/g, "").padEnd(12, "7").slice(0, 12);
    const orderId = (
      await query(
        `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
         values ($1, $2, 'mercadolivre', $3, $4, 'paid', 'PAID', 'BRL', 100, 100, now()) returning id`,
        [tid, conn.id, conn.external_account_id, external],
      )
    ).rows[0].id as string;
    await query(
      "insert into public.sales_channel_order_items (order_id, tenant_id, position, external_item_id, external_variation_id, title, quantity, unit_price, currency) values ($1,$2,1,$3,null,$4,1,60,'BRL'), ($1,$2,2,$5,'V500',$6,1,40,'BRL')",
      [orderId, tid, "MLB-L-" + s, "Livro " + s, "MLB-G-" + s, "Garrafa " + s],
    );

    await page.goto("/painel/financeiro/margem?visao=pedido");
    const row = page.getByTestId("margin-order-" + external);
    await expect(row.getByTestId("margin-order-contribution")).toHaveText("R$ 35,00");
    await expect(row.getByTestId("margin-order-breakdown")).toContainText("Receita R$ 100,00 − mercadoria R$ 45,00 − comissão R$ 14,00 − frete R$ 6,00");
    await expect(row.getByTestId("margin-order-payout")).toContainText("Previsto R$ 80,00");

    // Repasse de R$ 77 importado no financeiro: diferença de R$ 3 visível.
    const lines = [{ line_no: 1, date: "2026-12-20", reference: external, batch: "L-" + s, gross_cents: 10000, fee_cents: 2300, shipping_cents: 0, adjustment_cents: 0, net_cents: 7700 }];
    await query("select public.finance_import_statement($1, 'payout', $2, $3, $4::jsonb)", [tid, "repasse-" + s + ".csv", createHash("sha256").update(s).digest("hex"), JSON.stringify(lines)], ownerId);
    await page.reload();
    await expect(row.getByTestId("margin-order-payout")).toContainText("recebido R$ 77,00 · diferença -R$ 3,00");

    // Venda do PDV de produto sem custo: aparece como custo ausente; informar completa a margem.
    let session = (await query("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [tid])).rows[0]?.id as string | undefined;
    session ??= (await query("select public.pos_open_cash_session($1, 0) as id", [tid], ownerId)).rows[0].id as string;
    const saleNumber = (
      (await query("select public.pos_finalize_sale($1, $2, gen_random_uuid(), $3::jsonb, 'pix', null, 150) as r", [tid, session, JSON.stringify([{ product_id: dryer, quantity: 1 }])], ownerId)).rows[0].r as { saleNumber: string }
    ).saleNumber;
    await page.reload();
    await expect(page.getByTestId("margin-warnings")).toContainText("custo ausente");
    await expect(page.getByTestId("margin-order-" + saleNumber)).toContainText("custo ausente");
    await visual(page, info, "margem-por-pedido");
    await page.getByTestId(`margin-cost-${saleNumber}-input`).fill("90,00");
    await page.getByTestId(`margin-cost-${saleNumber}-save`).click();
    await expect(page.getByTestId("margin-order-" + saleNumber)).not.toContainText("custo ausente");
    await expect(page.getByTestId(`margin-cost-${saleNumber}-input`)).toHaveCount(0);

    // Comparação por canal.
    await page.getByTestId("margin-tab-canal").click();
    await expect(page.getByTestId("margin-channel-mercadolivre")).toBeVisible();
    await expect(page.getByTestId("margin-channel-pos")).toBeVisible();
    await page.getByTestId("margin-channel").selectOption("mercadolivre");
    await page.getByTestId("margin-filter").click();
    await expect(page.getByTestId("margin-channel-pos")).toHaveCount(0);
    await visual(page, info, "margem-por-canal");

    const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(width).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
});
