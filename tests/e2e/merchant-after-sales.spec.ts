import { expect, test } from "@playwright/test";

import { actionRequest, login, query, replayAction, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-188 no navegador (Supabase local descartável): no balcão, localiza a
 * venda, troca M por G com diferença paga em dinheiro, recebe a M, inspeciona
 * como apta para um depósito escolhido e confere o histórico. Reenviar a
 * inspeção não recompõe o estoque duas vezes.
 */
test.describe("Pós-venda no balcão", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("troca M por G com diferença, recebimento, inspeção e histórico", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const suffix = unique();
    const ownerId = (await query("select id from auth.users where email = $1", [process.env.E2E_OWNER_EMAIL])).rows[0].id as string;

    // Camiseta com M (R$ 100) e G (R$ 120), 5 de cada.
    const product = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,100,'active') returning id", [tid, "Camiseta troca " + suffix, "camiseta-troca-" + suffix])).rows[0].id as string;
    const option = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Tamanho',0) returning id", [tid, product])).rows[0].id as string;
    const values: string[] = [];
    for (const [i, v] of ["M", "G"].entries()) values.push((await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,$3,$4) returning id", [tid, option, v, i])).rows[0].id as string);
    const skuM = "TRM-" + suffix;
    const skuG = "TRG-" + suffix;
    const m = (await query("insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,100,array[$4]::uuid[],true) returning id", [tid, product, skuM, values[0]])).rows[0].id as string;
    const g = (await query("insert into public.product_variants(tenant_id,product_id,sku,price,option_value_ids,is_active) values($1,$2,$3,120,array[$4]::uuid[],true) returning id", [tid, product, skuG, values[1]])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,5),($1,$2,$4,5)", [tid, product, m, g]);
    const depot = "Vitrine " + suffix;
    const depotId = (await query("select public.inventory_save_location($1, null, $2, true) as id", [tid, depot], ownerId)).rows[0].id as string;
    const stock = async (variant: string) => (await query("select stock_quantity as q from public.product_inventory where variant_id = $1", [variant])).rows[0].q as number;

    // Venda de balcão: 1 M em dinheiro.
    let session = (await query("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [tid])).rows[0]?.id as string | undefined;
    session ??= (await query("select public.pos_open_cash_session($1, 100) as id", [tid], ownerId)).rows[0].id as string;
    const sale = (
      await query("select public.pos_finalize_sale($1, $2, gen_random_uuid(), $3::jsonb, 'cash', 100, 100) as r", [tid, session, JSON.stringify([{ product_id: product, variant_id: m, quantity: 1 }])], ownerId)
    ).rows[0].r as { saleNumber: string };
    expect(await stock(m)).toBe(4);
    const cash = async () => Number((await query("select (private.pos_session_totals($1)->>'expectedCash') as v", [session])).rows[0].v);
    const cashBefore = await cash();

    await login(page);
    await page.goto("/painel/pdv");
    await page.getByTestId("pdv-after-sales").click();
    await expect(page.getByRole("heading", { name: "Trocas e devoluções", exact: true })).toBeVisible();
    await page.getByTestId("after-sales-sale-search").fill(sale.saleNumber);
    await page.getByTestId("after-sales-sale-find").click();
    await expect(page.getByTestId("case-sale-number")).toContainText(sale.saleNumber);

    // Troca: volta a M, leva a G.
    await page.getByTestId(`case-return-${skuM}`).fill("1");
    await page.getByTestId("case-new-search").fill(skuG);
    await expect(page.getByTestId("case-new-results").locator("li")).toHaveCount(1);
    await page.getByTestId("case-new-add").click();
    await expect(page.getByTestId("case-difference-preview")).toHaveText(/Cliente paga R\$\s?20,00/);
    await page.getByTestId("case-reason").fill("Tamanho não serviu");
    await visual(page, info, "pos-venda-abertura");
    await page.getByTestId("case-open").click();
    await expect(page).toHaveURL(/\/painel\/pdv\/atendimento\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("case-protocol")).toContainText(/AT-\d{6} · Troca/);
    expect(await stock(g)).toBe(4); // o cliente leva a G na hora
    expect(await stock(m)).toBe(4); // a M ainda não voltou

    // 1. Financeiro: diferença em dinheiro.
    await page.getByTestId("settle-method").selectOption("cash");
    await page.getByTestId("settle-submit").click();
    await expect(page.getByTestId("case-settlement")).toContainText(/Recebido: R\$\s?20,00 em Dinheiro/);
    expect(await cash()).toBe(cashBefore + 20);

    // 2. Recebimento; 3. Inspeção apta para a vitrine.
    await page.getByTestId("receive-items-submit").click();
    await expect(page.getByTestId("case-item-progress")).toContainText("recebidas 1");
    await page.getByTestId("inspect-location").selectOption({ label: depot });
    const request = actionRequest(page);
    await page.getByTestId("inspect-submit").click();
    const sent = await request;
    await expect(page.getByTestId("case-status")).toContainText("Concluído");
    await expect(page.getByTestId("case-item-progress")).toContainText(`aptas 1 (voltaram para ${depot})`);
    expect(await stock(m)).toBe(5);
    const atDepot = async () =>
      (await query("select coalesce(sum(b.quantity),0)::int as q from public.stock_location_balances b join public.product_inventory i on i.id = b.inventory_id where i.variant_id = $1 and b.location_id = $2", [m, depotId])).rows[0].q as number;
    expect(await atDepot()).toBe(1);

    // Reenviar a inspeção não recompõe de novo.
    expect((await replayAction(page, sent)).status()).toBeLessThan(500);
    expect(await stock(m)).toBe(5);
    expect(await atDepot()).toBe(1);

    // Histórico no balcão: atendimento e venda.
    await page.reload();
    const kinds = await page.getByTestId("case-events").locator("li").evaluateAll((items) => items.map((i) => i.getAttribute("data-kind")));
    expect(kinds).toEqual(["opened", "settled", "received", "inspected"]);
    await visual(page, info, "pos-venda-concluido");
    await page.getByRole("link", { name: sale.saleNumber }).click();
    await expect(page.getByTestId("sale-after-sales")).toContainText(/AT-\d{6} · Troca/);
    expect(errors).toEqual([]);
  });
});
