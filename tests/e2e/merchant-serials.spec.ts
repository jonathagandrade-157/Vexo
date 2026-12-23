import { expect, test } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-196 no navegador (Supabase local descartável): o lojista marca um
 * celular para rastrear série com 12 meses de garantia, registra as séries
 * (o excesso sobre o estoque físico é recusado), vende no PDV lendo a série,
 * consulta a unidade, abre a garantia, troca pela unidade do estoque e
 * devolve a defeituosa ao fornecedor.
 */
test.describe("Números de série e garantia", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("configura, registra, vende com série, consulta, troca na garantia e devolve ao fornecedor", async ({ page }, info) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const s = unique();
    const name = "Celular " + s;
    const serial = (x: string) => `SN-${s}-${x}`.toUpperCase();
    const snA = serial("A");
    const snB = serial("B");
    const snC = serial("C");
    // Cada largura começa sem caixa aberto (rodam em sequência na mesma loja).
    await query("update public.pos_cash_sessions set status='closed', closed_at=now(), expected_cash=0, counted_cash=0, cash_difference=0 where tenant_id=$1 and status='open'", [tid]);
    const product = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,900,'active') returning id", [tid, name, "celular-" + s])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,2)", [tid, product]);

    await login(page);

    try {
      // Configuração a partir do Estoque.
      await page.goto("/painel/estoque");
      await page.getByTestId("inventory-serials-link").click();
      await expect(page.getByRole("heading", { name: "Números de série e garantia", exact: true })).toBeVisible();
      await page.getByTestId("serials-configure-link").click();
      await expect(page.getByRole("heading", { name: "Configurar números de série", exact: true })).toBeVisible();
      await page.getByTestId("serial-product-search").fill(name);
      await page.getByTestId("serial-product-search").press("Enter");
      const form = `serial-product-${product}`;
      await page.getByTestId(`${form}-track`).check();
      await page.getByTestId(`${form}-months`).fill("12");
      await page.getByTestId(`${form}-save`).click();
      await expect(page.getByTestId(`${form}-message`)).toHaveText("Configuração salva.");

      // Três séries para duas unidades: recusado; duas entram.
      const register = `serial-register-${product}`;
      await expect(page.getByTestId("serial-variant-count")).toHaveText("Produto: 0 série(s) para 2 unidade(s) no estoque");
      await page.getByTestId(`${register}-text`).fill([snA, snB, snC].join("\n"));
      await page.getByTestId(`${register}-save`).click();
      await expect(page.getByTestId(`${register}-message`)).toContainText("mais números de série do que unidades");
      await page.getByTestId(`${register}-text`).fill([snA, snB].join("\n"));
      await page.getByTestId(`${register}-save`).click();
      await expect(page.getByTestId(`${register}-message`)).toHaveText("2 número(s) de série registrado(s).");
      await expect(page.getByTestId("serial-variant-count")).toHaveText("Produto: 2 série(s) para 2 unidade(s) no estoque");
      await visual(page, info, "series-configurar");

      // PDV: o item rastreado pede a série antes de finalizar.
      await page.goto("/painel/pdv");
      await page.getByLabel("Valor inicial", { exact: true }).fill("0");
      await page.getByRole("button", { name: "Abrir caixa", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Venda atual", exact: true })).toBeVisible();
      await page.getByLabel("Buscar por nome, SKU ou código de barras", { exact: true }).fill(name);
      await page.getByRole("button", { name: "Adicionar " + name, exact: true }).click();
      await expect(page.getByTestId("pdv-serial-input")).toHaveCount(1);
      await page.locator("label").filter({ hasText: /^Pix$/ }).click();
      await page.getByRole("checkbox", { name: /Confirmo que recebi/ }).check();
      await expect(page.getByTestId("pdv-serials-missing")).toBeVisible();
      await expect(page.getByRole("button", { name: "Finalizar venda", exact: true })).toBeDisabled();
      // Série que não existe: o banco recusa e nada é vendido.
      await page.getByTestId("pdv-serial-input").fill("NAO-EXISTE-" + s);
      await page.getByRole("button", { name: "Finalizar venda", exact: true }).click();
      await expect(page.getByText(`Número de série NAO-EXISTE-${s.toUpperCase()} não cadastrado para este produto.`)).toBeVisible();
      await page.getByTestId("pdv-serial-input").fill(snA.toLowerCase());
      await page.getByRole("button", { name: "Finalizar venda", exact: true }).click();
      await expect(page.getByText(/Venda PDV\d+ registrada/)).toBeVisible();
      await visual(page, info, "series-pdv");

      // Consulta: venda, prazo e histórico.
      await page.goto(`/painel/estoque/series?q=${encodeURIComponent(snA)}`);
      const unit = page.getByTestId("serial-result");
      await expect(unit.getByTestId("serial-status")).toHaveText("Vendida");
      await expect(unit.getByTestId("serial-sale")).toContainText(/PDV\d+/);
      await expect(unit.getByTestId("serial-warranty")).toContainText("Garantia até");
      await expect(unit.getByTestId("serial-events")).toContainText("Entrada no estoque");
      await expect(unit.getByTestId("serial-events")).toContainText("Vendida");

      // Garantia: abre, diagnostica e troca pela outra unidade do estoque.
      await unit.getByTestId("warranty-complaint").fill("Não liga depois de carregar");
      await unit.getByTestId("warranty-open").click();
      await expect(page.getByTestId("warranty-open-message")).toContainText(/Atendimento GAR-\d{6} aberto dentro da garantia/);
      // O aviso vem do servidor: continua depois de recarregar.
      await page.reload();
      await expect(page.getByTestId("warranty-open-message")).toContainText(/Atendimento GAR-\d{6} aberto dentro da garantia/);
      const claim = page.getByTestId("warranty-claim").filter({ hasText: snA });
      await expect(claim.getByTestId("warranty-claim-status")).toHaveText("Aberto");
      await claim.getByTestId("warranty-diagnosis").fill("Placa sem energia, defeito de fábrica");
      await claim.getByTestId("warranty-diagnose").click();
      await expect(claim.getByTestId("warranty-claim-status")).toHaveText("Em atendimento");
      await expect(claim.getByTestId("warranty-resolution")).toHaveValue("replaced");
      await claim.getByTestId("warranty-replacement").fill(snB);
      await claim.getByTestId("warranty-resolve").click();
      await expect(page.getByTestId("warranty-claims")).toHaveCount(0);
      await visual(page, info, "series-garantia");

      // A original fica defeituosa e volta ao fornecedor; a nova é do mesmo cliente/prazo.
      await page.goto(`/painel/estoque/series?q=${encodeURIComponent(snA)}`);
      await expect(unit.getByTestId("serial-status")).toHaveText("Defeituosa");
      await expect(unit.getByTestId("serial-replacement")).toHaveText(`Substituída pela ${snB}`);
      await unit.getByTestId("serial-return-supplier").click();
      await expect(unit.getByTestId("serial-status")).toHaveText("Devolvida ao fornecedor");
      await page.goto(`/painel/estoque/series?q=${encodeURIComponent(snB)}`);
      await expect(unit.getByTestId("serial-status")).toHaveText("Vendida");
      await expect(unit.getByTestId("serial-replacement")).toHaveText(`Substitui a ${snA}`);
      await expect(unit.getByTestId("serial-events")).toContainText("Entregue como substituta");
      // Os resolvidos continuam acessíveis.
      await page.getByRole("link", { name: "Ver também os resolvidos" }).click();
      await expect(page.getByTestId("warranty-claim").filter({ hasText: snA }).getByTestId("warranty-claim-status")).toHaveText("Unidade trocada");

      // Estoque: duas unidades entraram, uma vendida e uma trocada na garantia.
      const stock = (await query("select stock_quantity from public.product_inventory where product_id = $1", [product])).rows[0].stock_quantity as number;
      expect(stock).toBe(0);

      const width = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(width).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    } finally {
      await query("update public.pos_cash_sessions set status='closed', closed_at=now(), expected_cash=0, counted_cash=0, cash_difference=0 where tenant_id=$1 and status='open'", [tid]);
    }
  });
});
