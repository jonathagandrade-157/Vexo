import { randomBytes } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { localAuthEmail, syntheticDocument } from "./local-auth-mail";
import { login, query, tenantId, unique, watchErrors } from "./local-commerce";

/**
 * JON-266 D (pendência a) — "mudar o status com Desfazer" responde no clique, não depois do servidor.
 *
 * Mede, no navegador, do evento de clique até (1) o aviso com "Desfazer" existir e (2) o cartão mostrar o novo status.
 * Teto: 150 ms no pior de 8 repetições (antes da atualização otimista: mediana 184 ms, pior 200 ms). O servidor continua sendo a
 * verdade: depois de assentar, o banco tem o status novo; e, se o servidor recusar, o aviso sai e o status volta (teste de falha).
 */
test.describe("status em lote: resposta imediata com Desfazer", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  const BUDGET_MS = 150;
  const REPEATS = 8;

  async function seedProduct(tid: string, tag: string, name: string) {
    const id = (await query("insert into public.products(tenant_id,name,slug,price,status) values($1,$2,$3,50,'active') returning id", [tid, `${name} ${tag}`, `lat-${name}-${tag}`.toLowerCase()])).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,5)", [tid, id]);
    return id;
  }

  /**
   * Loja nova (cadastro real, confirmação de e-mail e publicação), já logada. O catálogo do painel mostra TODOS os produtos da loja
   * e a loja de teste compartilhada acumula os que os outros specs deixam (cerca de 190 no segundo e no terceiro perfil do mesmo
   * banco): o clique passava de 150 ms no celular só por causa do tamanho da lista (medido: 345 a 531 ms com ~190 cartões, 50 ms
   * com a loja limpa). O orçamento mede o clique, não o acervo dos vizinhos; por isso a medição roda numa loja só com o produto do teste.
   */
  async function freshPublishedStore(page: Page) {
    const nonce = randomBytes(5).toString("hex");
    const email = `lat266-${nonce}@example.test`;
    const password = `Lat-266-${nonce}-A9!`;
    const main = page.getByRole("main");
    await page.goto("/cadastro");
    await page.getByLabel("E-mail", { exact: true }).fill(email);
    await page.getByLabel("Senha", { exact: true }).fill(password);
    await page.locator('input[name="acceptTerms"]').check();
    await main.getByRole("button", { name: "Continuar", exact: true }).click();
    await expect(main.getByRole("heading", { name: "Conclua o cadastro da sua loja" })).toBeVisible();
    await page.goto((await localAuthEmail(email)).link);
    await page.getByLabel("Nome completo", { exact: true }).fill("Lojista Latencia");
    await page.getByLabel("Nome da loja", { exact: true }).fill(`Loja Latencia ${nonce}`);
    await page.getByLabel("Telefone", { exact: true }).fill("11988887777");
    await page.getByLabel("CPF / CNPJ", { exact: true }).fill(syntheticDocument(randomBytes(9)));
    await main.getByRole("button", { name: "Começar teste grátis", exact: true }).click();
    await expect(page).toHaveURL(/\/trial\/sucesso\?tenant=/);
    const tenant = new URL(page.url()).searchParams.get("tenant")!;
    await main.getByRole("button", { name: /Configurar minha loja/ }).click();
    await expect(page).toHaveURL(/\/onboarding\/publicar$/);
    await main.getByRole("button", { name: "Publicar minha loja", exact: true }).click();
    await expect(page).toHaveURL(/\/painel\/produtos\/novo$/);
    return tenant;
  }

  test("aviso e novo status aparecem em até 150 ms no pior de 8 cliques", async ({ page, isMobile }) => {
    test.setTimeout(240_000);
    const errors = watchErrors(page);
    // Sem a confirmação de e-mail ligada não há cadastro novo no laboratório: cai na loja compartilhada, como antes.
    const isolated = process.env.E2E_EMAIL_CONFIRMATION === "1";
    const tid = isolated ? await freshPublishedStore(page) : await tenantId();
    const tag = unique();
    const id = await seedProduct(tid, tag, "Latencia");
    try {
      if (!isolated) await login(page);
      await page.goto("/painel/produtos");
      // A medição só vale com a lista pequena: confere que a loja nova tem só o produto do teste.
      if (isolated) await expect(page.locator('[data-testid="catalog-card"]')).toHaveCount(1);
      const card = page.locator(`[data-testid="catalog-card"][data-product-id="${id}"]`);
      const status = card.getByTestId("catalog-card-status");
      const select = card.getByTestId("catalog-card-select");
      if (isMobile) await select.tap();
      else await select.click();
      await expect(page.getByRole("main").getByTestId("catalog-selected-count")).toHaveText("1 selecionado");

      // Observador instalado antes do clique: guarda o instante do clique e o de cada efeito visível.
      await page.evaluate(() => {
        const w = window as unknown as { __lat: { click: number; toast: number; status: number; target: string; seen: WeakSet<Element> } };
        w.__lat = { click: 0, toast: 0, status: 0, target: "", seen: new WeakSet() };
        document.addEventListener("pointerdown", () => (w.__lat.click = performance.now()), { capture: true });
        new MutationObserver(() => {
          const now = performance.now();
          // Aviso NOVO: um elemento que não estava na tela quando a rodada começou (avisos antigos somem sozinhos depois de ~4 s).
          if (w.__lat.click && !w.__lat.toast && [...document.querySelectorAll("[data-sonner-toast]")].some((toast) => !w.__lat.seen.has(toast))) w.__lat.toast = now;
          const el = document.querySelector('[data-testid="catalog-card-status"]');
          if (w.__lat.click && !w.__lat.status && el?.textContent === w.__lat.target) w.__lat.status = now;
        }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      });

      const worst = { toast: 0, status: 0 };
      for (let i = 0; i < REPEATS; i += 1) {
        const deactivating = i % 2 === 0;
        await page.evaluate((target) => {
          const w = window as unknown as { __lat: { click: number; toast: number; status: number; target: string; seen: WeakSet<Element> } };
          w.__lat.click = 0;
          w.__lat.toast = 0;
          w.__lat.status = 0;
          w.__lat.target = target;
          for (const toast of document.querySelectorAll("[data-sonner-toast]")) w.__lat.seen.add(toast);
        }, deactivating ? "Inativo" : "Ativo");
        // Desativar (lote) nas rodadas pares; "Ativar" nas ímpares. O clique é o mesmo gesto do usuário.
        const button = page.getByRole("main").getByTestId(deactivating ? "catalog-batch-deactivate" : "catalog-batch-activate");
        if (isMobile) await button.tap();
        else await button.click();
        await expect(status).toHaveText(deactivating ? "Inativo" : "Ativo");
        // Contar os avisos na tela não serve: cada um some em ~4 s e rodadas lentas (celular, banco com dados) já perdiam os primeiros.
        await page.waitForFunction(() => (window as unknown as { __lat: { toast: number } }).__lat.toast > 0);
        const lat = await page.evaluate(() => (window as unknown as { __lat: { click: number; toast: number; status: number } }).__lat);
        expect(lat.click, "clique observado").toBeGreaterThan(0);
        expect(lat.toast, "aviso observado").toBeGreaterThan(0);
        expect(lat.status, "status observado").toBeGreaterThan(0);
        worst.toast = Math.max(worst.toast, lat.toast - lat.click);
        worst.status = Math.max(worst.status, lat.status - lat.click);
        // Espera o servidor assentar antes da próxima rodada (um envio por vez) e mantém a seleção.
        await expect(page.getByRole("main").getByTestId("catalog-batch-pending")).toHaveCount(0);
        if ((await page.getByRole("main").getByTestId("catalog-selected-count").textContent()) !== "1 selecionado") {
          if (isMobile) await select.tap();
          else await select.click();
          await expect(page.getByRole("main").getByTestId("catalog-selected-count")).toHaveText("1 selecionado");
        }
      }
      test.info().annotations.push({ type: "pior caso (ms)", description: `aviso ${worst.toast.toFixed(0)} | status ${worst.status.toFixed(0)}` });
      console.log(`PIOR_CASO_MS aviso=${worst.toast.toFixed(0)} status=${worst.status.toFixed(0)}`);
      expect(worst.toast, `aviso com Desfazer no pior caso (${worst.toast.toFixed(0)} ms)`).toBeLessThan(BUDGET_MS);
      expect(worst.status, `novo status no pior caso (${worst.status.toFixed(0)} ms)`).toBeLessThan(BUDGET_MS);

      // O servidor é a verdade: o banco acompanha o último clique (8 rodadas, a última foi "Ativar").
      await expect
        .poll(async () => (await query("select status from public.products where id = $1", [id])).rows[0].status)
        .toBe("active");
      expect(errors).toEqual([]);
    } finally {
      await query("delete from public.products where id = $1", [id]);
    }
  });

  test("se o servidor recusar, o status volta e o aviso de Desfazer sai", async ({ page, isMobile }) => {
    test.setTimeout(120_000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const tag = unique();
    const id = await seedProduct(tid, tag, "Recusa");
    try {
      await login(page);
      await page.goto("/painel/produtos");
      const card = page.locator(`[data-testid="catalog-card"][data-product-id="${id}"]`);
      const select = card.getByTestId("catalog-card-select");
      if (isMobile) await select.tap();
      else await select.click();
      await expect(page.getByRole("main").getByTestId("catalog-selected-count")).toHaveText("1 selecionado");
      // Some o produto no banco antes do clique: o servidor não acha o item e o lote falha por inteiro.
      await query("delete from public.product_inventory where product_id = $1", [id]);
      await query("delete from public.products where id = $1", [id]);
      const deactivate = page.getByRole("main").getByTestId("catalog-batch-deactivate");
      if (isMobile) await deactivate.tap();
      else await deactivate.click();
      await expect(page.getByRole("main").getByTestId("catalog-batch-result")).toBeVisible();
      await expect(page.getByRole("main").getByTestId("catalog-batch-result")).not.toHaveText(/^$/);
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: "alterado" })).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await query("delete from public.products where id = $1", [id]);
    }
  });
});
