import { expect, test, type Page } from "@playwright/test";

import {
  actionRequest,
  login,
  openMoreDetails,
  otherSlug,
  query,
  slug,
  tenantId,
  unique,
  watchErrors,
} from "./local-commerce";

/**
 * JON-272 parte B — "Duplicar produto". A cópia nasce inativa ("<nome> (cópia)") com descrição, categoria, preço, custo, medidas,
 * opções e variações; estoque 0; sem SKU, código de barras, vínculos com anúncios, números de série nem fotos.
 * Mesma permissão de criar produto; produto de outra loja não é lido. Supabase local descartável, dados sintéticos.
 */
test.describe("duplicar produto (JON-272 B)", () => {
  test.skip(
    process.env.E2E_ISOLATED_SUPABASE !== "1",
    "Only disposable loopback services.",
  );

  /** `withPhoto`: linha de foto sintética (o arquivo não existe no Storage, então a tela dá 400 em /_next/image: só quem prova "foto não é copiada" liga isso e limpa no fim). */
  async function seedSimple(tid: string, tag: string, withPhoto = false) {
    const category = (
      await query(
        "insert into public.categories(tenant_id,name,slug) values($1,$2,$3) returning id",
        [tid, "Categoria " + tag, "cat-" + tag],
      )
    ).rows[0].id as string;
    const id = (
      await query(
        "insert into public.products(tenant_id,name,slug,description,price,promotional_price,sku,barcode,weight,height,width,length,category_id,status) values($1,$2,$3,'Descrição original',100,90,$4,$5,0.4,2,30,40,$6,'active') returning id",
        [
          tid,
          "Origem " + tag,
          "origem-" + tag,
          "SKU-" + tag,
          "79" + String(Date.now()).slice(-10),
          category,
        ],
      )
    ).rows[0].id as string;
    await query(
      "insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity,low_stock_threshold,average_cost_cents) values($1,$2,null,12,3,4000)",
      [tid, id],
    );
    if (withPhoto)
      await query(
        "insert into public.product_images(tenant_id,product_id,storage_path,sort_order) values($1,$2,$3,0)",
        [tid, id, `${tid}/${id}/foto-${tag}.png`],
      );
    await query(
      "insert into public.product_serials(tenant_id,product_id,serial,serial_norm) values($1,$2,$3,$4)",
      [tid, id, "SN-" + tag, "sn-" + tag],
    );
    await query(
      "insert into public.sales_channel_listing_links(tenant_id,channel,external_account_id,external_item_id,product_id) values($1,'mercadolivre',$2,$3,$4)",
      [tid, "acc-" + tag, "MLB" + tag, id],
    );
    return { id, category, name: "Origem " + tag, tag };
  }

  async function seedWithVariants(tid: string, tag: string) {
    const id = (
      await query(
        "insert into public.products(tenant_id,name,slug,description,price,status) values($1,$2,$3,'Com variações',50,'active') returning id",
        [tid, "Variada " + tag, "variada-" + tag],
      )
    ).rows[0].id as string;
    const option = async (name: string, position: number, values: string[]) => {
      const optionId = (
        await query(
          "insert into public.product_options(tenant_id,product_id,name,position) values($1,$2,$3,$4) returning id",
          [tid, id, name, position],
        )
      ).rows[0].id as string;
      const ids: string[] = [];
      for (const [index, value] of values.entries())
        ids.push(
          (
            await query(
              "insert into public.product_option_values(tenant_id,product_option_id,value,position) values($1,$2,$3,$4) returning id",
              [tid, optionId, value, index],
            )
          ).rows[0].id as string,
        );
      return ids;
    };
    const cor = await option("Cor", 0, ["Azul", "Preto"]);
    const tam = await option("Tamanho", 1, ["P", "M"]);
    const combos: {
      values: string[];
      price: number;
      promo: number | null;
      active: boolean;
      stock: number;
      cost: number | null;
      sku: string | null;
      barcode: string | null;
    }[] = [
      {
        values: [cor[0]!, tam[0]!],
        price: 50,
        promo: null,
        active: true,
        stock: 5,
        cost: 2000,
        sku: "V1-" + tag,
        barcode: "78" + String(Date.now()).slice(-9) + "1",
      },
      {
        values: [cor[0]!, tam[1]!],
        price: 55,
        promo: 49,
        active: true,
        stock: 6,
        cost: 2100,
        sku: "V2-" + tag,
        barcode: null,
      },
      {
        values: [cor[1]!, tam[0]!],
        price: 50,
        promo: null,
        active: false,
        stock: 7,
        cost: null,
        sku: null,
        barcode: null,
      },
      {
        values: [cor[1]!, tam[1]!],
        price: 60,
        promo: null,
        active: true,
        stock: 8,
        cost: 2500,
        sku: null,
        barcode: null,
      },
    ];
    for (const combo of combos) {
      const variantId = (
        await query(
          "insert into public.product_variants(tenant_id,product_id,price,promotional_price,is_active,option_value_ids,sku,barcode) values($1,$2,$3,$4,$5,(select array_agg(v order by v) from unnest($6::uuid[]) v),$7,$8) returning id",
          [
            tid,
            id,
            combo.price,
            combo.promo,
            combo.active,
            combo.values,
            combo.sku,
            combo.barcode,
          ],
        )
      ).rows[0].id as string;
      await query(
        "insert into public.product_inventory(tenant_id,product_id,variant_id,stock_quantity,low_stock_threshold,average_cost_cents) values($1,$2,$3,$4,2,$5)",
        [tid, id, variantId, combo.stock, combo.cost],
      );
    }
    return { id, name: "Variada " + tag, tag };
  }

  async function copiesOf(tid: string, name: string) {
    return (
      await query(
        "select id, name, status from public.products where tenant_id=$1 and name like $2 order by created_at",
        [tid, name + " (cópia%"],
      )
    ).rows as { id: string; name: string; status: string }[];
  }

  const card = (page: Page, id: string) =>
    page.locator(`[data-testid="catalog-card"][data-product-id="${id}"]`);

  test("pela lista: leva o que deve, deixa o que não deve; depois edita e ativa", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors = watchErrors(page);
    await login(page);
    const tid = await tenantId();
    const src = await seedSimple(tid, unique(), true);
    try {
      await page.goto("/painel/produtos");
      const main = page.getByRole("main");
      await card(page, src.id).getByTestId("catalog-card-menu").click();
      await page
        .locator('[data-testid="catalog-card-menu-list"]')
        .getByTestId("catalog-card-duplicate")
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/painel/produtos/[a-f0-9-]+/editar\\?copia=${src.id}$`),
      );
      const copyId = new URL(page.url()).pathname.split("/")[3]!;
      await expect(main.getByTestId("product-copy-notice")).toContainText(
        `Cópia criada a partir de “${src.name}”`,
      );
      await expect(main.getByTestId("product-copy-notice")).toContainText(
        "inativa",
      );
      await expect(main.getByTestId("product-copy-notice")).toContainText(
        "As fotos não são copiadas",
      );

      const copy = (
        await query(
          "select name, status, description, price::float8 price, promotional_price::float8 promo, sku, barcode, main_image, category_id, weight::float8 weight, height::float8 height, width::float8 width, length::float8 length from public.products where id=$1",
          [copyId],
        )
      ).rows[0];
      expect(copy).toMatchObject({
        name: src.name + " (cópia)",
        status: "inactive",
        description: "Descrição original",
        price: 100,
        promo: 90,
        sku: null,
        barcode: null,
        main_image: null,
        category_id: src.category,
        weight: 0.4,
        height: 2,
        width: 30,
        length: 40,
      });
      const stock = (
        await query(
          "select stock_quantity, low_stock_threshold, average_cost_cents::int cost, variant_id from public.product_inventory where product_id=$1",
          [copyId],
        )
      ).rows;
      expect(stock).toEqual([
        {
          stock_quantity: 0,
          low_stock_threshold: 3,
          cost: 4000,
          variant_id: null,
        },
      ]);
      expect(
        (
          await query(
            "select count(*)::int n from public.product_images where product_id=$1",
            [copyId],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await query(
            "select count(*)::int n from public.product_serials where product_id=$1",
            [copyId],
          )
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await query(
            "select count(*)::int n from public.sales_channel_listing_links where product_id=$1",
            [copyId],
          )
        ).rows[0].n,
      ).toBe(0);
      // A origem não muda.
      expect(
        (
          await query(
            "select p.sku, p.status, p.main_image is not null has_image, (select stock_quantity from public.product_inventory where product_id=p.id) stock, (select count(*)::int from public.product_serials where product_id=p.id) serials, (select count(*)::int from public.sales_channel_listing_links where product_id=p.id) links from public.products p where p.id=$1",
            [src.id],
          )
        ).rows[0],
      ).toMatchObject({
        sku: "SKU-" + src.tag,
        status: "active",
        stock: 12,
        serials: 1,
        links: 1,
      });

      // Editar e publicar: nome, estoque e SKU próprios; ativar pela lista; aparece na vitrine.
      const newName = "Cópia ajustada " + src.tag;
      await page.getByLabel("Nome do produto", { exact: true }).fill(newName);
      await page.getByLabel("Quantidade em estoque", { exact: true }).fill("5");
      await page
        .getByLabel("SKU (opcional)", { exact: true })
        .fill("NOVO-" + src.tag);
      await main
        .getByRole("button", { name: "Salvar alterações", exact: true })
        .click();
      await expect(page).toHaveURL(/\/painel\/produtos$/);
      await expect
        .poll(
          async () =>
            (
              await query("select name from public.products where id=$1", [
                copyId,
              ])
            ).rows[0].name,
        )
        .toBe(newName);
      await card(page, copyId).getByTestId("catalog-card-menu").click();
      await page
        .locator('[data-testid="catalog-card-menu-list"]')
        .getByRole("menuitem", { name: "Ativar", exact: true })
        .click();
      await expect(
        card(page, copyId).getByTestId("catalog-card-status"),
      ).toHaveText("Ativo");
      // O cartão já mostra "Ativo" no clique (atualização otimista do JON-266 D) e a gravação chega logo depois: o banco é lido
      // até virar "active" (10 s), em vez de uma leitura única no instante em que o texto aparece.
      const readPublished = async () =>
        (
          await query(
            "select p.slug, p.status, p.sku, (select stock_quantity from public.product_inventory where product_id=p.id) stock from public.products p where p.id=$1",
            [copyId],
          )
        ).rows[0];
      await expect.poll(async () => (await readPublished()).status, { timeout: 10_000 }).toBe("active");
      const published = await readPublished();
      expect(published).toMatchObject({
        status: "active",
        sku: "NOVO-" + src.tag,
        stock: 5,
      });
      await page.goto(`/loja/${slug}/produto/${published.slug}`);
      await expect(
        page
          .getByRole("main")
          .getByRole("heading", { level: 1, name: newName }),
      ).toBeVisible();
      // Único ruído aceito: a foto sintética da origem (arquivo inexistente no Storage) dá 400 em /_next/image.
      expect(
        errors.filter((message) => !/_next\/image|status of 400/.test(message)),
      ).toEqual([]);
    } finally {
      await query("delete from public.product_images where product_id=$1", [
        src.id,
      ]);
    }
  });

  test("pelo detalhe, com opções e variações; toque duplo cria uma cópia só e a segunda vira (cópia 2)", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors = watchErrors(page);
    await login(page);
    const tid = await tenantId();
    const src = await seedWithVariants(tid, unique());
    await page.goto(`/painel/produtos/${src.id}/editar`);
    const main = page.getByRole("main");
    await main.getByTestId("duplicate-product").dblclick();
    await expect(page).toHaveURL(
      new RegExp(`/painel/produtos/[a-f0-9-]+/editar\\?copia=${src.id}$`),
    );
    await expect
      .poll(async () => (await copiesOf(tid, src.name)).length)
      .toBe(1);
    const [copy] = await copiesOf(tid, src.name);
    expect(copy).toMatchObject({
      name: src.name + " (cópia)",
      status: "inactive",
    });

    const options = (
      await query(
        "select o.name, o.position, array_agg(v.value order by v.position) values from public.product_options o join public.product_option_values v on v.product_option_id=o.id where o.product_id=$1 group by o.id order by o.position",
        [copy!.id],
      )
    ).rows;
    expect(options).toEqual([
      { name: "Cor", position: 0, values: ["Azul", "Preto"] },
      { name: "Tamanho", position: 1, values: ["P", "M"] },
    ]);
    // Variações com os rótulos (valores de opção) da origem, preço, promocional e ativa; sem SKU nem código de barras; estoque 0 com o custo.
    const rows = async (productId: string) =>
      (
        await query(
          `select (select string_agg(v.value, ' / ' order by o.position) from public.product_option_values v join public.product_options o on o.id=v.product_option_id where v.id = any(pv.option_value_ids)) label,
                  pv.price::float8 price, pv.promotional_price::float8 promo, pv.is_active, pv.sku, pv.barcode, i.stock_quantity, i.low_stock_threshold, i.average_cost_cents::int cost
             from public.product_variants pv left join public.product_inventory i on i.variant_id = pv.id where pv.product_id=$1 order by 1`,
          [productId],
        )
      ).rows;
    const original = await rows(src.id);
    const copied = await rows(copy!.id);
    expect(copied).toHaveLength(4);
    expect(
      copied.map((r) => ({
        label: r.label,
        price: r.price,
        promo: r.promo,
        is_active: r.is_active,
        sku: r.sku,
        barcode: r.barcode,
        stock_quantity: r.stock_quantity,
        low_stock_threshold: r.low_stock_threshold,
        cost: r.cost,
      })),
    ).toEqual(
      original.map((r) => ({
        label: r.label,
        price: r.price,
        promo: r.promo,
        is_active: r.is_active,
        sku: null,
        barcode: null,
        stock_quantity: 0,
        low_stock_threshold: 2,
        cost: r.cost,
      })),
    );
    // Sem linha de estoque "do produto" ao lado das variações, e as variações da origem continuam como estavam.
    expect(
      (
        await query(
          "select count(*)::int n from public.product_inventory where product_id=$1 and variant_id is null",
          [copy!.id],
        )
      ).rows[0].n,
    ).toBe(0);
    expect(original.map((r) => r.stock_quantity)).toEqual(
      expect.arrayContaining([5, 6, 7, 8]),
    );
    expect(original.filter((r) => r.sku !== null)).toHaveLength(2);

    // A cópia também se duplica a partir da origem: nome livre seguinte.
    await page.goto(`/painel/produtos/${src.id}/editar`);
    await main.getByTestId("duplicate-product").click();
    await expect(page).toHaveURL(new RegExp(`/editar\\?copia=${src.id}$`));
    await expect
      .poll(async () => (await copiesOf(tid, src.name)).map((c) => c.name))
      .toEqual([src.name + " (cópia)", src.name + " (cópia 2)"]);
    expect(errors).toEqual([]);
  });

  test("sem permissão de criar produto e com produto de outra loja: o servidor recusa e nada é criado", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errors = watchErrors(page);
    const emails = JSON.parse(process.env.E2E_ROLE_EMAILS!) as Record<
      string,
      string
    >;
    await login(page);
    const tid = await tenantId();
    const otherTid = (
      await query("select id from public.tenants where slug=$1", [otherSlug])
    ).rows[0].id as string;
    const mine = await seedSimple(tid, unique());
    const theirs = await seedSimple(otherTid, unique());
    const count = async (tenant: string) =>
      (
        await query(
          "select count(*)::int n from public.products where tenant_id=$1",
          [tenant],
        )
      ).rows[0].n as number;

    // Captura a chamada real da ação (do dono) para repeti-la como outra pessoa.
    await page.goto(`/painel/produtos/${mine.id}/editar`);
    const captured = actionRequest(page);
    await page.getByRole("main").getByTestId("duplicate-product").click();
    const request = await captured;
    await expect(page).toHaveURL(/\/editar\?copia=/);
    const headers = request.headers();
    const body = request.postDataBuffer()!.toString("utf8");
    expect(body).toContain(mine.id);
    const replay = (data: string) =>
      page
        .context()
        .request.post(request.url(), {
          headers: {
            "next-action": headers["next-action"]!,
            "content-type": headers["content-type"]!,
            origin: "http://127.0.0.1:3100",
          },
          data: Buffer.from(data),
          maxRedirects: 0,
        });

    // Outra loja: o dono da loja principal manda o id de um produto da outra loja.
    const beforeMine = await count(tid);
    const beforeTheirs = await count(otherTid);
    const foreign = await replay(body.replace(mine.id, theirs.id));
    expect(foreign.status()).toBeLessThan(500);
    expect(await foreign.text()).toContain("Produto não encontrado");
    expect(await count(tid)).toBe(beforeMine);
    expect(await count(otherTid)).toBe(beforeTheirs);

    // Quem não pode criar produto (operador e suporte): na tela não há botão e o servidor recusa.
    for (const role of ["OPERATOR", "SUPPORT"] as const) {
      await page.context().clearCookies();
      await login(page, emails[role]);
      await page.goto("/painel/produtos");
      await expect(
        page.getByRole("main").getByTestId("catalog-card-duplicate"),
      ).toHaveCount(0);
      await page.goto(`/painel/produtos/${mine.id}/editar`);
      await expect(
        page.getByRole("main").getByTestId("duplicate-product"),
      ).toHaveCount(0);
      const denied = await replay(body);
      expect(denied.status()).toBeLessThan(500);
      expect(await denied.text()).toContain("permiss");
      expect(await count(tid)).toBe(beforeMine);
    }
    expect(errors.filter((message) => !/403|permiss/i.test(message))).toEqual(
      [],
    );
  });
});
