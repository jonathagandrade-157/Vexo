import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-189 no navegador (Supabase local descartável): conta parcelada
 * recebida em duas datas, estorno, repasse de marketplace esperado em R$ 80
 * que chega como R$ 77 (diferença de R$ 3 revisada como taxa) e o mesmo
 * arquivo importado duas vezes sem duplicar.
 */
test.describe("Financeiro do lojista", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("recebimento parcial, estorno, repasse com diferença e arquivo repetido", async ({ page }, info) => {
    test.setTimeout(150000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const suffix = unique();

    // Pedido de marketplace pago (R$ 80): nasce um repasse a receber.
    const external = `9${String(Date.now()).slice(-9)}`;
    const account = `E2E-FIN-${suffix}`;
    const connection = (
      await query("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tid, account])
    ).rows[0].id as string;
    await query(
      `insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, vexo_status, currency, total_amount, paid_amount, ordered_at)
       values ($1, $2, 'mercadolivre', $3, $4, 'paid', 'PAID', 'BRL', 80, 80, now())`,
      [tid, connection, account, external],
    );

    await login(page);
    await page.goto("/painel/financeiro");
    await expect(page.getByRole("heading", { name: "Financeiro", exact: true })).toBeVisible();

    // 1. Conta a receber de R$ 100 em 2 parcelas.
    const description = `Venda a prazo ${suffix}`;
    await page.getByTestId("title-direction").selectOption("receivable");
    await page.getByTestId("title-description").fill(description);
    await page.getByTestId("title-amount").fill("100,00");
    await page.getByTestId("title-installments").fill("2");
    await page.getByTestId("title-save").click();
    await expect(page.getByTestId("finance-message")).toHaveText("Lançamento criado.");
    await page.getByTestId("finance-search").fill(description);
    await page.getByRole("button", { name: "Buscar", exact: true }).click();
    await expect(page.getByTestId("finance-titles").locator("tbody tr")).toHaveCount(2);
    await page.getByTestId("finance-titles").locator("tbody tr").first().getByRole("link").click();
    await expect(page.getByTestId("title-open")).toHaveText(/R\$\s?50,00/);

    // 2. Recebe em duas datas: R$ 20 ontem, R$ 30 hoje.
    const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
    await page.getByTestId("settle-amount").fill("20,00");
    await page.getByTestId("settle-date").fill(yesterday);
    await page.getByTestId("settle-save").click();
    await expect(page.getByTestId("title-open")).toHaveText(/R\$\s?30,00/);
    await expect(page.getByTestId("title-status")).toContainText("Parcial");
    await page.getByTestId("settle-save").click();
    await expect(page.getByTestId("title-status")).toContainText("Quitado");

    // 3. Estorno do segundo recebimento.
    await page.getByTestId("title-settlements").locator("li").nth(1).getByTestId("reverse-open").click();
    await page.getByTestId("reverse-reason").fill("Pix devolvido");
    await page.getByTestId("reverse-confirm").click();
    await expect(page.getByTestId("title-open")).toHaveText(/R\$\s?30,00/);
    await expect(page.getByTestId("title-settlements")).toContainText("Estorno");
    await visual(page, info, "financeiro-titulo");

    // 4. Repasse: esperado R$ 80, chegou R$ 77.
    await page.goto("/painel/financeiro/conciliacao");
    const csv = `data;pedido;lote;bruto;taxa;frete;ajuste;liquido\n${yesterday};${external};L-${suffix};80,00;3,00;0,00;0,00;77,00\n`;
    const upload = async (name: string) => {
      await page.getByTestId("import-kind").selectOption("payout");
      await page.getByTestId("import-file").setInputFiles({ name, mimeType: "text/csv", buffer: Buffer.from(csv) });
      await page.getByTestId("import-submit").click();
    };
    await upload(`repasse-${suffix}.csv`);
    await expect(page.getByTestId("finance-message")).toHaveText("Importado: 1 com diferença.");
    const article = page.locator(`article[data-file="repasse-${suffix}.csv"]`);
    await expect(article.getByTestId("line-difference")).toHaveText(/R\$\s?3,00/);
    await expect(article.locator("tr[data-line='1']")).toHaveAttribute("data-status", "difference");

    // 5. O mesmo arquivo de novo (outro nome): nada duplica.
    await upload(`repasse-${suffix}-copia.csv`);
    await expect(page.getByTestId("finance-message")).toHaveText("Este arquivo já tinha sido importado. Nada foi duplicado.");
    await expect(page.locator(`article[data-file="repasse-${suffix}-copia.csv"]`)).toHaveCount(0);

    // 6. Revisão: a diferença era taxa → repasse quitado com ajuste rastreado.
    await expect(article.getByTestId("resolve-kind")).toHaveValue("fee");
    await article.getByTestId("resolve-save").click();
    await expect(article.locator("tr[data-line='1']")).toHaveAttribute("data-status", "resolved");
    await expect(article.locator("tr[data-line='1']")).toContainText("Revisada · Taxa");
    await visual(page, info, "financeiro-conciliacao");
    const title = (await query("select status, paid_cents, adjusted_cents from public.finance_titles where tenant_id = $1 and source_ref = $2", [tid, external])).rows[0];
    expect([title.status, Number(title.paid_cents), Number(title.adjusted_cents)]).toEqual(["paid", 7700, 300]);
    expect(Number((await query("select count(*) as n from public.finance_statement_imports where tenant_id = $1 and file_name like $2", [tid, `repasse-${suffix}%`])).rows[0].n)).toBe(1);

    expect(errors).toEqual([]);
  });

  test("o menu do painel leva ao financeiro", async ({ page }) => {
    await login(page);
    await page.goto("/painel");
    // Computador: grupo Financeiro do menu lateral. Celular: "Mais" na barra de baixo.
    const side = page.getByRole("navigation", { name: "Menu do painel" });
    if (await side.isVisible()) {
      await side.getByRole("button", { name: /Financeiro/ }).click();
      await side.getByRole("link", { name: "Visão geral", exact: true }).click();
    } else {
      await page.getByRole("navigation", { name: "Menu do celular" }).getByRole("button", { name: "Mais" }).click();
      await page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Visão geral", exact: true }).click();
    }
    await expect(page).toHaveURL(/\/painel\/financeiro$/);
    await expect(page.getByTestId("finance-summary")).toBeVisible();
  });
});
