import { expect, test, type Locator, type Page } from "@playwright/test";

import { actionRequest, login, query, replayAction, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-222 etapa 6 — catálogo do lojista em cards (React Aria GridList), no
 * navegador com Supabase local descartável e dados sintéticos.
 *
 * Cobre: SKU, saldo disponível e zerado, estado real da Shopee (saldo
 * diferente) e a ação que resolve a pendência; abrir separado de selecionar;
 * teclado no desktop e toque no celular; lote com falha parcial, sem envio
 * duplicado e com nova tentativa; exclusão pelo menu secundário com foco
 * devolvido; e a recusa para quem não tem permissão (tela e servidor).
 */
test.describe("Catálogo em cards com ações em lote", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  async function seedProduct(tid: string, name: string, stock: number, sku: string | null) {
    const id = (
      await query("insert into public.products(tenant_id,name,slug,sku,price,status) values($1,$2,$3,$4,80,'active') returning id", [tid, name, "cards-" + unique(), sku])
    ).rows[0].id as string;
    await query("insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity) values($1,$2,null,$3)", [tid, id, stock]);
    return id;
  }

  const card = (page: Page, id: string): Locator => page.locator(`[data-testid="catalog-card"][data-product-id="${id}"]`);

  test("cards, pendência da Shopee, lote com falha parcial, exclusão e permissões", async ({ page, isMobile }, info) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const tag = unique();
    const owner = (await query("select id from auth.users where email=$1", [process.env.E2E_OWNER_EMAIL!])).rows[0].id as string;

    const a = await seedProduct(tid, "Tênis cards " + tag, 4, "TEN-" + tag);
    const longName = "Jaqueta impermeável com capuz removível, forro térmico e bolsos internos " + tag;
    const b = await seedProduct(tid, longName, 0, null);
    const c = await seedProduct(tid, "Boné cards " + tag, 2, "BON-" + tag);

    // Shopee sintética: o anúncio do tênis diz 7 no canal e a VEXO tem 4.
    const account = "E2E-CARDS-" + tag;
    const connectionId = (
      await query(
        "select public.sales_channel_connect($1,'shopee',$2,'Loja Shopee E2E','BR','access-local','refresh-local',now()+interval '4 hours',now()+interval '30 days') as id",
        [tid, account],
      )
    ).rows[0].id as string;
    await query(
      "insert into public.sales_channel_listings(tenant_id,connection_id,channel,external_account_id,external_item_id,title,channel_stock) values($1,$2,'shopee',$3,$4,$5,7)",
      [tid, connectionId, account, "item-" + tag, "Tênis Shopee " + tag],
    );
    await query(
      "insert into public.sales_channel_listing_links(tenant_id,channel,external_account_id,external_item_id,external_variation_id,product_id,variant_id,confirmed_by) values($1,'shopee',$2,$3,'',$4,null,$5)",
      [tid, account, "item-" + tag, a, owner],
    );

    await login(page);
    // A grade monta uma vez só. Antes, com SSR, o GridList recriava todos os cards ~50–90 ms
    // depois da hidratação, em toda carga completa (um toque nessa janela se perdia).
    await page.addInitScript(() => {
      const w = window as unknown as { __cardsRemoved: number };
      w.__cardsRemoved = 0;
      new MutationObserver((records) => {
        for (const r of records) r.removedNodes.forEach((n) => n instanceof HTMLElement && n.matches('[data-testid="catalog-card"]') && w.__cardsRemoved++);
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto("/painel/produtos");
    await expect(page.getByTestId("catalog-grid")).toBeVisible();
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { __cardsRemoved: number }).__cardsRemoved), "cards recriados depois de montar").toBe(0);

    // Dados de cada card, com o estado real do canal.
    await expect(card(page, a).getByTestId("catalog-card-sku")).toHaveText("SKU TEN-" + tag);
    await expect(card(page, a).getByTestId("catalog-card-available")).toHaveText("4");
    const shopee = card(page, a).locator('[data-channel="shopee"]');
    await expect(shopee).toHaveAttribute("data-state", "divergent");
    await expect(shopee).toContainText("Only Seller 4 · canal 7");
    await expect(card(page, a).getByTestId("catalog-card-primary")).toHaveText(/Revisar pendência da Shopee/);
    await expect(card(page, b).getByTestId("catalog-card-available")).toHaveText("0 · sem estoque");
    await expect(card(page, b).getByTestId("catalog-card-sku")).toHaveText("Sem SKU");
    await expect(card(page, b).getByRole("img", { name: "Sem foto" })).toBeVisible();
    await expect(card(page, b).getByTestId("catalog-card-name")).toHaveText(longName);
    await expect(card(page, c).locator('[data-channel="shopee"]')).toHaveAttribute("data-state", "not_linked");
    await expect(card(page, c).getByTestId("catalog-card-primary")).toHaveText("Abrir");
    const box = await card(page, b).boundingBox();
    expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await card(page, a).scrollIntoViewIfNeeded();
    await visual(page, info, "catalogo-cards");

    // Abrir é separado de selecionar: sem nada marcado, o card abre o produto.
    if (isMobile) await card(page, c).getByTestId("catalog-card-name").tap();
    else {
      await card(page, c).focus();
      await page.keyboard.press("Enter");
    }
    await expect(page).toHaveURL(new RegExp(`/painel/produtos/${c}/editar$`));
    await page.goBack();
    await expect(page.getByTestId("catalog-grid")).toBeVisible();

    // Selecionar: teclado (Espaço) no desktop, toque na caixa no celular.
    if (isMobile) await card(page, c).getByTestId("catalog-card-select").tap();
    else {
      await card(page, c).focus();
      await page.keyboard.press("Space");
    }
    await expect(page.getByTestId("catalog-selected-count")).toHaveText("1 selecionado");
    if (isMobile) await card(page, a).getByTestId("catalog-card-select").tap();
    else await card(page, a).getByTestId("catalog-card-select").click();
    await expect(page.getByTestId("catalog-selected-count")).toHaveText("2 selecionados");
    await expect(page).toHaveURL(/\/painel\/produtos$/);

    // Falha parcial: o boné some antes do envio. Toque duplo manda um lote só.
    await query("delete from public.products where id=$1", [c]);
    const posts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"]) posts.push(r.url());
    });
    const captured = actionRequest(page);
    await page.getByTestId("catalog-batch-deactivate").dblclick();
    const request = await captured;
    await expect(page.getByTestId("catalog-batch-result")).toHaveText(`1 de 2 desativados. Não foi possível: Boné cards ${tag} (produto não encontrado)`);
    expect(posts).toHaveLength(1);
    await expect(page.getByTestId("catalog-batch-retry")).toBeVisible();
    expect((await query("select status from public.products where id=$1", [a])).rows[0].status).toBe("inactive");
    await expect(card(page, a).getByTestId("catalog-card-status")).toHaveText("Inativo");
    await page.getByTestId("catalog-batch-retry").click();
    await expect(page.getByTestId("catalog-batch-result")).toHaveText(`Nenhum produto desativado. Boné cards ${tag}: produto não encontrado`);
    await visual(page, info, "catalogo-lote-falha-parcial");

    // Exclusão pelo menu secundário: cancelar devolve o foco ao botão do menu.
    const menuB = card(page, b).getByTestId("catalog-card-menu");
    await menuB.click();
    await page.getByRole("menuitem", { name: "Excluir produto" }).click();
    const dialog = page.getByTestId("catalog-delete-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(longName);
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toBeHidden();
    await expect(menuB).toBeFocused();
    await menuB.click();
    await page.getByRole("menuitem", { name: "Excluir produto" }).click();
    await page.getByTestId("catalog-delete-confirm").click();
    await expect(page.getByTestId("catalog-notice")).toHaveText(`"${longName}" foi excluído.`);
    await expect(card(page, b)).toHaveCount(0);
    expect((await query("select count(*)::int as n from public.products where id=$1", [b])).rows[0].n).toBe(0);

    // A ação principal leva à seção de estoque da Shopee.
    await card(page, a).getByTestId("catalog-card-primary").click();
    await expect(page).toHaveURL(/\/painel\/canais#estoque-shopee$/);
    await expect(page.locator("#estoque-shopee")).toBeVisible();

    // Sem permissão: a tela não mostra o catálogo e o servidor recusa o lote.
    await query("update public.products set status='active' where id=$1", [a]);
    const emails = JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<string, string>;
    await page.context().clearCookies();
    await login(page, emails.OPERATOR);
    await page.goto("/painel/produtos");
    await expect(page.getByText("Sua função não tem acesso à visualização de produtos.", { exact: true })).toBeVisible();
    await expect(page.getByTestId("catalog-grid")).toHaveCount(0);
    const replay = await replayAction(page, request);
    expect(replay.status()).toBeLessThan(500);
    expect(await replay.text()).toContain("permiss");
    expect((await query("select status from public.products where id=$1", [a])).rows[0].status).toBe("active");

    await query("update public.sales_channel_connections set status='disconnected' where id=$1", [connectionId]);
    expect(errors).toEqual([]);
  });
});
