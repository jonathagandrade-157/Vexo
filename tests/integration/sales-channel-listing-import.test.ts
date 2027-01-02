/**
 * Anúncios dos canais na loja VEXO (migration 20261222240000, JON-177):
 * - importar cria um produto com variações, preço inicial e saldo lido do canal;
 * - repetir o evento ou importar o mesmo produto de outro canal mantém uma
 *   página e o mesmo saldo, sem tocar no preço da loja;
 * - correspondência ambígua ou dados faltando vão para revisão;
 * - pausar o anúncio só tira da vitrine sem outro anúncio ativo nem decisão
 *   do lojista;
 * - adesão aos anúncios novos por loja e canal; isolamento entre lojas.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

interface Store {
  tenantId: string;
  ownerId: string;
}
interface Conn {
  store: Store;
  connectionId: string;
  channel: string;
  account: string;
}

interface Plan {
  action: string;
  reason?: string;
  product_id?: string;
  product_slug?: string;
  variations: { external_variation_id: string; target_variant?: string | null }[];
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Anúncios dos canais na loja VEXO", { timeout: 60_000 }, () => {
  let fx: Fixtures;

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    await pool.end();
  });

  async function newStore(label: string): Promise<Store> {
    const tag = `${label}-${runId}-${randomUUID().slice(0, 6)}`;
    return withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-${tag}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by) values ($1, $2, $3) returning id", [
        `Loja ${label}`,
        `loja-${tag}`,
        owner.rows[0]!.id,
      ]);
      const tenantId = tenant.rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3)", [tenantId, owner.rows[0]!.id, fx.roleIds.OWNER]);
      await giveUnlimitedPlan(c, [tenantId]);
      return { tenantId, ownerId: owner.rows[0]!.id };
    });
  }

  async function connect(store: Store, channel: string): Promise<Conn> {
    const account = `${channel}-${runId}-${randomUUID().slice(0, 6)}`;
    const { rows } = await asActor(
      { role: "service_role" },
      (c) =>
        c.query<{ id: string }>(
          "select public.sales_channel_connect($1, $2, $3, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id",
          [store.tenantId, channel, account],
        ),
      { commit: true },
    );
    return { store, connectionId: rows[0]!.id, channel, account };
  }

  type ListingRow = { item: string; variation: string; title: string; sku?: string | null; label?: string | null; status?: string; stock?: number | null };
  async function upsertListings(conn: Conn, rows: ListingRow[]) {
    await asActor(
      { role: "service_role" },
      (c) =>
        c.query("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
          conn.connectionId,
          JSON.stringify(
            rows.map((r) => ({
              external_item_id: r.item,
              external_variation_id: r.variation,
              title: r.title,
              variation_sku: r.sku ?? null,
              variation_label: r.label ?? null,
              item_status: r.status ?? "NORMAL",
              channel_stock: r.stock ?? null,
            })),
          ),
        ]),
      { commit: true },
    );
  }

  /** Camiseta M/G no canal, com os SKUs dados. */
  async function shirt(conn: Conn, item: string, skus: [string, string], stocks: [number, number], status = "NORMAL") {
    await upsertListings(conn, [
      { item, variation: "1", title: "Camiseta Básica", sku: skus[0], label: "Tamanho: M", stock: stocks[0], status },
      { item, variation: "2", title: "Camiseta Básica", sku: skus[1], label: "Tamanho: G", stock: stocks[1], status },
    ]);
  }

  function shirtDraft(skus: [string, string], prices: [number, number], title = "Camiseta Básica") {
    return {
      title,
      description: "Algodão 100%.",
      variations: [
        { external_variation_id: "1", sku: skus[0], price: prices[0], options: [{ name: "Tamanho", value: "M" }] },
        { external_variation_id: "2", sku: skus[1], price: prices[1], options: [{ name: "Tamanho", value: "G" }] },
      ],
    };
  }

  const preview = (conn: Conn, item: string, draft: unknown, userId = conn.store.ownerId) =>
    asActor({ role: "authenticated", userId }, (c) =>
      c.query<{ r: Plan }>("select public.sales_channel_preview_listing_import($1, $2, $3, $4::jsonb) as r", [
        conn.store.tenantId,
        conn.connectionId,
        item,
        JSON.stringify(draft),
      ]),
    ).then((r) => r.rows[0]!.r);

  const importListing = (conn: Conn, item: string, draft: unknown, userId = conn.store.ownerId) =>
    asActor(
      { role: "authenticated", userId },
      (c) =>
        c.query<{ r: Plan }>("select public.sales_channel_import_listing($1, $2, $3, $4::jsonb) as r", [
          conn.store.tenantId,
          conn.connectionId,
          item,
          JSON.stringify(draft),
        ]),
      { commit: true },
    ).then((r) => r.rows[0]!.r);

  async function productState(productId: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ name: string; slug: string; status: string; price: string; variants: { value: string; price: string; stock: number }[] }>(
        `select p.name, p.slug, p.status, p.price::text as price,
                coalesce((select jsonb_agg(jsonb_build_object('value', ov.value, 'price', v.price::text, 'stock', i.stock_quantity) order by ov.value desc)
                  from public.product_variants v
                  join public.product_option_values ov on ov.id = v.option_value_ids[1]
                  join public.product_inventory i on i.variant_id = v.id
                 where v.product_id = p.id), '[]'::jsonb) as variants
           from public.products p where p.id = $1`,
        [productId],
      ),
    );
    return rows[0]!;
  }

  async function countProducts(tenantId: string) {
    const { rows } = await withSuperuser((c) => c.query<{ n: string }>("select count(*) as n from public.products where tenant_id = $1", [tenantId]));
    return Number(rows[0]!.n);
  }

  it("publica anúncio sem venda anterior: produto com M e G, preço inicial e saldo do canal", async () => {
    const store = await newStore("create");
    const shopee = await connect(store, "shopee");
    await shirt(shopee, "500", ["CAM-M", "CAM-G"], [10, 4]);
    const draft = shirtDraft(["CAM-M", "CAM-G"], [89.9, 99.9]);

    const plan = await preview(shopee, "500", draft);
    expect(plan.action).toBe("create");
    expect(await countProducts(store.tenantId)).toBe(0); // prévia não grava

    const done = await importListing(shopee, "500", draft);
    expect(done.action).toBe("create");
    expect(done.product_slug).toBe("camiseta-basica");
    const product = await productState(done.product_id!);
    expect(product).toMatchObject({ name: "Camiseta Básica", status: "active", price: "89.90" });
    expect(product.variants).toEqual([
      { value: "M", price: "89.90", stock: 10 },
      { value: "G", price: "99.90", stock: 4 },
    ]);

    // A vitrine pública enxerga o produto ativo.
    const { rows } = await asActor({ role: "anon" }, (c) =>
      c.query<{ id: string }>("select id from public.products where tenant_id = $1 and slug = 'camiseta-basica'", [store.tenantId]),
    );
    expect(rows).toHaveLength(1);

    // Repetir o evento: nada novo.
    expect((await importListing(shopee, "500", draft)).action).toBe("already");
    expect(await countProducts(store.tenantId)).toBe(1);
    const { rows: imports } = await withSuperuser((c) =>
      c.query<{ status: string }>("select status from public.sales_channel_listing_imports where connection_id = $1", [shopee.connectionId]),
    );
    expect(imports).toEqual([{ status: "imported" }]);
  });

  it("vincular o segundo canal mantém uma página, o preço da loja e o mesmo saldo", async () => {
    const store = await newStore("second");
    const shopee = await connect(store, "shopee");
    const tiktok = await connect(store, "tiktokshop");
    await shirt(shopee, "600", ["TSH-M", "TSH-G"], [6, 3]);
    const first = await importListing(shopee, "600", shirtDraft(["TSH-M", "TSH-G"], [80, 90]));

    // TikTok com os mesmos SKUs, preço e estoque diferentes no canal.
    await shirt(tiktok, "1729000000000000001", ["TSH-M", "TSH-G"], [99, 99], "ACTIVATE");
    const plan = await preview(tiktok, "1729000000000000001", shirtDraft(["TSH-M", "TSH-G"], [120, 130]));
    expect(plan).toMatchObject({ action: "link", product_id: first.product_id });
    expect((await importListing(tiktok, "1729000000000000001", shirtDraft(["TSH-M", "TSH-G"], [120, 130]))).action).toBe("link");

    expect(await countProducts(store.tenantId)).toBe(1);
    expect((await productState(first.product_id!)).variants).toEqual([
      { value: "M", price: "80.00", stock: 6 },
      { value: "G", price: "90.00", stock: 3 },
    ]);
    const { rows } = await withSuperuser((c) =>
      c.query<{ channel: string; n: string }>(
        "select channel, count(*) as n from public.sales_channel_listing_links where product_id = $1 group by channel order by channel",
        [first.product_id],
      ),
    );
    expect(rows).toEqual([
      { channel: "shopee", n: "2" },
      { channel: "tiktokshop", n: "2" },
    ]);
  });

  it("correspondência ambígua ou dados faltando vão para revisão, sem criar produto", async () => {
    const store = await newStore("review");
    const shopee = await connect(store, "shopee");

    await shirt(shopee, "701", ["A-M", "A-G"], [1, 1]);
    expect(await preview(shopee, "701", shirtDraft(["A-M", "A-G"], [0, 50]))).toMatchObject({ action: "review", reason: "missing_price" });

    const noOptions = shirtDraft(["A-M", "A-G"], [50, 50]);
    noOptions.variations[1]!.options = [];
    expect(await preview(shopee, "701", noOptions)).toMatchObject({ action: "review", reason: "missing_variation_data" });

    // Produto com o mesmo nome, sem SKU em comum.
    await importListing(shopee, "701", shirtDraft(["A-M", "A-G"], [50, 50]));
    await shirt(shopee, "702", ["B-M", "B-G"], [1, 1]);
    const plan = await importListing(shopee, "702", shirtDraft(["B-M", "B-G"], [50, 50]));
    expect(plan).toMatchObject({ action: "review", reason: "same_name_exists" });

    // SKUs espalhados em dois produtos.
    await shirt(shopee, "703", ["A-M", "B-X"], [1, 1]);
    await upsertListings(shopee, [{ item: "704", variation: "", title: "Meia", sku: "B-X", stock: 1 }]);
    await importListing(shopee, "704", { title: "Meia", variations: [{ external_variation_id: "", sku: "B-X", price: 10, options: [] }] });
    expect(await preview(shopee, "703", shirtDraft(["A-M", "B-X"], [50, 50], "Outra"))).toMatchObject({ action: "review", reason: "several_products" });

    expect(await countProducts(store.tenantId)).toBe(2);
    const { rows } = await withSuperuser((c) =>
      c.query<{ external_item_id: string; status: string; reason: string }>(
        "select external_item_id, status, reason from public.sales_channel_listing_imports where connection_id = $1 and status = 'review'",
        [shopee.connectionId],
      ),
    );
    expect(rows).toEqual([{ external_item_id: "702", status: "review", reason: "same_name_exists" }]);
  });

  it("pausar um anúncio preserva a publicação sustentada pelo outro canal ou pelo lojista", async () => {
    const store = await newStore("pause");
    const shopee = await connect(store, "shopee");
    const tiktok = await connect(store, "tiktokshop");
    await shirt(shopee, "800", ["P-M", "P-G"], [5, 5]);
    const { product_id: productId } = await importListing(shopee, "800", shirtDraft(["P-M", "P-G"], [60, 60]));
    await shirt(tiktok, "1729000000000000800", ["P-M", "P-G"], [5, 5], "ACTIVATE");
    await importListing(tiktok, "1729000000000000800", shirtDraft(["P-M", "P-G"], [60, 60]));

    await shirt(shopee, "800", ["P-M", "P-G"], [5, 5], "UNLIST");
    expect((await productState(productId!)).status).toBe("active"); // TikTok ainda vende

    await shirt(tiktok, "1729000000000000800", ["P-M", "P-G"], [5, 5], "SELLER_DEACTIVATED");
    expect((await productState(productId!)).status).toBe("inactive");

    await shirt(shopee, "800", ["P-M", "P-G"], [5, 5], "NORMAL");
    expect((await productState(productId!)).status).toBe("active");

    // Lojista decide manter publicado.
    const { rows } = await withSuperuser((c) =>
      c.query<{ id: string }>("select id from public.sales_channel_listing_imports where product_id = $1", [productId]),
    );
    for (const row of rows) {
      await asActor(
        { role: "authenticated", userId: store.ownerId },
        (c) => c.query("select public.sales_channel_set_import_follow($1, $2, false)", [store.tenantId, row.id]),
        { commit: true },
      );
    }
    await shirt(shopee, "800", ["P-M", "P-G"], [5, 5], "UNLIST");
    expect((await productState(productId!)).status).toBe("active");

    // Desativação do lojista não é desfeita pela volta do anúncio.
    await withSuperuser((c) => c.query("update public.products set status = 'inactive' where id = $1", [productId]));
    for (const row of rows) {
      await asActor(
        { role: "authenticated", userId: store.ownerId },
        (c) => c.query("select public.sales_channel_set_import_follow($1, $2, true)", [store.tenantId, row.id]),
        { commit: true },
      );
    }
    await shirt(shopee, "800", ["P-M", "P-G"], [5, 5], "NORMAL");
    expect((await productState(productId!)).status).toBe("inactive");
  });

  it("adesão aos anúncios novos: só os lidos depois de ligar, por loja e canal", async () => {
    const store = await newStore("auto");
    const shopee = await connect(store, "shopee");
    await shirt(shopee, "900", ["N-M", "N-G"], [2, 2]); // antigo

    const candidates = async () => {
      const { rows } = await asActor({ role: "service_role" }, (c) =>
        c.query<{ connection_id: string; external_item_id: string }>("select * from public.sales_channel_auto_import_candidates(50)"),
      );
      return rows.filter((r) => r.connection_id === shopee.connectionId).map((r) => r.external_item_id);
    };
    expect(await candidates()).toEqual([]);
    await expectCode(
      asActor({ role: "service_role" }, (c) =>
        c.query("select public.sales_channel_auto_import_listing($1, '900', $2::jsonb)", [shopee.connectionId, JSON.stringify(shirtDraft(["N-M", "N-G"], [1, 1]))]),
      ),
      "P0001",
    );

    await asActor(
      { role: "authenticated", userId: store.ownerId },
      (c) => c.query("select public.sales_channel_set_publish_new_listings($1, $2, true)", [store.tenantId, shopee.connectionId]),
      { commit: true },
    );
    expect(await candidates()).toEqual([]); // anúncio antigo fica de fora
    await upsertListings(shopee, [{ item: "901", variation: "", title: "Boné", sku: "BONE-1", stock: 7 }]);
    expect(await candidates()).toEqual(["901"]);

    const { rows } = await asActor(
      { role: "service_role" },
      (c) =>
        c.query<{ r: Plan }>("select public.sales_channel_auto_import_listing($1, '901', $2::jsonb) as r", [
          shopee.connectionId,
          JSON.stringify({ title: "Boné", variations: [{ external_variation_id: "", sku: "BONE-1", price: 39.9, options: [] }] }),
        ]),
      { commit: true },
    );
    expect(rows[0]!.r.action).toBe("create");
    expect(await candidates()).toEqual([]);
    const { rows: inv } = await withSuperuser((c) =>
      c.query<{ stock_quantity: number; source: string }>(
        `select i.stock_quantity, li.source from public.product_inventory i
           join public.sales_channel_listing_imports li on li.product_id = i.product_id
          where i.product_id = $1`,
        [rows[0]!.r.product_id],
      ),
    );
    expect(inv).toEqual([{ stock_quantity: 7, source: "auto" }]);
  });

  it("isolamento: outra loja não pré-visualiza nem importa; anúncio de outra conexão não existe", async () => {
    const a = await newStore("iso-a");
    const b = await newStore("iso-b");
    const shopeeA = await connect(a, "shopee");
    const shopeeB = await connect(b, "shopee");
    await shirt(shopeeA, "990", ["I-M", "I-G"], [1, 1]);
    const draft = shirtDraft(["I-M", "I-G"], [10, 10]);

    await expectCode(preview(shopeeA, "990", draft, b.ownerId), "42501");
    await expectCode(importListing(shopeeA, "990", draft, b.ownerId), "42501");
    // Conexão de A usada com o tenant de B.
    await expectCode(
      asActor({ role: "authenticated", userId: b.ownerId }, (c) =>
        c.query("select public.sales_channel_import_listing($1, $2, '990', $3::jsonb)", [b.tenantId, shopeeA.connectionId, JSON.stringify(draft)]),
      ),
      "P0002",
    );
    await expectCode(importListing(shopeeB, "990", draft), "P0002");
    await expectCode(
      asActor({ role: "authenticated", userId: a.ownerId }, (c) =>
        c.query("select public.sales_channel_auto_import_listing($1, '990', $2::jsonb)", [shopeeA.connectionId, JSON.stringify(draft)]),
      ),
      "42501",
    );
    expect(await countProducts(a.tenantId)).toBe(0);
  });
});
