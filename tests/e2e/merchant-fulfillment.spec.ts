import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-191 no navegador (Supabase local descartável): pedido dividido em dois
 * volumes, um despachado e outro retirado na loja; SKU errado sinaliza erro;
 * clique duplo no despacho não expede nem baixa duas vezes.
 */
test.describe("Expedição", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("dois volumes: envio e retirada, leitura errada, despacho idempotente", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const product = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,60,'active') returning id", [tid, "Camiseta " + s, "camiseta-" + s])).rows[0].id as string;
    const mug = (await query("insert into public.products(tenant_id,name,slug,price,status,sku) values($1,$2,$3,30,'active',$4) returning id", [tid, "Caneca " + s, "caneca-" + s, "CAN-" + s])).rows[0].id as string;
    const option = (await query("insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,'Tamanho',0) returning id", [tid, product])).rows[0].id as string;
    const value = async (v: string, i: number) => (await query("insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,$3,$4) returning id", [tid, option, v, i])).rows[0].id as string;
    const variant = async (sku: string, barcode: string | null, v: string) =>
      (await query("insert into public.product_variants(tenant_id,product_id,sku,barcode,price,option_value_ids,is_active) values($1,$2,$3,$4,60,array[$5]::uuid[],true) returning id", [tid, product, sku, barcode, v])).rows[0].id as string;
    const eanM = "789" + s.replace(/\D/g, "").padEnd(10, "1").slice(0, 10);
    const m = await variant("CAM-M-" + s, eanM, await value("M", 0));
    const g = await variant("CAM-G-" + s, null, await value("G", 1));
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,$3,8),($1,$2,$4,4),($1,$5,null,6)", [tid, product, m, g, mug]);
    const number = "EXP-" + s;
    const order = (
      await query(
        `insert into public.orders (tenant_id, order_number, status, payment_status, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'PAID', 'APPROVED', 'Cliente Sintético', 'cliente@example.test', '11999999999', '{"zip":"01310100","street":"Rua Sintética","number":"1","neighborhood":"Centro","city":"São Paulo","state":"SP"}', 210, 210) returning id`,
        [tid, number],
      )
    ).rows[0].id as string;
    await query(
      `insert into public.order_items (tenant_id, order_id, product_id, product_name, product_slug, quantity, unit_price, subtotal, variant_id, variant_sku, variant_label, stock_reserved) values
        ($1, $2, $3, $4, $5, 2, 60, 120, $6, $7, 'Tamanho: M', true), ($1, $2, $3, $4, $5, 1, 60, 60, $8, $9, 'Tamanho: G', true), ($1, $2, $10, $11, $12, 1, 30, 30, null, null, null, true)`,
      [tid, order, product, "Camiseta " + s, "camiseta-" + s, m, "CAM-M-" + s, g, "CAM-G-" + s, mug, "Caneca " + s, "caneca-" + s],
    );
    const stock = async () => (await query("select string_agg(stock_quantity::text, ',' order by variant_id nulls last) as s from public.product_inventory where product_id = any($1)", [[product, mug]])).rows[0].s as string;
    const stockBefore = await stock();
    const scan = async (pkg: number, code: string) => {
      await page.getByTestId(`package-${pkg}-scan`).fill(code);
      await page.getByTestId(`package-${pkg}-scan`).press("Enter");
    };

    await login(page);
    await page.goto("/painel");
    // Menu lateral (computador): Expedição fica no grupo Operação. No celular a barra de baixo não a traz.
    const side = page.getByRole("navigation", { name: "Menu do painel" });
    if (await side.isVisible()) {
      const group = side.getByRole("button", { name: /Operação/ });
      if ((await group.getAttribute("aria-expanded")) !== "true") await group.click();
      await side.getByRole("link", { name: "Expedição", exact: true }).click();
    } else await page.goto("/painel/expedicao");
    await expect(page.getByRole("heading", { name: "Expedição", exact: true })).toBeVisible();
    await page.getByTestId(`queue-${number}`).getByTestId("fulfillment-open").click();
    await expect(page).toHaveURL(/\/painel\/expedicao\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("fulfillment-lines")).toContainText("Tamanho: M");

    // Volume 1 (envio): duas camisetas M — uma pelo código de barras, outra pelo SKU.
    await page.getByTestId("package-new-shipping").click();
    await expect(page.getByTestId("package-1-status")).toHaveText("Em separação");
    await scan(1, eanM);
    await expect(page.getByTestId("package-1-message")).toContainText("1 de 2");
    await scan(1, "cam-m-" + s);
    await expect(page.getByTestId("package-1-message")).toContainText("2 de 2");
    await scan(1, "CAM-XG-" + s);
    await expect(page.getByTestId("package-1-message")).toHaveText(`Código CAM-XG-${s} não pertence a este pedido. Confira o produto.`);
    await scan(1, eanM);
    await expect(page.getByTestId("package-1-message")).toContainText("já foram separadas");
    await expect(page.getByTestId("fulfillment-events")).toContainText("Leitura recusada");
    await page.getByTestId("package-1-pack").click();
    await expect(page.getByTestId("package-1-status")).toHaveText("Conferido, aguardando despacho");
    await page.getByTestId("package-1-carrier").fill("Correios");
    await page.getByTestId("package-1-tracking").fill("BR" + s.toUpperCase().replace(/[^A-Z0-9]/g, "") + "BR");
    await page.getByTestId("package-1-label").click();
    await expect(page.getByTestId("package-1-message")).toHaveText("Etiqueta registrada.");
    await expect(page.getByTestId("package-1-print")).toBeVisible();
    await page.getByTestId("package-1-ship").dblclick();
    await expect(page.getByTestId("package-1-status")).toHaveText("Despachado");
    await visual(page, info, "expedicao-despachado");

    // Volume 2 (retirada): camiseta G e caneca.
    await page.getByTestId("package-new-pickup").click();
    await expect(page.getByTestId("package-2-status")).toHaveText("Em separação");
    await scan(2, "CAM-G-" + s);
    await expect(page.getByTestId("package-2-message")).toContainText("1 de 1");
    await scan(2, "CAN-" + s);
    await expect(page.getByTestId("package-2-message")).toContainText("1 de 1");
    await page.getByTestId("package-2-pack").click();
    await expect(page.getByTestId("package-2-status")).toHaveText("Pronto para retirada");
    const pickupCode = ((await page.getByTestId("package-2-pickup-code").textContent()) ?? "").replace(/\D/g, "");
    await page.getByTestId("package-2-pickup-input").fill(pickupCode === "000000" ? "111111" : "000000");
    await page.getByTestId("package-2-pickup-person").fill("Cliente Sintético");
    await page.getByTestId("package-2-pickup").click();
    await expect(page.getByTestId("package-2-message")).toHaveText("Código de retirada não confere.");
    await page.getByTestId("package-2-pickup-input").fill(pickupCode);
    await page.getByTestId("package-2-pickup").click();
    await expect(page.getByTestId("package-2-status")).toHaveText("Entregue");
    await expect(page.getByTestId("package-1-status")).toHaveText("Despachado");

    // Entrega do volume 1 e o pedido fecha.
    await page.getByTestId("package-1-delivered").click();
    await expect(page.getByTestId("package-1-status")).toHaveText("Entregue");
    await expect(page.getByTestId("fulfillment-status")).toHaveText("Concluída");
    const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(width).toBeLessThanOrEqual(0);

    const db = await query(
      "select (select status from public.orders where id = $1) as status, (select count(*)::int from public.fulfillment_events e join public.fulfillments f on f.id = e.fulfillment_id where f.source_id = $1 and e.kind = 'shipped') as shipped",
      [order],
    );
    expect(db.rows[0]).toEqual({ status: "DELIVERED", shipped: 1 });
    expect(await stock()).toBe(stockBefore);

    await page.goto(`/painel/pedidos/${order}`);
    const main = page.getByRole("main");
    await expect(main.getByTestId("order-fulfillment")).toContainText("Volume 1 · Envio · Entregue");
    await expect(main.getByTestId("order-fulfillment")).toContainText("Volume 2 · Retirada na loja · Entregue");
    await expect(main.getByText("Volume despachado")).toBeVisible();
    await expect(main.getByText("Volume retirado na loja")).toBeVisible();
    await visual(page, info, "pedido-historico-expedicao");
    expect(errors).toEqual([]);
  });
});
