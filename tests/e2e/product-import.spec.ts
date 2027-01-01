import { readFileSync } from "node:fs";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

import { hydrated, login, query, tenantId, unique } from "./local-commerce";
import { buildXlsx } from "./xlsx-fixture";

/**
 * K1 — importação de produtos e estoque por planilha. Supabase local descartável, dados sintéticos. As tabelas do
 * histórico e a chave `bulk_import` são um rascunho da janela (docs/drafts/bulk-import.sql) que só o supabase-http
 * aplica (E2E_APPLY_SQL_DRAFTS=1); sem elas a tela diz "disponível depois da janela".
 */
test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

const roleEmail = (role: string) => (JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>)[role]!;
const main = (page: Page) => page.getByRole("main");
const byId = (page: Page, id: string) => main(page).locator(`[data-testid="${id}"]`);
const cell = (value: string) => (/[";\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map(cell).join(";")).join("\r\n"), "utf8");

const draftApplied = async () => Boolean((await query("select to_regclass('public.product_import_batches') is not null and exists (select 1 from public.features where key = 'bulk_import') as ok")).rows[0].ok);
const NEEDS_DRAFT = "Rascunho docs/drafts/bulk-import.sql não aplicado (E2E_APPLY_SQL_DRAFTS=1 só nas partes do supabase-http).";

async function openImport(page: Page) {
  await login(page);
  await page.goto("/painel/produtos");
  await byId(page, "products-import-link").click();
  await expect(page).toHaveURL(/\/painel\/produtos\/importar$/);
  await hydrated(byId(page, "import-preview"));
}

async function choose(page: Page, mode: "products" | "stock", file: { name: string; mimeType: string; buffer: Buffer }) {
  await byId(page, `import-mode-${mode}`).check();
  await byId(page, "import-file").setInputFiles(file);
}
const preview = async (page: Page) => {
  await byId(page, "import-preview").click();
  await expect(byId(page, "import-preview-result")).toBeVisible({ timeout: 20_000 });
};
const productsBySku = (tag: string) => query("select name, status, sku from public.products where sku like $1 order by sku", [`IMP-${tag}-%`]);

test.describe("importação por planilha (K1)", () => {
  test.beforeEach(async () => { test.skip(!(await draftApplied()), NEEDS_DRAFT); });

  test("prévia não grava; erro na própria linha; grava inativos; de novo não duplica; relatório sem fórmula; desfaz", async ({ page }) => {
    test.setTimeout(240_000);
    const tag = unique();
    const tid = await tenantId();
    const file = {
      name: `produtos-${tag}.csv`,
      mimeType: "text/csv",
      buffer: csv([
        ["Nome", "Preço", "SKU", "Estoque", "Categoria"],
        [`Bolsa ${tag}`, "129,90", `IMP-${tag}-A`, "7", ""],
        [`Cinto ${tag}`, "59", `IMP-${tag}-B`, "3", ""],
        [`Sem preço ${tag}`, "", `IMP-${tag}-C`, "1", ""],
        ["=HYPERLINK(\"http://exemplo.test\";\"clique\")", "10", `IMP-${tag}-D`, "1", ""],
        [`Repetida ${tag}`, "5", `IMP-${tag}-A`, "1", ""],
      ]),
    };
    await openImport(page);
    await choose(page, "products", file);
    await preview(page);

    await expect(byId(page, "import-count-ok")).toHaveText("2");
    await expect(byId(page, "import-count-error")).toHaveText("3");
    await expect(byId(page, "import-count-skip")).toHaveText("0");
    const rows = byId(page, "import-rows");
    await expect(rows.locator('li[data-line="4"]')).toHaveAttribute("data-status", "error");
    await expect(rows.locator('li[data-line="4"]')).toContainText(/preço/i);
    await expect(rows.locator('li[data-line="5"]')).toHaveAttribute("data-status", "error");
    await expect(rows.locator('li[data-line="5"]')).toContainText(/fórmula/i);
    await expect(rows.locator('li[data-line="6"]')).toHaveAttribute("data-status", "error");
    await expect(rows.locator('li[data-line="6"]')).toContainText("Repete o SKU");
    expect((await productsBySku(tag)).rows).toEqual([]);

    // Relatório: baixa, com BOM, e nenhuma célula do texto vindo da planilha abre fórmula.
    const download = page.waitForEvent("download");
    await byId(page, "import-error-report").click();
    const report = readFileSync((await (await download).path())!, "utf8");
    expect(report.startsWith("\uFEFFLinha;Produto;Situação")).toBe(true);
    expect(report).toContain("'=HYPERLINK");
    for (const value of report.split(/\r?\n/).flatMap((line) => line.split(";"))) expect(value).not.toMatch(/^[=+\-@]/);

    await byId(page, "import-apply").click();
    await expect(byId(page, "import-result")).toBeVisible({ timeout: 30_000 });
    await expect(byId(page, "import-result")).toContainText("2 produtos criados, todos inativos");
    const created = (await productsBySku(tag)).rows;
    expect(created.map((r) => [r.sku, r.status])).toEqual([[`IMP-${tag}-A`, "inactive"], [`IMP-${tag}-B`, "inactive"]]);
    expect((await query("select i.stock_quantity from public.product_inventory i join public.products p on p.id = i.product_id where p.sku like $1 order by p.sku", [`IMP-${tag}-%`])).rows.map((r) => r.stock_quantity)).toEqual([7, 3]);
    const batch = (await query("select id, status, created_count, failed_count, file_name from public.product_import_batches where tenant_id = $1 order by created_at desc limit 1", [tid])).rows[0];
    expect(batch).toMatchObject({ status: "applied", created_count: 2, file_name: file.name });
    expect((await query("select count(*)::int as n from public.audit_logs where tenant_id = $1 and resource_type = 'product_import' and resource_id = $2 and action = 'PRODUCT_IMPORT_APPLIED'", [tid, batch.id])).rows[0].n).toBe(1);

    // Outra loja não enxerga o histórico (RLS).
    const otherOwner = (await query("select id from auth.users where email = $1", [roleEmail("OTHER_OWNER")])).rows[0].id as string;
    expect((await query("select count(*)::int as n from public.product_import_batches", [], otherOwner)).rows[0].n).toBe(0);

    // O mesmo arquivo de novo: nada novo entra (idempotente por SKU) e não há botão de gravar.
    await page.reload();
    await hydrated(byId(page, "import-preview"));
    await choose(page, "products", file);
    await preview(page);
    await expect(byId(page, "import-count-ok")).toHaveText("0");
    await expect(byId(page, "import-rows").locator('li[data-line="2"]')).toHaveAttribute("data-status", "skip");
    await expect(byId(page, "import-apply")).toHaveCount(0);

    // Desfaz a última importação pelo histórico.
    await page.reload();
    await hydrated(byId(page, "import-preview"));
    await byId(page, "history-undo").click();
    await byId(page, "history-undo-confirm").click();
    await expect(byId(page, "history-undo-message")).toContainText("Desfeita: 2 removidos");
    expect((await productsBySku(tag)).rows).toEqual([]);
    expect((await query("select status from public.product_import_batches where id = $1", [batch.id])).rows[0].status).toBe("undone");
  });

  test("estoque por SKU em XLSX: só valores, mínimo preservado, desfaz e restaura", async ({ page }) => {
    test.setTimeout(180_000);
    const tag = unique();
    const tid = await tenantId();
    const product = (await query("insert into public.products (tenant_id, name, slug, price, sku, status) values ($1, $2, $3, 10, $4, 'active') returning id", [tid, `Estoque ${tag}`, `estoque-${tag}`, `IMP-${tag}-S`])).rows[0].id as string;
    await query("insert into public.product_inventory (tenant_id, product_id, stock_quantity, low_stock_threshold) values ($1, $2, 5, 2)", [tid, product]);
    try {
      await openImport(page);
      await choose(page, "stock", {
        name: `estoque-${tag}.xlsx`,
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: buildXlsx([["SKU", "Estoque"], [`IMP-${tag}-S`, "12"], [`NAO-EXISTE-${tag}`, "3"], [`=2+2`, "1"]]),
      });
      await preview(page);
      await expect(byId(page, "import-count-ok")).toHaveText("1");
      await expect(byId(page, "import-count-error")).toHaveText("2");
      await expect(byId(page, "import-rows").locator('li[data-line="3"]')).toContainText("Não achamos produto");
      await byId(page, "import-apply").click();
      await expect(byId(page, "import-result")).toContainText("Estoque atualizado em 1 produto", { timeout: 30_000 });
      const after = (await query("select stock_quantity, low_stock_threshold from public.product_inventory where product_id = $1 and variant_id is null", [product])).rows[0];
      expect(after).toMatchObject({ stock_quantity: 12, low_stock_threshold: 2 });

      await byId(page, "import-undo").click();
      await expect(byId(page, "import-undone")).toContainText("1 estoques restaurados");
      const back = (await query("select stock_quantity, low_stock_threshold from public.product_inventory where product_id = $1 and variant_id is null", [product])).rows[0];
      expect(back).toMatchObject({ stock_quantity: 5, low_stock_threshold: 2 });
    } finally {
      await query("delete from public.products where id = $1", [product]);
    }
  });

  test("limites e bordas: linhas do plano, arquivo grande, formato antigo, sem permissão", async ({ page, browser }) => {
    test.setTimeout(180_000);
    const planId = (await query("select s.plan_id from public.subscriptions s where s.tenant_id = $1", [await tenantId()])).rows[0].plan_id as string;
    const original = (await query("select limit_value from public.plan_limits where plan_id = $1 and limit_key = 'import_rows_limit'", [planId])).rows[0].limit_value as number;
    await query("update public.plan_limits set limit_value = 2 where plan_id = $1 and limit_key = 'import_rows_limit'", [planId]);
    try {
      await openImport(page);
      await choose(page, "products", { name: "tres.csv", mimeType: "text/csv", buffer: csv([["Nome", "Preço"], ["A", "1"], ["B", "1"], ["C", "1"]]) });
      await preview(page);
      await expect(byId(page, "import-fatal")).toContainText("aceita até 2 por importação");
      await expect(byId(page, "import-apply")).toHaveCount(0);
    } finally {
      await query("update public.plan_limits set limit_value = $2 where plan_id = $1 and limit_key = 'import_rows_limit'", [planId, original]);
    }

    await choose(page, "products", { name: "grande.csv", mimeType: "text/csv", buffer: Buffer.alloc(5 * 1024 * 1024 + 200_000, "a") });
    await byId(page, "import-preview").click();
    await expect(byId(page, "import-error")).toContainText("passa de 5 MB");

    await choose(page, "products", { name: "velha.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("conteúdo qualquer") });
    await byId(page, "import-preview").click();
    await expect(byId(page, "import-error")).toContainText(".xls");

    // Quem não pode editar produtos volta para a lista; a rota da prévia também recusa.
    const context = await browser.newContext();
    const operator = await context.newPage();
    try {
      await login(operator, roleEmail("OPERATOR"));
      await operator.goto("/painel/produtos/importar");
      await expect(operator).toHaveURL(/\/painel\/produtos$/);
      await expect(main(operator).locator('[data-testid="products-import-link"]')).toHaveCount(0);
      const denied = await operator.context().request.post("/painel/produtos/importar/previa", {
        headers: { origin: "http://127.0.0.1:3100" },
        multipart: { mode: "products", file: { name: "a.csv", mimeType: "text/csv", buffer: csv([["Nome", "Preço"], ["A", "1"]]) } },
      });
      expect(denied.status()).toBe(403);
      const foreign = await operator.context().request.post("/painel/produtos/importar/previa", {
        headers: { origin: "https://mal.exemplo" },
        multipart: { mode: "products", file: { name: "a.csv", mimeType: "text/csv", buffer: csv([["Nome", "Preço"], ["A", "1"]]) } },
      });
      expect(foreign.status()).toBe(403);
    } finally {
      await context.close();
    }
  });

  test("master desliga → some para a loja do plano; liga de novo → volta; o servidor também recusa", async ({ page, browser }) => {
    test.setTimeout(240_000);
    const tid = await tenantId();
    const planId = (await query("select plan_id from public.subscriptions where tenant_id = $1", [tid])).rows[0].plan_id as string;
    const managerId = (await query("select id from auth.users where email = $1", [roleEmail("MANAGER")])).rows[0].id as string;
    const enabled = async () => Boolean((await query("select exists (select 1 from public.plan_features pf join public.features f on f.id = pf.feature_id where pf.plan_id = $1 and f.key = 'bulk_import') as on", [planId])).rows[0].on);
    const context = await browser.newContext();
    const masterPage = await context.newPage();
    const checkbox = () => main(masterPage).locator("label", { hasText: "Importação em massa" }).locator('input[type="checkbox"]');
    try {
      expect(await enabled()).toBe(true);
      await openImport(page);
      await choose(page, "products", { name: "um.csv", mimeType: "text/csv", buffer: csv([["Nome", "Preço"], [`Teste ${unique()}`, "1"]]) });
      const previewRequest = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/painel/produtos/importar/previa"));
      await preview(page);
      const sent = await previewRequest;

      await login(masterPage, roleEmail("MANAGER"));
      await query("insert into public.platform_admins (user_id, role) values ($1, 'MASTER') on conflict (user_id) do update set role = 'MASTER'", [managerId]);
      await masterPage.goto(`/master/planos/${planId}`);
      await hydrated(checkbox());
      await expect(checkbox()).toBeChecked();
      await checkbox().uncheck();
      await expect.poll(enabled, { message: "o master salvou o recurso desligado" }).toBe(false);

      // A loja do plano: o atalho some, a tela oferece o upgrade e o servidor recusa a prévia.
      await page.goto("/painel/produtos");
      await expect(main(page).locator('[data-testid="products-import-link"]')).toHaveCount(0);
      await page.goto("/painel/produtos/importar");
      await expect(byId(page, "import-upgrade")).toBeVisible();
      await expect(byId(page, "import-panel")).toHaveCount(0);
      const refused = await page.context().request.post(sent.url(), {
        headers: { origin: "http://127.0.0.1:3100" },
        multipart: { mode: "products", file: { name: "um.csv", mimeType: "text/csv", buffer: csv([["Nome", "Preço"], ["Z", "1"]]) } },
      });
      expect(refused.status()).toBe(403);
      expect(await refused.json()).toMatchObject({ status: "error", message: expect.stringContaining("não está incluída no seu plano") });

      await checkbox().check();
      await expect.poll(enabled, { message: "o master religou o recurso" }).toBe(true);
      await page.goto("/painel/produtos");
      await expect(byId(page, "products-import-link")).toBeVisible();
    } finally {
      if (!(await enabled())) {
        await masterPage.goto(`/master/planos/${planId}`);
        await hydrated(checkbox());
        await checkbox().check();
        await expect.poll(enabled).toBe(true);
      }
      await query("delete from public.platform_admins where user_id = $1", [managerId]);
      await context.close();
    }
  });

  test("axe AA na tela, com prévia aberta, nos dois temas", async ({ page }) => {
    test.setTimeout(180_000);
    const tag = unique();
    await openImport(page);
    await choose(page, "products", { name: "axe.csv", mimeType: "text/csv", buffer: csv([["Nome", "Preço"], [`Axe ${tag}`, "9,90"], ["", "x"]]) });
    await preview(page);
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
      const result = await new AxeBuilder({ page }).include("main").withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
      expect(result.violations.map((v) => `${theme}: ${v.id} ${v.nodes.map((n) => n.target.join(" ") + " " + (n.any[0]?.message ?? "")).join(" | ")}`)).toEqual([]);
      if (process.env.K1_SHOTS) await page.screenshot({ path: `${process.env.K1_SHOTS}/${test.info().project.name}-importar-${theme}.png`, fullPage: true });
    }
  });
});
