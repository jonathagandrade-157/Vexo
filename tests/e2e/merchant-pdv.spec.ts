import { expect, test, type Page } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * PDV de balcão no navegador, contra o Supabase local descartável:
 * abre o caixa, vende por nome e por código de barras, mostra preço,
 * saldo, total e troco, registra Pix manual, imprime o comprovante e
 * fecha o caixa conferindo esperado, contado e diferença. O banco
 * confirma a baixa única de estoque.
 */

async function seedPdvProduct(name: string, price: number, stock: number, barcode?: string) {
  const tid = await tenantId();
  const product = (
    await query("insert into public.products(tenant_id,name,slug,price,status,barcode) values($1,$2,$3,$4,'active',$5) returning id", [
      tid,
      name,
      "pdv-" + unique(),
      price,
      barcode ?? null,
    ])
  ).rows[0].id as string;
  await query("insert into public.product_inventory(tenant_id,product_id,stock_quantity) values($1,$2,$3)", [tid, product, stock]);
  return product;
}

async function stock(productId: string) {
  return (await query("select stock_quantity from public.product_inventory where product_id=$1 and variant_id is null", [productId])).rows[0].stock_quantity as number;
}

/** Cada cenário começa sem caixa aberto (projetos de viewport rodam em sequência na mesma loja). */
async function closeLeftoverSession() {
  const tid = await tenantId();
  await query(
    "update public.pos_cash_sessions set status='closed', closed_at=now(), expected_cash=0, counted_cash=0, cash_difference=0 where tenant_id=$1 and status='open'",
    [tid],
  );
}

async function openCash(page: Page, amount: string) {
  await page.goto("/painel/pdv");
  await expect(page.getByRole("heading", { name: "Abrir caixa", exact: true })).toBeVisible();
  await page.getByLabel("Valor inicial", { exact: true }).fill(amount);
  await page.getByRole("button", { name: "Abrir caixa", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Venda atual", exact: true })).toBeVisible();
}

async function search(page: Page, term: string) {
  await page.getByLabel("Buscar por nome, SKU ou código de barras", { exact: true }).fill(term);
}

test.describe("PDV de balcão no painel isolado", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("abre com R$ 100, vende R$ 80 em dinheiro (troco R$ 20) e R$ 50 em Pix, e fecha esperando R$ 180", async ({ page }, info) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    await closeLeftoverSession();
    const tag = unique();
    const product80 = await seedPdvProduct("Bolsa PDV " + tag, 80, 4);
    const barcode50 = "789" + tag.replace(/[^0-9]/g, "").padEnd(10, "7").slice(0, 10);
    const product50 = await seedPdvProduct("Cinto PDV " + tag, 50, 4, barcode50);

    await login(page);
    await openCash(page, "100");

    // Variação: preço e saldo por variante; sem saldo fica desabilitada e inativa não aparece.
    await search(page, "Produto E2E com variantes");
    await expect(page.getByRole("button", { name: "Adicionar Produto E2E com variantes — Preto", exact: true })).toBeEnabled();
    await expect(page.getByText(/R\$\s90,00 · Saldo: \d+ · SKU E2E-PRETO/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Adicionar Produto E2E com variantes — Branco", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: /Azul/ })).toHaveCount(0);

    // Venda 1: busca por nome, dinheiro, troco.
    await search(page, "Bolsa PDV " + tag);
    await page.getByRole("button", { name: "Adicionar Bolsa PDV " + tag, exact: true }).click();
    await expect(page.getByTestId("pdv-total")).toHaveText(/R\$\s80,00/);
    await page.getByLabel("Valor recebido", { exact: true }).fill("100");
    await expect(page.getByTestId("pdv-change")).toHaveText(/Troco: R\$\s20,00/);
    await visual(page, info, "pdv-venda-dinheiro");
    // Clique duplo: no máximo uma venda e uma baixa.
    await page.getByRole("button", { name: "Finalizar venda", exact: true }).dblclick();
    await expect(page.getByText(/^Venda PDV\d{6} registrada/)).toBeVisible();
    await expect(page.getByText(/Troco R\$\s20,00/)).toBeVisible();

    // Venda 2: leitor de código de barras (código + Enter) e Pix manual.
    await search(page, barcode50);
    await page.getByLabel("Buscar por nome, SKU ou código de barras", { exact: true }).press("Enter");
    await expect(page.getByTestId("pdv-total")).toHaveText(/R\$\s50,00/);
    await page.locator("label").filter({ hasText: /^Pix$/ }).click();
    await expect(page.getByRole("button", { name: "Finalizar venda", exact: true })).toBeDisabled();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Finalizar venda", exact: true }).click();
    await expect(page.getByText(/^Venda PDV\d{6} registrada/)).toBeVisible();

    await expect(page.getByTestId("pdv-expected-cash")).toHaveText(/R\$\s180,00/);
    await expect(page.getByTestId("pdv-pix-total")).toHaveText(/R\$\s50,00/);
    await expect(page.getByTestId("pdv-card-total")).toHaveText(/R\$\s0,00/);

    expect(await stock(product80)).toBe(3);
    expect(await stock(product50)).toBe(3);
    const sessionId = (await query("select id from public.pos_cash_sessions where tenant_id=$1 and status='open'", [await tenantId()])).rows[0].id as string;
    const sales = (await query("select s.source, p.method, p.confirmation from public.pos_sales s join public.pos_sale_payments p on p.sale_id=s.id where s.cash_session_id=$1 order by s.created_at", [sessionId])).rows;
    expect(sales).toEqual([
      { source: "pdv", method: "cash", confirmation: null },
      { source: "pdv", method: "pix", confirmation: "manual" },
    ]);

    // Comprovante não fiscal.
    await page.getByRole("link", { name: "Ver comprovante", exact: true }).click();
    await expect(page.getByText("Comprovante não fiscal", { exact: true })).toBeVisible();
    // F-marca: a aba leva o nome da loja, nunca o da Only Seller.
    const storeName = (await query("select name from public.tenants where id=$1", [await tenantId()])).rows[0].name as string;
    await expect(page).toHaveTitle(`Comprovante do PDV · ${storeName}`);
    await expect(page.getByTestId("receipt-total")).toHaveText(/R\$\s50,00/);
    await expect(page.getByText("Recebimento registrado manualmente pelo operador.", { exact: true })).toBeVisible();
    await visual(page, info, "pdv-comprovante");

    // Histórico.
    await page.goto("/painel/pdv/vendas");
    await expect(page.getByRole("heading", { name: "Histórico do PDV", exact: true })).toBeVisible();

    // Fechamento.
    await page.goto("/painel/pdv");
    await page.getByText("Fechar caixa", { exact: true }).first().click();
    await page.getByLabel("Dinheiro contado na gaveta", { exact: true }).fill("175");
    await expect(page.getByTestId("pdv-close-difference")).toHaveText(/Falta de R\$\s5,00/);
    await page.getByLabel("Dinheiro contado na gaveta", { exact: true }).fill("180");
    await expect(page.getByTestId("pdv-close-difference")).toHaveText("Sem diferença");
    await page.getByRole("button", { name: "Fechar caixa", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/pdv\/caixas\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("report-difference")).toHaveText("Sem diferença");
    await expect(page.getByTestId("pdv-expected-cash")).toHaveText(/R\$\s180,00/);
    await visual(page, info, "pdv-fechamento");

    // Caixa fechado: o PDV volta a pedir abertura.
    await page.goto("/painel/pdv");
    await expect(page.getByText("O caixa está fechado. Abra o caixa para começar a vender.", { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
});
