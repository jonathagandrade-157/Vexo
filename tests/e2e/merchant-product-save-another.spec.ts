import { expect, test, type Page } from "@playwright/test";

import { login, query, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-272 parte B — "Salvar e cadastrar outro". Botão secundário da criação: salva e reabre o formulário vazio, com a
 * categoria mantida e um link para o produto que acabou de ser salvo. Mede os toques para cadastrar 3 produtos seguidos,
 * contra o caminho antigo (Publicar produto → Voltar → Adicionar produto), no mesmo teste.
 */
test.describe("salvar e cadastrar outro (JON-272 B)", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  /** Conta como toque cada clique em botão/link (campos de texto não contam: são digitação, igual nos dois caminhos). */
  function tapCounter(page: Page) {
    let taps = 0;
    return {
      get taps() {
        return taps;
      },
      async tap(locator: ReturnType<Page["locator"]>) {
        taps += 1;
        await locator.click();
      },
    };
  }

  async function fill(page: Page, name: string, price: string, stock: string) {
    await page.getByLabel("Nome do produto", { exact: true }).fill(name);
    await page.getByLabel("Preço de venda", { exact: true }).fill(price);
    await page.getByLabel("Quantidade em estoque", { exact: true }).fill(stock);
  }

  test("3 produtos seguidos: formulário volta vazio, categoria mantida, link para o salvo; menos toques que o caminho antigo", async ({ page }, info) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);
    await login(page);
    const tid = await tenantId();
    const tag = unique();
    const category = (await query("insert into public.categories(tenant_id,name,slug) values($1,$2,$3) returning id", [tid, "Camisetas " + tag, "camisetas-" + tag])).rows[0].id as string;
    const names = [1, 2, 3].map((n) => `Lote ${n} ${tag}`);
    const main = page.getByRole("main");

    // Caminho novo: abre o formulário uma vez; escolhe a categoria no 1º; depois só "Salvar e cadastrar outro".
    const fresh = tapCounter(page);
    await page.goto("/painel/produtos/novo");
    await expect(main.getByTestId("product-saved-notice")).toHaveCount(0);
    for (const [index, name] of names.entries()) {
      await fill(page, name, String(10 + index), String(index + 1));
      if (index === 0) {
        await main.getByTestId("product-more-details").locator("summary").click();
        await page.getByLabel("Categoria", { exact: true }).selectOption(category);
      } else {
        // Categoria mantida do produto anterior (sem abrir "Mais detalhes" de novo).
        await expect(page.getByLabel("Categoria", { exact: true })).toHaveValue(category);
      }
      await fresh.tap(main.getByRole("button", { name: "Salvar e cadastrar outro", exact: true }));
      await expect(main.getByTestId("product-saved-notice")).toContainText(`Produto salvo: ${name}`);
      // Formulário vazio de novo (nome e preço em branco, estoque 1), sem sobra do anterior.
      await expect(page.getByLabel("Nome do produto", { exact: true })).toHaveValue("");
      await expect(page.getByLabel("Preço de venda", { exact: true })).toHaveValue("");
      await expect(page.getByLabel("Quantidade em estoque", { exact: true })).toHaveValue("1");
      if (index === 0) await visual(page, info, "salvar-e-cadastrar-outro-aviso");
    }
    // O link do aviso abre o último produto salvo.
    await expect(main.getByTestId("product-saved-notice").getByRole("link", { name: names[2]!, exact: true })).toHaveAttribute("href", /\/painel\/produtos\/[a-f0-9-]+\/editar$/);
    await expect(main.getByTestId("product-saved-notice")).toContainText("Categoria mantida: Camisetas " + tag);
    const saved = (await query("select p.name, p.status, p.price::float8 price, p.category_id, (select stock_quantity from public.product_inventory i where i.product_id=p.id) stock from public.products p where p.tenant_id=$1 and p.name = any($2) order by p.name", [tid, names])).rows;
    expect(saved).toEqual(names.map((name, index) => ({ name, status: "active", price: 10 + index, category_id: category, stock: index + 1 })));

    // Caminho antigo, no mesmo cenário: Publicar produto → Voltar → Adicionar produto.
    const old = tapCounter(page);
    await page.goto("/painel/produtos");
    await old.tap(main.getByRole("link", { name: "Adicionar produto" }).first());
    for (const [index, name] of names.entries()) {
      await expect(page.getByLabel("Nome do produto", { exact: true })).toHaveValue("");
      await fill(page, `Antigo ${index + 1} ${tag}`, "9", "1");
      await old.tap(main.getByRole("button", { name: "Publicar produto", exact: true }));
      await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/);
      if (index < names.length - 1) {
        await old.tap(main.getByRole("link", { name: "Voltar" }));
        await expect(page).toHaveURL(/\/painel\/produtos$/);
        await old.tap(main.getByRole("link", { name: "Adicionar produto" }).first());
      }
      void name;
    }
    // Novo: 3 toques (um por produto) + 1 para abrir "Mais detalhes" e escolher a categoria uma vez, contados abaixo.
    expect(fresh.taps).toBe(3);
    // Antigo: 1 (abrir) + 3 (publicar) + 2×(voltar + adicionar) = 8, sem categoria; com categoria seriam mais 3 aberturas de "Mais detalhes".
    expect(old.taps).toBe(8);
    expect(fresh.taps + 1).toBeLessThan(old.taps);
    info.annotations.push({ type: "toques", description: `3 produtos: novo=${fresh.taps} (+1 abrir Mais detalhes para a categoria) · antigo=${old.taps} (+3 com categoria)` });
    expect(errors).toEqual([]);
  });

  test("sem categoria escolhida nada é mantido; id de outra loja ou inválido não aparece no aviso", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    await login(page);
    const tag = unique();
    const main = page.getByRole("main");
    await page.goto("/painel/produtos/novo");
    await fill(page, "Sem categoria " + tag, "5", "2");
    await main.getByRole("button", { name: "Salvar e cadastrar outro", exact: true }).click();
    await expect(main.getByTestId("product-saved-notice")).toContainText("Produto salvo: Sem categoria " + tag);
    await expect(main.getByTestId("product-saved-notice")).not.toContainText("Categoria mantida");
    await expect(page.getByLabel("Categoria", { exact: true })).toHaveValue("");
    // Parâmetros que não valem nesta loja: formulário normal, sem aviso.
    const other = (await query("select p.id from public.products p join public.tenants t on t.id=p.tenant_id where t.slug<>$1 limit 1", [process.env.E2E_STOREFRONT_SLUG])).rows[0]?.id as string | undefined;
    for (const url of ["/painel/produtos/novo?salvo=nao-e-id", `/painel/produtos/novo?salvo=${other ?? "00000000-0000-4000-8000-000000000000"}`, "/painel/produtos/novo?categoria=qualquer"]) {
      await page.goto(url);
      await expect(main.getByRole("heading", { level: 1, name: "Adicionar produto" })).toBeVisible();
      await expect(main.getByTestId("product-saved-notice")).toHaveCount(0);
    }
    // "Publicar produto" continua abrindo a edição.
    await page.goto("/painel/produtos/novo");
    await fill(page, "Publicado " + tag, "7", "1");
    await main.getByRole("button", { name: "Publicar produto", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/);
    expect(errors).toEqual([]);
  });
  test("voltar e adicionar de novo logo após publicar: a nova tentativa da tela anterior não tira a pessoa do formulário novo", async ({ page }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    await login(page);
    const tag = unique();
    const main = page.getByRole("main");
    // Relógio da página sob controle: os 2 s da "nova tentativa" de navegação do formulário anterior passam quando o teste
    // manda, e não pela velocidade da máquina (no executor lento do CI o intervalo cabia exatamente entre Voltar e Adicionar).
    await page.clock.install();
    await page.goto("/painel/produtos/novo");
    await fill(page, `Primeiro ${tag}`, "9", "1");
    await main.getByRole("button", { name: "Publicar produto", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/);
    await main.getByRole("link", { name: "Voltar" }).click();
    await expect(page).toHaveURL(/\/painel\/produtos$/);
    await main.getByRole("link", { name: "Adicionar produto" }).first().click();
    await expect(page).toHaveURL(/\/painel\/produtos\/novo$/);
    await expect(page.getByLabel("Nome do produto", { exact: true })).toHaveValue("");
    await fill(page, `Segundo ${tag}`, "8", "1");
    // Passam os 2 s do formulário anterior (já desmontado). Ele não pode mais agir: a URL é a mesma, mas a tela é outra.
    await page.clock.fastForward(2500);
    await expect(page.getByLabel("Nome do produto", { exact: true })).toHaveValue(`Segundo ${tag}`);
    await main.getByRole("button", { name: "Publicar produto", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/[a-f0-9-]+\/editar$/);
    const rows = (await query("select id, name from public.products where name in ($1,$2) order by created_at", [`Primeiro ${tag}`, `Segundo ${tag}`])).rows as { id: string; name: string }[];
    expect(rows.map((row) => row.name)).toEqual([`Primeiro ${tag}`, `Segundo ${tag}`]);
    // Termina na edição do SEGUNDO produto (não na do primeiro, para onde a tentativa tardia levaria).
    expect(page.url()).toContain(`/painel/produtos/${rows[1]!.id}/editar`);
    await expect(page.getByLabel("Nome do produto", { exact: true })).toHaveValue(`Segundo ${tag}`);
    expect(errors).toEqual([]);
  });
});
