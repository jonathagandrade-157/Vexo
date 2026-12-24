/**
 * Conector de ERP (JON-192) com o ERP simulado e o worker TypeScript real.
 *
 * Aceite: importa produto já existente (vínculo, sem duplicar), venda no PDV
 * e no site chegam ao ERP; indisponibilidade e retorno duplicado não
 * duplicam nada; dois lojistas isolados; autoridade respeitada; saldo
 * local igual ao oficial do ERP.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { handleErpCallback, signCallback, type CallbackStore } from "@/lib/erp/callback";
import { createSimulatedProvider } from "@/lib/erp/simulated";
import type { ErpStore } from "@/lib/erp/types";
import { importErpCatalog, readErpBalances, syncErpConnection } from "@/lib/erp/worker";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

async function expectCode(promise: Promise<unknown>, code: string) {
  const err = (await expectPgError(promise)) as Error & { code?: string };
  expect(err.code, err.message).toBe(code);
}

const service = async <T,>(sql: string, params: unknown[] = []) =>
  (await asActor({ role: "service_role" }, (c) => c.query<{ r: T }>(sql, params), { commit: true })).rows[0]!.r;

/** Mesmas RPCs que lib/erp/repository.ts chama pelo supabase-js, aqui via pg. */
const store: ErpStore & CallbackStore = {
  claim: (id, limit) => service("select public.erp_claim_records($1, $2) as r", [id, limit]),
  finish: (id, attempt, outcome, ext, code, msg, result) =>
    service("select public.erp_finish_record($1, $2, $3, $4, $5, $6, $7::jsonb) as r", [id, attempt, outcome, ext, code, msg, result === null ? null : JSON.stringify(result)]),
  applyCatalogItem: (id, attempt) => service("select public.erp_apply_catalog_item($1, $2) as r", [id, attempt]),
  enqueueCatalog: (id, items) => service("select public.erp_enqueue_catalog($1, $2::jsonb) as r", [id, JSON.stringify(items)]),
  confirmBalance: (id, b) => service("select public.erp_confirm_balance($1, $2, $3, $4, $5::uuid[]) as r", [id, b.external_id, b.balance, b.version, b.absorbed]),
  linkedStockUnits: (id) => service("select public.erp_linked_stock_units($1) as r", [id]),
  markSynced: async (id) => {
    await service("select public.erp_mark_synced($1) as r", [id]);
  },
  context: (id) => service("select public.erp_callback_context($1) as r", [id]),
  recordEvent: (id, ev, kind) => service("select public.erp_record_callback($1, $2, $3) as r", [id, ev, kind]),
  finishEvent: async (id, ev, outcome) => {
    await service("select public.erp_finish_callback($1, $2, $3) as r", [id, ev, outcome]);
  },
  saleAccepted: (id, key, ext) => service("select public.erp_sale_accepted($1, $2, $3) as r", [id, key, ext]),
};
const provider = (connectionId: string) => createSimulatedProvider((op, payload) => service("select public.erp_simulator($1, $2, $3::jsonb) as r", [connectionId, op, JSON.stringify(payload)]));
const sync = (connectionId: string) => syncErpConnection(connectionId, store, provider(connectionId), Date.now() + 20_000);

interface Shop {
  tenantId: string;
  ownerId: string;
  bottle: string;
  ml500: string;
  ml1000: string;
  book: string;
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Conector de ERP (simulado)", { timeout: 90_000 }, () => {
  let fx: Fixtures;
  let a: Shop;
  let b: Shop;
  let conn: string;
  let secret: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const records = async (where = "true", params: unknown[] = []) =>
    (
      await withSuperuser((c) =>
        c.query<{ kind: string; status: string; reference: string | null; attempts: number; external_id: string | null; last_error_code: string | null; id: string; source_type: string }>(
          `select id, kind, status, reference, attempts, external_id, last_error_code, source_type from public.erp_sync_records where connection_id = $1 and ${where} order by created_at, id`,
          [conn, ...params],
        ),
      )
    ).rows;
  const local = async (shop: Shop, variant: string | null, product = shop.bottle) =>
    (await withSuperuser((c) => c.query<{ q: number }>("select stock_quantity as q from public.product_inventory where product_id = $1 and variant_id is not distinct from $2", [product, variant]))).rows[0]!.q;
  const simBalance = async (ext: string) =>
    (await withSuperuser((c) => c.query<{ balance: number }>("select balance from public.erp_simulator_stock where connection_id = $1 and external_id = $2", [conn, ext]))).rows[0]!.balance;
  const setFlags = (unavailable: boolean, lost: boolean) =>
    as(a.ownerId, "select public.erp_update_connection($1, 'active', $2, $3, 'Omie', null)", [a.tenantId, unavailable, lost]);

  async function shop(label: string): Promise<Shop> {
    return withSuperuser(async (c) => {
      const ownerId = (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-erp-${runId}@fixtures.test`])).rows[0]!.id;
      const tenantId = (await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ($1, $2, $3, 'active', now()) returning id", [`Loja ${label}`, `erp-${label}-${runId}`, ownerId])).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3)", [tenantId, ownerId, fx.roleIds.OWNER]);
      await giveUnlimitedPlan(c, [tenantId]);
      const bottle = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Garrafa térmica', 'garrafa', 80, 'active') returning id", [tenantId])).rows[0]!.id;
      const book = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status, sku) values ($1, 'Livro de receitas', 'livro', 45, 'active', 'LIV-01') returning id", [tenantId])).rows[0]!.id;
      const opt = (await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Capacidade', 0) returning id", [tenantId, bottle])).rows[0]!.id;
      const val = async (v: string, i: number) => (await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenantId, opt, v, i])).rows[0]!.id;
      const variant = async (sku: string, v: string) => (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active) values ($1, $2, $3, 80, array[$4]::uuid[], true) returning id", [tenantId, bottle, sku, v])).rows[0]!.id;
      const ml500 = await variant("GAR-500", await val("500 ml", 0));
      const ml1000 = await variant("GAR-1000", await val("1 L", 1));
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 10), ($1, $2, $4, 6), ($1, $5, null, 3)", [tenantId, bottle, ml500, ml1000, book]);
      return { tenantId, ownerId, bottle, ml500, ml1000, book };
    });
  }

  beforeAll(async () => {
    fx = await buildFixtures();
    a = await shop("a");
    b = await shop("b");
  });

  afterAll(async () => {
    await pool.end();
  });

  it("conexão com segredo do callback fora do alcance do painel", async () => {
    secret = randomBytes(32).toString("base64url");
    conn = (await as<{ id: string }>(a.ownerId, "select public.erp_connect($1, 'Omie', 'vault:erp/loja-a', $2) as id", [a.tenantId, secret])).rows[0]!.id;
    await expectCode(as(a.ownerId, "select public.erp_connect($1, null, null, $2)", [a.tenantId, secret]), "P0001");
    await expectCode(as(a.ownerId, "select public.erp_callback_context($1)", [conn]), "42501");
    const { rows } = await as(a.ownerId, "select * from public.erp_connections where tenant_id = $1", [a.tenantId]);
    expect(rows[0]).not.toHaveProperty("secret");
    // Cenário no ERP simulado: a garrafa e o livro já existem na loja; o café não.
    const seed = (p: object) => service("select public.erp_simulator($1, 'seed_product', $2::jsonb) as r", [conn, JSON.stringify(p)]);
    await seed({ external_id: "ERP-GAR", name: "Garrafa térmica", price: "79.90", variants: [{ external_id: "ERP-GAR-500", sku: "GAR-500", attributes: { Capacidade: "500 ml" } }, { external_id: "ERP-GAR-1000", sku: "GAR-1000", attributes: { Capacidade: "1 L" } }] });
    await seed({ external_id: "ERP-LIV", name: "Livro de receitas", sku: "LIV-01", price: "45.00" });
    await seed({ external_id: "ERP-CAF", name: "Café especial 250 g", sku: "CAF-250", price: "38.00" });
  });

  it("importação com catálogo da VEXO: vincula o que já existe, não cria nem altera, item novo vai para revisão", async () => {
    const before = (await withSuperuser((c) => c.query<{ n: number }>("select count(*)::int as n from public.products where tenant_id = $1", [a.tenantId]))).rows[0]!.n;
    expect(await importErpCatalog(conn, store, provider(conn))).toEqual({ queued: 3, unchanged: 0 });
    expect(await importErpCatalog(conn, store, provider(conn))).toEqual({ queued: 0, unchanged: 3 }); // mesma versão
    await sync(conn);
    const rows = await records("kind = 'catalog_item'");
    expect(rows.map((r) => [r.reference, r.status, r.last_error_code])).toEqual(
      expect.arrayContaining([
        ["Garrafa térmica", "succeeded", null],
        ["Livro de receitas", "succeeded", null],
        ["Café especial 250 g", "review", "not_found_local"],
      ]),
    );
    const after = await withSuperuser((c) => c.query<{ n: number; price: string }>("select count(*)::int as n, max(price) filter (where id = $2)::text as price from public.products where tenant_id = $1", [a.tenantId, a.bottle]));
    expect(after.rows[0]).toEqual({ n: before, price: "80.00" }); // preço é da VEXO: não mudou
    const links = await withSuperuser((c) => c.query<{ entity: string; external_id: string }>("select entity, external_id from public.erp_external_ids where connection_id = $1 order by external_id", [conn]));
    expect(links.rows).toEqual([
      { entity: "product", external_id: "ERP-GAR" },
      { entity: "variant", external_id: "ERP-GAR-1000" },
      { entity: "variant", external_id: "ERP-GAR-500" },
      { entity: "product", external_id: "ERP-LIV" },
    ]);
  });

  it("autoridade no ERP: painel não altera preço nem catálogo; conector cria e atualiza", async () => {
    // Saldo de partida igual ao local, depois modo conectado com tudo no ERP.
    for (const [ext, q] of [["ERP-GAR-500", 10], ["ERP-GAR-1000", 6], ["ERP-LIV", 3]] as const) {
      await service("select public.erp_simulator($1, 'set_balance', $2::jsonb) as r", [conn, JSON.stringify({ external_id: ext, balance: q })]);
    }
    await service("select public.erp_stage_stock_baseline($1, $2::jsonb) as r", [
      a.tenantId,
      JSON.stringify([{ product_id: a.bottle, variant_id: a.ml500, erp_balance: 10 }, { product_id: a.bottle, variant_id: a.ml1000, erp_balance: 6 }, { product_id: a.book, variant_id: null, erp_balance: 3 }]),
    ]);
    const all = { catalog: "erp", price: "erp", stock: "erp", fiscal: "vexo", finance: "vexo" };
    await as(a.ownerId, "select public.erp_change_mode($1, 'connected', $2::jsonb, 'Omie (piloto)', null)", [a.tenantId, JSON.stringify(all)]);

    await expectCode(as(a.ownerId, "update public.products set price = 70 where id = $1", [a.bottle]), "P0001"); // painel (sessão do dono)
    await as(a.ownerId, "update public.products set main_image = null where id = $1", [a.bottle]); // campo da vitrine segue livre
    await expectCode(withSuperuser((c) => c.query("update public.products set price = 70 where id = $1", [a.bottle])), "P0001");
    await expectCode(withSuperuser((c) => c.query("update public.product_variants set sku = 'X' where id = $1", [a.ml500])), "P0001");
    await expectCode(withSuperuser((c) => c.query("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Novo', 'novo-local', 1, 'active')", [a.tenantId])), "P0001");
    // Loja B (nativa) segue livre.
    await withSuperuser((c) => c.query("update public.products set price = 81 where id = $1", [b.bottle]));

    const cafe = (await records("kind = 'catalog_item' and status = 'review'"))[0]!;
    expect(await as<{ r: string }>(a.ownerId, "select public.erp_reprocess_record($1, $2) as r", [a.tenantId, cafe.id]).then((x) => x.rows[0]!.r)).toBe("queued");
    await service("select public.erp_simulator($1, 'seed_product', $2::jsonb) as r", [conn, JSON.stringify({ external_id: "ERP-GAR", name: "Garrafa térmica inox", price: "79.90", variants: [{ external_id: "ERP-GAR-500", sku: "GAR-500", price: "79.90" }, { external_id: "ERP-GAR-1000", sku: "GAR-1000", price: "99.90" }] })]);
    await importErpCatalog(conn, store, provider(conn));
    await sync(conn);
    expect((await records("kind = 'catalog_item'")).every((r) => r.status === "succeeded")).toBe(true);
    const p = await withSuperuser((c) => c.query<{ name: string; price: string; v1000: string; cafe: number }>(
      "select name, price::text, (select price::text from public.product_variants where id = $2) as v1000, (select count(*)::int from public.products where tenant_id = $3 and sku = 'CAF-250') as cafe from public.products where id = $1",
      [a.bottle, a.ml1000, a.tenantId],
    ));
    expect(p.rows[0]).toEqual({ name: "Garrafa térmica inox", price: "79.90", v1000: "99.90", cafe: 1 });
  });

  it("venda no PDV e no site: ERP indisponível agenda nova tentativa; depois chega uma vez só, com saldo oficial igual ao local", async () => {
    await setFlags(true, false);
    const session = (await as<{ id: string }>(a.ownerId, "select public.pos_open_cash_session($1, 0) as id", [a.tenantId])).rows[0]!.id;
    const sale = (await as<{ r: { saleNumber: string } }>(a.ownerId, "select public.pos_finalize_sale($1, $2, gen_random_uuid(), $3::jsonb, 'pix', null, 79.90) as r", [a.tenantId, session, JSON.stringify([{ product_id: a.bottle, variant_id: a.ml500, quantity: 1 }])])).rows[0]!.r;
    const order = await withSuperuser(async (c) => {
      const id = (await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, status, payment_status, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'PENDING', 'PENDING', 'Cliente', 'c@example.test', '11999999999', '{"zip":"01310100","street":"Rua","number":"1","neighborhood":"C","city":"SP","state":"SP"}', 199.80, 199.80) returning id`, [a.tenantId, `ERP-${runId}`],
      )).rows[0]!.id;
      await c.query("insert into public.order_items (tenant_id, order_id, product_id, product_name, product_slug, quantity, unit_price, subtotal, variant_id, variant_sku, variant_label, stock_reserved) values ($1, $2, $3, 'Garrafa', 'garrafa', 2, 99.90, 199.80, $4, 'GAR-1000', 'Capacidade: 1 L', true)", [a.tenantId, id, a.bottle, a.ml1000]);
      await c.query("update public.product_inventory set stock_quantity = stock_quantity - 2 where variant_id = $1", [a.ml1000]);
      await c.query("update public.orders set payment_status = 'APPROVED', status = 'PAID' where id = $1", [id]);
      return id;
    });
    expect(await local(a, a.ml500)).toBe(9);
    expect(await local(a, a.ml1000)).toBe(4);

    const s1 = await sync(conn);
    expect(s1.stopped).toBe("unavailable");
    const failed = await records("status = 'failed'");
    expect(failed).toHaveLength(1);
    expect(failed[0]!.last_error_code).toBe("unavailable");
    expect((await records("status = 'pending'")).length).toBe(3); // devolvidos sem gastar tentativa
    // Próxima rodada com o ERP ainda fora: sonda com um registro só; o que falhou espera.
    expect(await sync(conn)).toMatchObject({ processed: 1, retry: 1, stopped: "unavailable" });
    expect((await records("status = 'failed'")).map((r) => r.attempts)).toEqual([1, 1]);
    expect((await withSuperuser((c) => c.query("select 1 from public.erp_simulator_documents where connection_id = $1", [conn]))).rows).toHaveLength(0);

    await setFlags(false, false);
    for (const r of await records("status = 'failed'")) await as(a.ownerId, "select public.erp_reprocess_record($1, $2)", [a.tenantId, r.id]);
    const s2 = await sync(conn);
    expect(s2).toMatchObject({ succeeded: 4, retry: 0, review: 0, stopped: "done" });
    const sales = await records("kind = 'sale'");
    expect(sales.map((r) => [r.reference, r.status])).toEqual(expect.arrayContaining([[sale.saleNumber, "succeeded"], [`ERP-${runId}`, "succeeded"]]));
    const docs = await withSuperuser((c) => c.query<{ key: string; received_count: number; moves: boolean }>("select key, received_count, (payload ->> 'moves_stock')::boolean as moves from public.erp_simulator_documents where connection_id = $1", [conn]));
    expect(docs.rows.map((d) => [d.received_count, d.moves])).toEqual([[1, false], [1, false]]);
    // Saldo oficial do ERP = local; nada pendente.
    expect(await simBalance("ERP-GAR-500")).toBe(9);
    expect(await simBalance("ERP-GAR-1000")).toBe(4);
    const recon = (await as<{ r: Array<{ external_id: string; local: number; erp_balance: number; pending: number; difference: number }> }>(a.ownerId, "select public.erp_stock_reconciliation($1) as r", [a.tenantId])).rows[0]!.r;
    expect(recon.filter((r) => r.difference !== 0 || r.pending !== 0)).toEqual([]);
    void order;
  });

  it("retorno duplicado: resposta perdida, reenvio com a mesma chave devolve o mesmo documento; confirmação repetida é ignorada", async () => {
    await setFlags(false, true);
    const session = (await withSuperuser((c) => c.query<{ id: string }>("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [a.tenantId]))).rows[0]!.id;
    await as(a.ownerId, "select public.pos_finalize_sale($1, $2, gen_random_uuid(), $3::jsonb, 'cash', 50, 45) as r", [a.tenantId, session, JSON.stringify([{ product_id: a.book, quantity: 1 }])]);
    expect(await sync(conn)).toMatchObject({ stopped: "unavailable" });
    const lost = await records("status = 'failed'");
    expect(lost.map((r) => r.last_error_code)).toEqual(["lost_response"]);
    await setFlags(false, false);
    await as(a.ownerId, "select public.erp_reprocess_record($1, $2)", [a.tenantId, lost[0]!.id]);
    await sync(conn);
    expect(await records("status <> 'succeeded'")).toEqual([]);
    const docs = await withSuperuser((c) => c.query<{ received_count: number; external_id: string }>("select received_count, external_id from public.erp_simulator_documents where connection_id = $1 order by external_id", [conn]));
    expect(docs.rows.map((d) => d.received_count)).toEqual([1, 1, 2]); // o terceiro chegou duas vezes, um documento só
    const lastSale = (await records("kind = 'sale'")).at(-1)!;
    expect(lastSale.external_id).toBe(docs.rows[2]!.external_id);
    expect(await local(a, null, a.book)).toBe(2);
    expect(await simBalance("ERP-LIV")).toBe(2);

    // Ajuste feito no ERP: leitura do saldo oficial aplica; repetir é ignorado.
    await service("select public.erp_simulator($1, 'set_balance', $2::jsonb) as r", [conn, JSON.stringify({ external_id: "ERP-LIV", balance: 7 })]);
    expect(await readErpBalances(conn, store, provider(conn))).toEqual({ applied: 1, stale: 3 });
    expect(await local(a, null, a.book)).toBe(7);
    expect(await readErpBalances(conn, store, provider(conn))).toEqual({ stale: 4 });
    expect(await local(a, null, a.book)).toBe(7);
  });

  it("callback assinado: aplica uma vez; repetido, fora da janela ou com assinatura errada não tem efeito", async () => {
    const now = Math.floor(Date.now() / 1000);
    const version = Date.now();
    const body = JSON.stringify({ type: "stock.changed", external_id: "ERP-LIV", balance: 5, version, absorbed_event_ids: [] });
    const call = (opts: Partial<{ ts: string; sig: string; ev: string; raw: string; conn: string }> = {}) => {
      const ts = opts.ts ?? String(now);
      const raw = opts.raw ?? body;
      return handleErpCallback({ connectionId: opts.conn ?? conn, timestamp: ts, signature: opts.sig ?? signCallback(secret, ts, raw), eventId: opts.ev ?? "evt-1", rawBody: raw, nowSeconds: now }, store);
    };
    expect(await call({ sig: signCallback("outro-segredo-qualquer-com-32-caracteres", String(now), body) })).toMatchObject({ status: 401 });
    expect(await call({ ts: String(now - 3600), sig: signCallback(secret, String(now - 3600), body) })).toMatchObject({ status: 401 });
    expect(await call({ conn: randomUUID() })).toMatchObject({ status: 401 });
    expect(await call()).toEqual({ status: 200, body: { status: "applied" } });
    expect(await local(a, null, a.book)).toBe(5);
    expect(await call()).toEqual({ status: 200, body: { status: "duplicate" } });
    // Mesmo saldo com outro id de evento e a mesma versão: confirmação velha, ignorada.
    expect(await call({ ev: "evt-2" })).toEqual({ status: 200, body: { status: "stale" } });
    expect(await local(a, null, a.book)).toBe(5);
  });

  it("dois lojistas: sem vazamento de registros, vínculos ou reprocessamento; loja sem conexão não enfileira", async () => {
    // Loja B tem os mesmos SKUs e não foi tocada pela importação da A.
    const bLinks = await withSuperuser((c) => c.query("select 1 from public.erp_external_ids where tenant_id = $1", [b.tenantId]));
    expect(bLinks.rows).toHaveLength(0);
    expect((await withSuperuser((c) => c.query<{ name: string }>("select name from public.products where id = $1", [b.bottle]))).rows[0]!.name).toBe("Garrafa térmica");
    const session = (await as<{ id: string }>(b.ownerId, "select public.pos_open_cash_session($1, 0) as id", [b.tenantId])).rows[0]!.id;
    await as(b.ownerId, "select public.pos_finalize_sale($1, $2, gen_random_uuid(), $3::jsonb, 'pix', null, 45) as r", [b.tenantId, session, JSON.stringify([{ product_id: b.book, quantity: 1 }])]);
    expect((await withSuperuser((c) => c.query("select 1 from public.erp_sync_records where tenant_id = $1", [b.tenantId]))).rows).toHaveLength(0);
    expect((await as(b.ownerId, "select id from public.erp_sync_records")).rows).toHaveLength(0);
    expect((await as(b.ownerId, "select id from public.erp_connections")).rows).toHaveLength(0);
    const aRecord = (await records())[0]!;
    await expectCode(as(b.ownerId, "select public.erp_reprocess_record($1, $2)", [a.tenantId, aRecord.id]), "42501");
    await expectCode(as(b.ownerId, "select public.erp_reprocess_record($1, $2)", [b.tenantId, aRecord.id]), "P0002");
    await expectCode(as(b.ownerId, "select public.erp_update_connection($1, 'paused', false, false, null, null)", [a.tenantId]), "42501");
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select public.erp_simulator($1, 'list_catalog', '{}'::jsonb)", [conn])), "42501");
  });

  it("concorrência: duas rodadas ao mesmo tempo não pegam o mesmo registro", async () => {
    await withSuperuser((c) =>
      c.query(
        "insert into public.erp_sync_records (tenant_id, connection_id, direction, kind, source_type, idem_key, reference, payload) select $1, $2, 'inbound', 'catalog_item', 'erp_item', 'conc-' || g, 'Item ' || g, jsonb_build_object('external_id', 'ERP-LIV', 'name', 'Livro de receitas', 'sku', 'LIV-01') from generate_series(1, 30) g",
        [a.tenantId, conn],
      ),
    );
    const [x, y] = await Promise.all([store.claim(conn, 30), store.claim(conn, 30)]);
    const ids = [...x, ...y].map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...x, ...y].filter((r) => r.key.startsWith("conc-"))).toHaveLength(30);
  });
});
