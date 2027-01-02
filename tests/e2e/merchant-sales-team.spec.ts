import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-194 no navegador (Supabase local descartável): filial e caixa novos
 * criados na tela; venda no Caixa B da principal para retirada no Centro
 * com cliente cadastrado no balcão; transferência e entrega com código;
 * orçamento convertido uma vez só; comissão e histórico do cliente.
 * No fim, fecha o caixa e desativa o que criou, para não mudar o PDV de
 * caixa único dos outros testes.
 */
test.describe("Filiais, caixas, orçamentos e comissões", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("filial e caixa, venda com retirada em outra filial, orçamento, comissão e cliente", async ({ page }, info) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const ownerId = (await query("select id from auth.users where email = $1", [process.env.E2E_OWNER_EMAIL])).rows[0].id as string;
    const centroName = "Centro " + s;
    const registerName = "Caixa B " + s;
    const customerName = "Carla " + s;
    // Telefone único por execução (as três larguras usam a mesma loja).
    const phoneDigits = (s.replace(/\D/g, "") + "12345678").slice(0, 8);
    const customerPhone = `(11) 9${phoneDigits.slice(0, 4)}-${phoneDigits.slice(4)}`;

    // Livro sem variação, com estoque na filial principal.
    const book = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,50,'active') returning id", [tid, "Livro " + s, "livro-" + s])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,10)", [tid, book]);

    await login(page);

    // Comissão padrão de 5%.
    await page.goto("/painel/pdv/comissoes");
    await expect(page.getByRole("heading", { name: "Comissões", exact: true })).toBeVisible();
    await page.getByTestId("commission-rule-default-input").fill("5");
    await page.getByTestId("commission-rule-default-save").click();
    await expect(page.getByTestId("commission-rule-default-message")).toContainText("Taxa salva");

    // Nova filial e novo caixa na principal, pelas configurações.
    await page.goto("/painel/configuracoes");
    await page.getByTestId("settings-branches-link").click();
    await expect(page.getByRole("heading", { name: "Filiais e caixas", exact: true })).toBeVisible();
    await page.getByTestId("branch-form-new-name").fill(centroName);
    await page.getByTestId("branch-form-new-save").click();
    await expect(page.getByTestId("branch-form-new-message")).toContainText("Filial criada");
    await expect(page.getByTestId("branch-card").filter({ hasText: centroName })).toBeVisible();
    const main = page.getByTestId("branch-card").filter({ hasText: "Filial principal" });
    const mainId = (await query("select id from public.store_branches where tenant_id = $1 and is_default", [tid])).rows[0].id as string;
    await main.getByTestId(`register-form-new-${mainId}-name`).fill(registerName);
    await main.getByTestId(`register-form-new-${mainId}-save`).click();
    await expect(main.getByText(`${registerName} · fechado`)).toBeVisible();
    await visual(page, info, "filiais-e-caixas");

    const registerId = (await query("select id from public.pos_registers where tenant_id = $1 and name = $2", [tid, registerName])).rows[0].id as string;
    const centroId = (await query("select id from public.store_branches where tenant_id = $1 and name = $2", [tid, centroName])).rows[0].id as string;

    try {
      // Abre o Caixa B e vende com retirada no Centro.
      await page.goto(`/painel/pdv?caixa=${registerId}`);
      await expect(page.getByRole("heading", { name: `Abrir Loja principal · ${registerName}`, exact: true })).toBeVisible();
      await page.getByLabel("Valor inicial", { exact: true }).fill("0");
      await page.getByRole("button", { name: "Abrir caixa", exact: true }).click();
      await expect(page.getByTestId("pdv-session-info")).toContainText(registerName);
      await expect(page.getByTestId("pdv-register-list")).toBeVisible();

      await page.getByLabel("Buscar por nome, SKU ou código de barras", { exact: true }).fill("Livro " + s);
      await page.getByRole("button", { name: "Adicionar Livro " + s, exact: true }).click();
      await expect(page.getByTestId("pdv-total")).toHaveText(/R\$\s50,00/);

      await page.getByTestId("pdv-attribution").locator("summary").click();
      await page.getByTestId("pdv-customer-new").click();
      await page.getByTestId("pdv-customer-new-name").fill(customerName);
      await page.getByTestId("pdv-customer-new-phone").fill(customerPhone);
      await page.getByTestId("pdv-customer-new-save").click();
      await expect(page.getByTestId("pdv-customer-selected")).toContainText(customerName);
      await expect(page.getByTestId("pdv-salesperson")).not.toHaveValue("");
      await page.getByTestId("pdv-pickup-branch").selectOption(centroId);

      await page.locator("label").filter({ hasText: /^Pix$/ }).click();
      await page.getByRole("checkbox", { name: /Confirmo que recebi/ }).check();
      await page.getByRole("button", { name: "Finalizar venda", exact: true }).click();
      await expect(page.getByText(/^Venda PDV\d{6} registrada/)).toBeVisible();
      await expect(page.getByTestId("pdv-pickup-code")).toContainText("aguardando transferência");
      const pickupCode = ((await page.getByTestId("pdv-pickup-code").locator("strong").textContent()) ?? "").trim();
      expect(pickupCode).toMatch(/^\d{6}$/);
      await visual(page, info, "pdv-venda-com-retirada");

      // Disponível caiu, o físico ficou reservado.
      const stock = (await query(
        "select i.stock_quantity, (select coalesce(sum(quantity),0)::int from public.stock_reservations r where r.inventory_id = i.id and r.status = 'active') as reserved from public.product_inventory i where i.product_id = $1",
        [book],
      )).rows[0] as { stock_quantity: number; reserved: number };
      expect([stock.stock_quantity, stock.reserved]).toEqual([9, 1]);

      // Retirada: envio pela principal e entrega no Centro com o código.
      await page.goto("/painel/pdv");
      await page.getByTestId("pdv-pickups").click();
      const card = page.getByTestId("pickup-card").filter({ hasText: centroName });
      await expect(card.getByTestId("pickup-status")).toHaveText("Aguardando transferência");
      await card.getByTestId("pickup-transfer").click();
      await expect(card.getByTestId("pickup-status")).toHaveText("Pronto para retirar");
      await card.getByTestId("pickup-code").fill("000000");
      await card.getByTestId("pickup-picked-by").fill(customerName);
      await card.getByTestId("pickup-confirm").click();
      await expect(card.getByTestId("pickup-confirm-message")).toContainText("Código de retirada incorreto");
      await card.getByTestId("pickup-code").fill(pickupCode);
      await card.getByTestId("pickup-confirm").click();
      await expect(card).toHaveCount(0);
      await page.goto("/painel/pdv/retiradas?todas=1");
      await expect(page.getByTestId("pickup-card").filter({ hasText: centroName }).getByTestId("pickup-status")).toHaveText("Retirado");

      // Orçamento para a mesma cliente, convertido no Caixa B.
      await page.goto("/painel/pdv/orcamentos");
      await page.getByTestId("quote-customer-search").fill(customerName);
      await page.getByTestId("quote-customer-option").first().click();
      await page.getByTestId("quote-product-search").fill("Livro " + s);
      await page.getByTestId("quote-product-option").first().click();
      await page.getByRole("textbox", { name: "Quantidade de Livro " + s }).fill("2");
      await expect(page.getByTestId("quote-total")).toHaveText(/R\$\s100,00/);
      await page.getByTestId("quote-save").click();
      await expect(page.getByRole("heading", { name: /^Orçamento ORC-\d{6}$/ })).toBeVisible();
      await expect(page.getByTestId("quote-status")).toHaveText("Aberto");
      await visual(page, info, "orcamento");
      const quoteId = page.url().split("/").pop()!;
      await page.getByTestId("quote-convert-session").selectOption({ label: `Loja principal · ${registerName}` });
      await page.getByTestId("quote-convert-confirm").check();
      await page.getByTestId("quote-convert").dblclick();
      await expect(page.getByTestId("quote-converted")).toContainText(/Venda PDV\d{6} registrada/);
      await page.reload();
      await expect(page.getByTestId("quote-status")).toHaveText("Convertido em venda");
      // O aviso com o número da venda continua depois de recarregar (vem do servidor, não do estado do formulário).
      await expect(page.getByTestId("quote-converted")).toContainText(/Venda PDV\d{6} registrada/);
      await expect(page.getByTestId("quote-sale-link")).toBeVisible();
      const sales = (await query("select count(*)::int as n from public.pos_sales where tenant_id = $1 and idempotency_key = $2", [tid, quoteId])).rows[0].n as number;
      expect(sales).toBe(1);

      // Comissão: 5% de R$ 50 + 5% de R$ 100 para quem vendeu.
      await page.goto("/painel/pdv/comissoes");
      await expect(page.getByTestId("commission-summary")).toBeVisible();
      const own = (await query("select coalesce(sum(amount_cents),0)::int as c from public.sales_commissions c join public.pos_sales s on s.id = c.pos_sale_id where s.tenant_id = $1 and s.customer_id = (select id from public.customers where tenant_id = $1 and name = $2)", [tid, customerName])).rows[0].c as number;
      expect(own).toBe(750);

      // Histórico da cliente.
      await page.goto("/painel/clientes?q=" + encodeURIComponent(customerName));
      await page.getByTestId("customer-link").filter({ hasText: customerName }).click();
      await expect(page.getByTestId("customer-title")).toHaveText(customerName);
      await expect(page.getByTestId("customer-history")).toContainText("Venda no balcão");
      await expect(page.getByTestId("customer-history")).toContainText("Orçamento");
      await expect(page.getByTestId("customer-history")).toContainText("Convertido em venda");
      await visual(page, info, "cliente-historico");

      const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(width).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      const open = (await query("select id from public.pos_cash_sessions where register_id = $1 and status = 'open'", [registerId])).rows[0]?.id as string | undefined;
      if (open) {
        const expected = (await query("select (private.pos_session_totals($1)->>'expectedCash')::numeric as v", [open])).rows[0].v as string;
        await query("select public.pos_close_cash_session($1, $2, $3)", [tid, open, expected], ownerId);
      }
      await query("select public.pos_register_save($1, $2, $3, $4, false)", [tid, registerId, mainId, registerName], ownerId);
      await query("select public.branch_save($1, $2, $3, false)", [tid, centroId, centroName], ownerId);
    }
  });
});
