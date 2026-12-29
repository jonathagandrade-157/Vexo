import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-190 no navegador (Supabase local descartável), emissor SIMULADO:
 * rejeição por CPF inválido → correção → autorização com o mesmo número;
 * resposta perdida → reconsulta sem emissão duplicada; exportação por
 * competência; contador e isolamento entre lojas.
 */
test.describe("Fiscal (emissor simulado)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("rejeição e correção, resposta perdida e reconsulta, exportação", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const suffix = unique();
    const ownerId = (await query("select id from auth.users where email = $1", [process.env.E2E_OWNER_EMAIL])).rows[0].id as string;
    const product = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,40,'active') returning id", [tid, "Caneca " + suffix, "caneca-" + suffix])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,10)", [tid, product]);
    let session = (await query("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [tid])).rows[0]?.id as string | undefined;
    session ??= (await query("select public.pos_open_cash_session($1, 0) as id", [tid], ownerId)).rows[0].id as string;
    const sell = async () =>
      (
        (await query("select public.pos_finalize_sale($1, $2, gen_random_uuid(), $3::jsonb, 'pix', null, 40) as r", [tid, session, JSON.stringify([{ product_id: product, quantity: 1 }])], ownerId)).rows[0].r as {
          saleNumber: string;
        }
      ).saleNumber;
    const registry = async (key: string) => (await query("select received_count from public.fiscal_simulator_registry where access_key = $1", [key])).rows;
    const key = async () => (await page.getByTestId("fiscal-access-key").textContent())!.replace(/\D/g, "");

    await login(page);
    await page.goto("/painel/fiscal");
    await expect(page.getByRole("heading", { name: "Fiscal", exact: true })).toBeVisible();
    await expect(page.getByTestId("fiscal-environment")).toHaveText("Simulado — sem valor fiscal");
    await expect(page.getByTestId("level-simulated")).toContainText("Disponível");
    await expect(page.getByTestId("level-homologation")).toContainText("Bloqueada");
    await expect(page.getByTestId("level-decision")).toContainText(/Pendente|Confirmada/);

    // 1. Rejeição por CPF inválido e correção.
    const sale1 = await sell();
    await page.getByTestId("fiscal-reference").fill(sale1);
    await page.getByTestId("fiscal-recipient").fill("529.982.247-24");
    await expect(page.getByText("Dígitos verificadores não conferem — o emissor vai rejeitar.")).toBeVisible();
    await page.getByTestId("fiscal-reference").press("Enter"); // envia o formulário (no celular o cabeçalho fixo cobre o botão durante a rolagem automática)
    await expect(page).toHaveURL(/\/painel\/fiscal\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("fiscal-simulated-badge")).toBeVisible();
    const title = await page.getByTestId("fiscal-title").textContent();
    await page.getByTestId("fiscal-send").click();
    await expect(page.getByTestId("fiscal-status")).toHaveText("Rejeitado");
    await expect(page.getByTestId("fiscal-rejection")).toContainText("SIM-207");
    await page.getByTestId("fiscal-correct-document").fill("529.982.247-25");
    await page.getByTestId("fiscal-correct").click();
    await expect(page.getByTestId("fiscal-status")).toHaveText("Rascunho");
    await page.getByTestId("fiscal-send").click();
    await expect(page.getByTestId("fiscal-status")).toHaveText("Autorizado");
    await expect(page.getByTestId("fiscal-title")).toHaveText(title!); // mesmo número
    await expect(page.getByTestId("fiscal-attempts")).toHaveText("2");
    expect(await registry(await key())).toEqual([{ received_count: 1 }]);

    // 2. Resposta perdida: liga a simulação, envia, reconsulta.
    await page.goto("/painel/fiscal");
    await page.getByTestId("fiscal-simulate-lost").check();
    await page.getByTestId("fiscal-settings-save").click();
    await expect(page.getByTestId("fiscal-settings-message")).toHaveText("Configuração salva.");
    const sale2 = await sell();
    await page.getByTestId("fiscal-reference").fill(sale2);
    await page.getByTestId("fiscal-recipient").fill("");
    await page.getByTestId("fiscal-reference").press("Enter"); // envia o formulário (no celular o cabeçalho fixo cobre o botão durante a rolagem automática)
    await expect(page).toHaveURL(/\/painel\/fiscal\/[0-9a-f-]{36}$/);
    await page.getByTestId("fiscal-send").click();
    await expect(page.getByTestId("fiscal-message")).toHaveText("Enviado, mas o emissor não respondeu. Reconsulte antes de qualquer reenvio.");
    await expect(page.getByTestId("fiscal-status")).toHaveText("Enviado, sem resposta");
    await expect(page.getByTestId("fiscal-send")).toHaveCount(0); // sem reenvio direto
    const lostKey = await key();
    expect(await registry(lostKey)).toEqual([{ received_count: 1 }]); // o emissor recebeu
    await page.getByTestId("fiscal-query").click();
    await expect(page.getByTestId("fiscal-status")).toHaveText("Autorizado");
    await expect(page.getByTestId("fiscal-protocol")).toHaveText(/^SIM\d+$/);
    await expect(page.getByTestId("fiscal-events")).toContainText("Sem resposta");
    await expect(page.getByTestId("fiscal-events")).toContainText("Reconsultado");
    expect(await registry(lostKey)).toEqual([{ received_count: 1 }]);
    await visual(page, info, "fiscal-reconsulta");

    // 3. Exportação por competência.
    const month = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 7);
    const csv = await page.request.get(`/painel/fiscal/exportar?competencia=${month}`);
    expect(csv.status()).toBe(200);
    expect(csv.headers()["content-disposition"]).toContain(`fiscal-${month}.csv`);
    const body = await csv.text();
    expect(body).toContain(lostKey);
    expect(body).toContain("*******4725");
    expect(body).not.toContain("52998224725");
    expect((await page.request.get("/painel/fiscal/exportar?competencia=2026-99")).status()).toBe(400);

    // 4. Contador: e-mail sem conta é recusado; com conta, concedido e revogável.
    await page.goto("/painel/fiscal");
    await page.getByTestId("accountant-email").fill(`ninguem-${suffix}@example.test`);
    await page.getByTestId("accountant-grant").click();
    await expect(page.getByTestId("accountant-message")).toHaveText("Essa pessoa ainda não tem conta na Only Seller. Peça para criar a conta e tente de novo.");
    const accountantEmail = `contador-${suffix}@example.test`;
    await query("insert into auth.users (id, email, aud, role) values (gen_random_uuid(), $1, 'authenticated', 'authenticated')", [accountantEmail]);
    await page.getByTestId("accountant-email").fill(accountantEmail);
    await page.getByTestId("accountant-grant").click();
    await expect(page.getByTestId("accountant-message")).toHaveText("Acesso concedido. O contador exporta em /contador.");
    await expect(page.getByTestId("accountant-access")).toContainText(accountantEmail);

    // 5. Isolamento: a área do contador do dono não lista lojas; outra loja dá 403.
    await page.goto("/contador");
    await expect(page.getByTestId("accountant-empty")).toBeVisible();
    expect((await page.request.get(`/contador/exportar?loja=00000000-0000-4000-8000-000000000000&competencia=${month}`)).status()).toBe(403);

    expect(errors).toEqual([]);
  });
});
