import { createHmac } from "node:crypto";

import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-192 no navegador (Supabase local descartável), ERP SIMULADO:
 * conectar (segredo do callback exibido uma vez), importar catálogo com
 * produto já existente (vínculo, sem duplicar) e item desconhecido (revisão),
 * venda do PDV com o ERP indisponível (falha visível por registro) e
 * reprocessamento, callback assinado com repetição e assinatura errada.
 */
test.describe("Conector de ERP (simulado)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("conectar, importar, falhar, reprocessar e receber callback", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const ownerId = (await query("select id from auth.users where email = $1", [process.env.E2E_OWNER_EMAIL])).rows[0].id as string;
    // Cenário limpo: loja no modo VEXO principal, sem conexão anterior.
    await query("delete from public.erp_connections where tenant_id = $1", [tid]);
    const sku = "LIV-" + s;
    const product = (await query("insert into public.products(tenant_id,name,slug,price,status,sku) values($1,$2,$3,45,'active',$4) returning id", [tid, "Livro " + s, "livro-" + s, sku])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,5)", [tid, product]);
    const productsBefore = (await query("select count(*)::int as n from public.products where tenant_id = $1", [tid])).rows[0].n as number;

    await login(page);
    await page.goto("/painel/configuracoes/erp");
    await page.getByTestId("erp-connector-link").click();
    await expect(page.getByRole("heading", { name: "Conector de ERP", exact: true })).toBeVisible();
    await page.getByTestId("erp-candidate").fill("Omie");
    await page.getByTestId("erp-connect").click();
    await expect(page.getByTestId("erp-secret-box")).toBeVisible();
    const secret = (await page.getByTestId("erp-secret").textContent())!.trim();
    const callbackUrl = (await page.getByTestId("erp-callback-url").textContent())!.trim();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const conn = (await query("select id from public.erp_connections where tenant_id = $1", [tid])).rows[0].id as string;
    expect(callbackUrl.endsWith(`/api/webhooks/erp/${conn}`)).toBe(true);
    await page.getByTestId("erp-secret-done").click();
    await expect(page.getByTestId("erp-import")).toBeVisible();
    await expect(page.getByTestId("erp-secret")).toHaveCount(0); // não aparece de novo

    // No ERP simulado: o livro (mesmo SKU) e um item que a loja não tem.
    const seed = (p: object) => query("select public.erp_simulator($1, 'seed_product', $2::jsonb)", [conn, JSON.stringify(p)]);
    await seed({ external_id: "ERP-LIV-" + s, name: "Livro " + s, sku, price: "45.00" });
    await seed({ external_id: "ERP-CAF-" + s, name: "Café " + s, sku: "CAF-" + s, price: "38.00" });

    await page.getByTestId("erp-import").click();
    await expect(page.getByTestId("erp-sync-message")).toContainText("2 item(ns) novo(s) ou alterado(s)");
    const cafe = page.getByTestId("erp-record-Café " + s);
    await expect(cafe.getByTestId("erp-record-status")).toHaveText("Precisa de revisão");
    await expect(cafe.getByTestId("erp-record-error")).toContainText("Produto não existe na Only Seller");
    expect((await query("select local_id from public.erp_external_ids where connection_id = $1 and entity = 'product'", [conn])).rows).toEqual([{ local_id: product }]);
    expect((await query("select count(*)::int as n from public.products where tenant_id = $1", [tid])).rows[0].n).toBe(productsBefore);

    // ERP indisponível: a venda do PDV falha com motivo visível; depois reprocessa.
    const openSettings = async () => {
      if (!(await page.getByTestId("erp-simulate-unavailable").isVisible())) await page.getByText("Configuração da conexão").click();
    };
    await openSettings();
    await page.getByTestId("erp-simulate-unavailable").check();
    await page.getByTestId("erp-connection-save").click();
    await expect(page.getByTestId("erp-connection-message")).toHaveText("Conexão atualizada.");
    await expect(page.getByTestId("erp-connection-status")).toContainText("simulando indisponibilidade");
    let session = (await query("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [tid])).rows[0]?.id as string | undefined;
    session ??= (await query("select public.pos_open_cash_session($1, 0) as id", [tid], ownerId)).rows[0].id as string;
    const saleNumber = (
      (await query("select public.pos_finalize_sale($1, $2, gen_random_uuid(), $3::jsonb, 'pix', null, 45) as r", [tid, session, JSON.stringify([{ product_id: product, quantity: 1 }])], ownerId)).rows[0].r as { saleNumber: string }
    ).saleNumber;
    await page.getByTestId("erp-sync").click();
    await expect(page.getByTestId("erp-sync-message")).toContainText("nova tentativa agendada");
    const saleRow = page.getByTestId("erp-record-" + saleNumber);
    await expect(saleRow.getByTestId("erp-record-status")).toHaveText("Falhou — nova tentativa agendada");
    await expect(saleRow.getByTestId("erp-record-error")).toContainText("ERP indisponível");
    await visual(page, info, "erp-falha-por-registro");

    await openSettings();
    await page.getByTestId("erp-simulate-unavailable").uncheck();
    await page.getByTestId("erp-connection-save").click();
    await expect(page.getByTestId("erp-connection-message")).toHaveText("Conexão atualizada.");
    await page.getByTestId("erp-reprocess-" + saleNumber).click();
    await expect(saleRow).toHaveCount(0); // saiu da lista "precisam de atenção"
    await page.getByTestId("erp-filter-all").click();
    await expect(page.getByTestId("erp-record-" + saleNumber).getByTestId("erp-record-status")).toHaveText("Concluído");
    const docs = await query("select received_count from public.erp_simulator_documents where connection_id = $1", [conn]);
    expect(docs.rows).toEqual([{ received_count: 1 }]);

    // Callback assinado: uma vez aplica, repetido não, assinatura errada 401.
    const now = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({ type: "catalog.changed", item: { external_id: "ERP-LIV-" + s, name: "Livro " + s, sku, price: "45.00", version: "99" } });
    const sign = (k: string) => createHmac("sha256", k).update(`${now}.${body}`).digest("hex");
    const post = (signature: string, eventId = "evt-" + s) =>
      page.request.post(callbackUrl, { data: body, headers: { "content-type": "application/json", "x-vexo-erp-timestamp": now, "x-vexo-erp-signature": signature, "x-vexo-erp-event-id": eventId } });
    expect((await post(sign("errado-".padEnd(43, "x")))).status()).toBe(401);
    const first = await post(sign(secret));
    expect([first.status(), await first.json()]).toEqual([200, { status: "queued" }]);
    const again = await post(sign(secret));
    expect([again.status(), await again.json()]).toEqual([200, { status: "duplicate" }]);
    expect((await query("select count(*)::int as n from public.erp_callback_events where connection_id = $1", [conn])).rows[0].n).toBe(1);

    const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(width).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
});
