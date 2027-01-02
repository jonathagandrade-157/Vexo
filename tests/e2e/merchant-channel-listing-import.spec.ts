import { expect, test } from "@playwright/test";

import { login, query, slug, tenantId, unique, visual, watchErrors } from "./local-commerce";

/**
 * JON-177 no navegador, contra o Supabase local descartável. Catálogo é
 * injetado como a leitura da API grava (sales_channel_upsert_listings) e a
 * publicação usa a mesma função do botão (sales_channel_import_listing,
 * como o dono), com o rascunho que o mapeador da Shopee/TikTok produz:
 * nada é lido nem escrito nos canais.
 *
 * Roteiro: anúncio sem venda anterior publicado; cliente abre, escolhe M e
 * adiciona ao carrinho certo; repetir o evento e vincular o TikTok mantém
 * uma página, o preço da loja e o mesmo saldo; tamanho G; o botão de prévia
 * sem credenciais do canal falha com mensagem clara, sem gravar nada.
 */

function listing(item: string, variation: string, size: string, sku: string, stock: number, status: string, title: string) {
  return {
    external_item_id: item,
    external_variation_id: variation,
    title,
    item_sku: null,
    variation_sku: sku,
    variation_label: "Tamanho: " + size,
    item_status: status,
    variation_status: null,
    channel_stock: stock,
    gtin: null,
    external_updated_at: new Date().toISOString(),
  };
}

function draft(title: string, variations: [string, string, string, number][]) {
  return {
    title,
    description: "Malha de algodão penteado.",
    images: [],
    variations: variations.map(([id, size, sku, price]) => ({ external_variation_id: id, sku, price, options: [{ name: "Tamanho", value: size }] })),
  };
}

test.describe("Anúncios dos canais na loja", () => {
  test.skip(process.env.E2E_ISOLATED_SUPABASE !== "1", "Only disposable loopback services.");

  test("publica sem venda anterior, cliente compra M; segundo canal mantém uma página e o mesmo saldo", async ({ page, browser }, info) => {
    test.setTimeout(180000);
    const errors = watchErrors(page);
    const tid = await tenantId();
    const owner = (await query("select user_id from public.tenant_members m join public.roles r on r.id = m.role_id where m.tenant_id = $1 and r.key = 'OWNER'", [tid])).rows[0]
      .user_id as string;
    const tag = unique();
    const title = "Camiseta Canal " + tag;
    const item = String(Date.now()).slice(-9);
    const ttItem = "1729" + String(Date.now()).slice(-12);

    const connect = async (channel: string, account: string) =>
      (
        await query(
          "select public.sales_channel_connect($1,$2,$3,'Loja E2E','BR','access-local','refresh-local',now()+interval '4 hours',now()+interval '30 days') as id",
          [tid, channel, account],
        )
      ).rows[0].id as string;
    const shopee = await connect("shopee", "E2E-SHP-IMP-" + tag);
    const tiktok = await connect("tiktokshop", "E2E-TTS-IMP-" + tag);
    await query("select public.sales_channel_upsert_listings($1,$2::jsonb)", [
      shopee,
      JSON.stringify([listing(item, "31", "M", `CAM-M-${tag}`, 6, "NORMAL", title), listing(item, "32", "G", `CAM-G-${tag}`, 2, "NORMAL", title)]),
    ]);

    await login(page);

    // 1. Anúncio sem vínculo: o botão abre a prévia; sem credenciais do canal, erro claro e nada gravado.
    await page.goto("/painel/canais/anuncios?channel=shopee&q=" + encodeURIComponent(tag));
    const rows = page.getByTestId("channel-listing");
    await expect(rows).toHaveCount(2);
    await rows.first().getByTestId("listing-import-open").click();
    await expect(rows.first().getByRole("alert")).toContainText(/Não foi possível ler o anúncio|Reconecte o canal/);
    expect(Number((await query("select count(*) from public.products where tenant_id=$1 and name=$2", [tid, title])).rows[0].count)).toBe(0);

    // 2. Publicação (mesma função do botão, como o dono).
    const imported = (
      await query(
        "select public.sales_channel_import_listing($1,$2,$3,$4::jsonb) as r",
        [tid, shopee, item, JSON.stringify(draft(title, [["31", "M", `CAM-M-${tag}`, 89.9], ["32", "G", `CAM-G-${tag}`, 99.9]]))],
        owner,
      )
    ).rows[0].r;
    expect(imported.action).toBe("create");
    // Repetir o evento não cria outra página.
    const again = (
      await query(
        "select public.sales_channel_import_listing($1,$2,$3,$4::jsonb) as r",
        [tid, shopee, item, JSON.stringify(draft(title, [["31", "M", `CAM-M-${tag}`, 89.9], ["32", "G", `CAM-G-${tag}`, 99.9]]))],
        owner,
      )
    ).rows[0].r;
    expect(again.action).toBe("already");

    await page.reload();
    const publication = page.getByTestId("store-publication");
    const importRow = publication.getByTestId("listing-import-row").filter({ hasText: title });
    await expect(importRow).toContainText("Publicado na loja");
    await expect(rows.first()).toContainText(`Vinculado a ${title}`);
    await visual(page, info, "anuncio-publicado-na-loja");
    const storeHref = await importRow.getByRole("link", { name: /Ver na minha loja/ }).getAttribute("href");
    expect(storeHref).toBe(`/loja/${slug}/produto/${imported.product_slug}`);

    // 3. Cliente (outra sessão, sem login) escolhe M e adiciona ao carrinho certo.
    const buyer = await browser.newContext();
    const shop = await buyer.newPage();
    await shop.goto(storeHref!);
    await expect(shop.getByRole("heading", { name: title })).toBeVisible();
    await expect(shop.getByText("Malha de algodão penteado.")).toBeVisible();
    await shop.getByRole("button", { name: "M", exact: true }).click();
    await expect(shop.getByText(/89,90/).first()).toBeVisible();
    await shop.getByRole("button", { name: /adicionar ao carrinho/i }).click();
    await expect(shop.getByRole("status").filter({ hasText: /adicionado ao carrinho/i })).toBeVisible();
    // Tamanho G: preço próprio.
    await shop.getByRole("button", { name: "G", exact: true }).click();
    await expect(shop.getByText(/99,90/).first()).toBeVisible();
    await shop.goto(`/loja/${slug}/carrinho`);
    await expect(shop.getByText(title).first()).toBeVisible();
    await expect(shop.getByText("M", { exact: true })).toBeVisible();
    await expect(shop.getByText("G", { exact: true })).toHaveCount(0);
    await expect(shop.getByText("R$ 89,90").first()).toBeVisible();
    await visual(shop, info, "carrinho-tamanho-m");
    await buyer.close();

    // 4. TikTok com os mesmos SKUs e preço maior: vincula ao mesmo produto, preço e saldo da loja ficam.
    await query("select public.sales_channel_upsert_listings($1,$2::jsonb)", [
      tiktok,
      JSON.stringify([listing(ttItem, "41", "M", `CAM-M-${tag}`, 50, "ACTIVATE", title), listing(ttItem, "42", "G", `CAM-G-${tag}`, 50, "ACTIVATE", title)]),
    ]);
    const linked = (
      await query(
        "select public.sales_channel_import_listing($1,$2,$3,$4::jsonb) as r",
        [tid, tiktok, ttItem, JSON.stringify(draft(title, [["41", "M", `CAM-M-${tag}`, 130], ["42", "G", `CAM-G-${tag}`, 140]]))],
        owner,
      )
    ).rows[0].r;
    expect(linked).toMatchObject({ action: "link", product_id: imported.product_id });
    expect(Number((await query("select count(*) from public.products where tenant_id=$1 and name=$2", [tid, title])).rows[0].count)).toBe(1);
    const stock = (
      await query(
        `select ov.value, v.price::text as price, i.stock_quantity from public.product_variants v
           join public.product_option_values ov on ov.id = v.option_value_ids[1]
           join public.product_inventory i on i.variant_id = v.id where v.product_id = $1 order by ov.value desc`,
        [imported.product_id],
      )
    ).rows;
    expect(stock).toEqual([
      { value: "M", price: "89.90", stock_quantity: 6 },
      { value: "G", price: "99.90", stock_quantity: 2 },
    ]);

    await page.goto("/painel/canais/anuncios?channel=tiktokshop&q=" + encodeURIComponent(tag));
    await expect(page.getByTestId("store-publication").getByTestId("listing-import-row").filter({ hasText: title })).toContainText(
      "Vinculado a produto da loja",
    );
    await expect(page.getByTestId("channel-listing").first()).toContainText(`Vinculado a ${title}`);
    await visual(page, info, "tiktok-vinculado-mesma-pagina");

    // 5. Isolamento: a outra loja não enxerga o produto.
    const otherSlug = process.env.E2E_OTHER_STOREFRONT_SLUG!;
    await page.goto(`/loja/${otherSlug}/produto/${imported.product_slug}`);
    await expect(page.getByRole("heading", { name: "Produto não encontrado" })).toBeVisible();
    await expect(page.getByText(title)).toHaveCount(0);

    expect(errors).toEqual([]);
  });
});
