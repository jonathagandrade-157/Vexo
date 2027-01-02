/**
 * PLACAR SEMANAL DO ONLY SELLER (JON-236)
 *
 * O script scripts/operations/scoreboard.mjs só lê. Este teste monta lojas
 * fictícias no PostgreSQL real, vende pelos três canais com as funções reais do
 * banco (site, balcão e marketplace) e confere os números que o script imprime.
 *
 * Roteiro em português simples:
 *   1. Uma loja vende no site, outra no balcão, uma "interna" também vende mas
 *      está na lista de exclusão, e uma não vende. Resultado: 2 de 3.
 *   2. Casos negativos: uma venda sem baixa de estoque não conta como
 *      conciliada; uma venda cujo saldo foi mexido por fora do histórico também não.
 *   3. Cada taxa sai com numerador e denominador.
 *   4. Uma escrita tentada dentro do script é recusada (transação somente leitura).
 *   5. A saída não traz ID, e-mail nem nome de loja, e a conexão nunca aparece.
 *
 * Os outros arquivos de teste gravam no mesmo banco ao mesmo tempo, por isso
 * cada cálculo aqui restringe o resultado às lojas deste arquivo (opção interna
 * `only`, que o script de linha de comando não expõe).
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @ts-expect-error Operational Node entrypoint deliberately uses .mjs.
import { computeScoreboard, formatScoreboard, withReadOnly } from "../../scripts/operations/scoreboard.mjs";
import { asActor, holdStockPublicationQueue, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);
const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };
const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/vexo_test";

interface Store {
  label: string;
  tenantId: string;
  ownerId: string;
  name: string;
}
interface Counts {
  numerator: number;
  denominator: number;
}
const pair = (r: Counts) => [r.numerator, r.denominator];

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Placar semanal: só leitura, com números verdadeiros", { timeout: 180_000 }, () => {
  let fx: Fixtures;
  let releaseQueue: () => Promise<void>;
  let weekOf: string;
  const stores: Record<string, Store> = {};
  const cleanup: string[] = [];

  const sql = <T,>(text: string, params: unknown[] = []) => withSuperuser((c) => c.query<T & Record<string, unknown>>(text, params));
  const asOwner = <T,>(store: Store, text: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId: store.ownerId }, (c) => c.query<T & Record<string, unknown>>(text, params), { commit: true });
  const service = <T,>(text: string, params: unknown[] = []) => asActor({ role: "service_role" }, (c) => c.query<T & Record<string, unknown>>(text, params), { commit: true });

  async function makeStore(label: string): Promise<Store> {
    const name = `Loja Sintetica ${label} ${runId}`;
    const { tenantId, ownerId } = await withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`sb-${label}-${runId}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>(
        `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
         values ($1, $2, $3, 'active', now(), 'whatsapp', '11999999999') returning id`,
        [name, `sb-${label}-${runId}`, owner.rows[0]!.id],
      );
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3)", [tenant.rows[0]!.id, owner.rows[0]!.id, fx.roleIds.OWNER]);
      await giveUnlimitedPlan(c, [tenant.rows[0]!.id]);
      await c.query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenant.rows[0]!.id]);
      return { tenantId: tenant.rows[0]!.id, ownerId: owner.rows[0]!.id };
    });
    const store = { label, tenantId, ownerId, name };
    stores[label] = store;
    return store;
  }

  async function makeProduct(store: Store, stock = 5) {
    const productId = (
      await sql<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Fone', $2, 59.9, 'active') returning id", [store.tenantId, `fone-${store.label}-${runId}`])
    ).rows[0]!.id;
    await sql("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [store.tenantId, productId, stock]);
    return productId;
  }

  /** Compra pelo site com a função real do carrinho e o dono confirma o pagamento. */
  async function siteSale(store: Store, productId: string) {
    const cartId = randomUUID();
    const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, store.tenantId, ownerHash]);
        await c.query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, null, 1)", [cartId, store.tenantId, productId]);
      },
      { commit: true },
    );
    await service(
      `select public.checkout_cart_secure($1::uuid, $2::uuid, $3::text, 'Cliente site', 'site@example.test', '+5511999999999', $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
         'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
      [store.tenantId, cartId, ownerHash, JSON.stringify(ADDRESS)],
    );
    const orderId = (await sql<{ id: string }>("select id from public.orders where tenant_id = $1 order by created_at desc limit 1", [store.tenantId])).rows[0]!.id;
    await asOwner(store, "select public.confirm_external_payment($1, $2, 'Recebido no Pix (teste sintético)')", [store.tenantId, orderId]);
    return orderId;
  }

  async function pdvSale(store: Store, productId: string) {
    const session = (await asOwner<{ id: string }>(store, "select public.pos_open_cash_session($1, 0) as id", [store.tenantId])).rows[0]!.id;
    await asOwner(store, "select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 59.9)", [
      store.tenantId,
      session,
      randomUUID(),
      JSON.stringify([{ product_id: productId, quantity: 1 }]),
    ]);
  }

  /** Marketplace: conexão, vínculo do anúncio com o produto e pedido pago importado. */
  async function marketplaceSale(store: Store, productId: string, stock: number) {
    const account = `SB-${runId}`;
    const connectionId = (
      await service<{ id: string }>("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [store.tenantId, account])
    ).rows[0]!.id;
    await asOwner(store, "select public.sales_channel_set_stock_sync($1, $2, true)", [store.tenantId, connectionId]);
    await asOwner(store, "select public.sales_channel_set_stock_publish($1, $2, true)", [store.tenantId, connectionId]);
    const activationStart = (await sql<{ t: Date }>("select max(started_at) as t from public.sales_channel_stock_activations where connection_id = $1", [connectionId])).rows[0]!.t.getTime();
    const item = `MLB${runId}`;
    await service("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
      connectionId,
      JSON.stringify([{ external_item_id: item, external_variation_id: "", title: "Fone", item_status: "active", channel_stock: stock }]),
    ]);
    await sql(
      `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id, confirmed_by)
       values ($1, 'mercadolivre', $2, $3, '', $4, null, $5)`,
      [store.tenantId, account, item, productId, store.ownerId],
    );
    const paidAt = new Date(Math.max(Date.now(), activationStart + 1000)).toISOString();
    await service("select public.sales_channel_upsert_order($1, $2::jsonb)", [
      connectionId,
      JSON.stringify({
        external_order_id: `ORD-${runId}`,
        external_pack_id: null,
        external_status: "paid",
        external_status_detail: null,
        vexo_status: null,
        currency: "BRL",
        total_amount: 59.9,
        paid_amount: 59.9,
        ordered_at: paidAt,
        external_updated_at: new Date(Date.parse(paidAt) + 1000).toISOString(),
        external_closed_at: paidAt,
        shipping_id: null,
        shipment_known: false,
        shipment_status: null,
        shipment_shipped_at: null,
        items: [{ external_item_id: item, external_variation_id: "", seller_sku: null, title: "Fone", variation_label: null, quantity: 1, unit_price: 59.9, currency: "BRL" }],
      }),
    ]);
  }

  /** Venda paga registrada "à mão" no banco, com item de estoque controlado e SEM nenhum movimento de estoque. */
  async function paidSaleWithoutStockMovement(store: Store, productId: string) {
    const orderId = (
      await sql<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, status, customer_name, customer_email, customer_phone, shipping_address, subtotal, discount_total, shipping_total, total,
                                    payment_status, payment_channel, requested_payment_method, order_source)
         values ($1, $2, 'PAID', 'Cliente', 'c@example.test', '+5511999999999', $3::jsonb, 59.9, 0, 0, 59.9, 'APPROVED', 'external', 'pix', 'whatsapp') returning id`,
        [store.tenantId, `SB-${runId}`, JSON.stringify(ADDRESS)],
      )
    ).rows[0]!.id;
    await sql(
      `insert into public.order_items (order_id, tenant_id, product_id, product_name, product_slug, quantity, unit_price, subtotal, stock_reserved)
       values ($1, $2, $3, 'Fone', 'fone', 1, 59.9, 59.9, true)`,
      [orderId, store.tenantId, productId],
    );
  }

  const ids = (...labels: string[]) => labels.map((l) => stores[l]!.tenantId);
  const run = async (only: string[], excluded: string[] = []) => {
    const client = await pool.connect();
    try {
      return await computeScoreboard(client, { weekOf, excluded, only });
    } finally {
      client.release();
    }
  };

  beforeAll(async () => {
    releaseQueue = await holdStockPublicationQueue();
    fx = await buildFixtures();
    weekOf = (await sql<{ d: string }>("select to_char(now() at time zone 'America/Sao_Paulo', 'YYYY-MM-DD') as d")).rows[0]!.d;

    for (const label of ["site", "pdv", "ml", "internal", "none", "nobaixa", "drift", "oldstay", "oldleave"]) await makeStore(label);

    // 1) Vendas reais pelos três canais.
    await siteSale(stores.site!, await makeProduct(stores.site!));
    await pdvSale(stores.pdv!, await makeProduct(stores.pdv!));
    await marketplaceSale(stores.ml!, await makeProduct(stores.ml!, 5), 5);
    await pdvSale(stores.internal!, await makeProduct(stores.internal!)); // interna: vende, mas fica fora da conta

    // 2) Negativos: venda paga sem baixa, e venda com baixa cujo saldo foi mexido por fora do histórico.
    await paidSaleWithoutStockMovement(stores.nobaixa!, await makeProduct(stores.nobaixa!));
    const driftProduct = await makeProduct(stores.drift!);
    await siteSale(stores.drift!, driftProduct);
    // O banco registra mexida manual de saldo como movimento "external". Para fabricar o caso de saldo que
    // não bate com o histórico, o gatilho é desligado só nesta transação, sobre dados fictícios.
    await sql(`begin; set local session_replication_role = replica;
               update public.product_inventory set stock_quantity = stock_quantity + 5 where product_id = '${driftProduct}';
               commit;`);

    // 3) Uma divergência de contagem aprovada na loja que não vende.
    const noneProduct = await makeProduct(stores.none!, 5);
    const location = (await sql<{ id: string }>("select id from public.stock_locations where tenant_id = $1 and is_default", [stores.none!.tenantId])).rows[0]!.id;
    const countId = (await asOwner<{ id: string }>(stores.none!, "select public.inventory_count_start($1, $2, null) as id", [stores.none!.tenantId, location])).rows[0]!.id;
    await asOwner(stores.none!, "select public.inventory_count_record($1, $2, $3, null, 3, 'set')", [stores.none!.tenantId, countId, noneProduct]);
    await asOwner(stores.none!, "select public.inventory_count_submit($1, $2)", [stores.none!.tenantId, countId]);
    await asOwner(stores.none!, "select public.inventory_count_review($1, $2, $3, true)", [stores.none!.tenantId, `sb-${runId}`, countId]);

    // 4) Assinaturas: uma fatura paga e confirmada pelo gateway, outra paga mas sem confirmação do evento.
    await withSuperuser(async (c) => {
      const plan = (await c.query<{ id: string }>("select id from public.plans where slug = 'pro'")).rows[0]!.id;
      const event = (await c.query<{ id: string }>("insert into public.billing_webhook_events (provider, event_id, event_type, payload) values ('asaas', $1, 'PAYMENT_CONFIRMED', '{}'::jsonb) returning id", [`sb-evt-${runId}`])).rows[0]!.id;
      for (const [label, confirmed] of [["site", event], ["pdv", null]] as const) {
        const sub = (await c.query<{ id: string }>("select id from public.subscriptions where tenant_id = $1", [stores[label]!.tenantId])).rows[0]!.id;
        await c.query(
          `insert into public.billing_invoices (tenant_id, subscription_id, gateway, gateway_invoice_id, plan_id, plan_name_snapshot, amount, currency, billing_cycle, status, payment_method,
                                                period_start, period_end, due_at, paid_at, confirmed_by_event_id)
           values ($1, $2, 'asaas', $3, $4, 'Pro', 99, 'BRL', 'monthly', 'PAID', 'pix', now() - interval '1 day', now() + interval '29 days', now(), now(), $5)`,
          [stores[label]!.tenantId, sub, `sb-inv-${label}-${runId}`, plan, confirmed],
        );
      }
    });

    // 5) Saída do mês: uma loja existia antes do mês e saiu na semana; outra existia e ficou.
    await sql("update public.tenants set created_at = now() - interval '90 days' where id = any($1::uuid[])", [ids("oldstay", "oldleave")]);
    await sql(
      `update public.subscriptions set status = 'cancelled',
              cancelled_at = (date_trunc('week', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo') + interval '1 hour'
        where tenant_id = $1`,
      [stores.oldleave!.tenantId],
    );
  }, 240_000);

  afterAll(async () => {
    for (const dir of cleanup) rmSync(dir, { recursive: true, force: true });
    await releaseQueue?.();
    await pool.end();
  });

  it("aceite: a loja do site e a do balcão vendem, a interna é excluída, a que não vende fica de fora: 2 de 3", async () => {
    const result = await run(["site", "pdv", "internal", "none"].map((l) => stores[l]!.tenantId), ids("internal"));
    expect(result.excludedStores).toBe(1);
    expect(result.activeStores).toBe(3);
    expect(pair(result.metrics.storesWithPaidSale)).toEqual([2, 3]);
    expect(result.metrics.storesWithPaidSale.percent).toBe(66.7);
    // As duas que venderam deram baixa de verdade no estoque.
    expect(pair(result.metrics.storesWithReconciledStockSale)).toEqual([2, 2]);
    expect(pair(result.metrics.salesWithReconciledStock)).toEqual([2, 2]);
  });

  it("sem a lista de exclusão a interna entra na conta: prova de que a exclusão é o que a tira", async () => {
    const result = await run(ids("site", "pdv", "internal", "none"));
    expect(result.excludedStores).toBe(0);
    expect(pair(result.metrics.storesWithPaidSale)).toEqual([3, 4]);
  });

  it("negativos: venda sem baixa e venda com saldo mexido por fora não contam como conciliadas", async () => {
    const result = await run(ids("site", "pdv", "ml", "nobaixa", "drift", "none"));
    // Vendem: site, balcão, marketplace, sem-baixa, saldo-mexido (5 de 6 ativas). Conciliadas: só site, balcão e marketplace.
    expect(pair(result.metrics.storesWithPaidSale)).toEqual([5, 6]);
    expect(pair(result.metrics.storesWithReconciledStockSale)).toEqual([3, 5]);
    expect(result.metrics.storesWithReconciledStockSale.ofActiveStores).toMatchObject({ numerator: 3, denominator: 6 });
    expect(pair(result.metrics.salesWithReconciledStock)).toEqual([3, 5]);

    // Cada negativo sozinho dá zero conciliadas, por conta própria.
    for (const label of ["nobaixa", "drift"]) {
      const alone = await run(ids(label));
      expect(pair(alone.metrics.storesWithPaidSale), label).toEqual([1, 1]);
      expect(pair(alone.metrics.storesWithReconciledStockSale), label).toEqual([0, 1]);
    }
    // E o marketplace sozinho confirma o caminho do terceiro canal.
    expect(pair((await run(ids("ml"))).metrics.storesWithReconciledStockSale)).toEqual([1, 1]);
  });

  it("lojas novas: primeira venda em até 7 dias, com quem ainda está dentro do prazo à parte", async () => {
    const result = await run(ids("site", "pdv", "ml", "nobaixa", "drift", "none"));
    expect(pair(result.metrics.newStoresFirstSaleWithin7Days)).toEqual([5, 6]);
    expect(result.metrics.newStoresFirstSaleWithin7Days.stillObserving).toBe(1);
  });

  it("divergência a cada 1.000 movimentos usa a contagem aprovada e os movimentos reais da semana", async () => {
    const only = ids("site", "pdv", "ml", "nobaixa", "drift", "none");
    const result = await run(only);
    const d = result.metrics.stockDivergencesPer1000Movements;
    const independent = (
      await sql<{ n: string }>("select count(*)::text as n from public.inventory_movements where tenant_id = any($1::uuid[])", [only])
    ).rows[0]!.n;
    expect(d.countAdjustments).toBe(1);
    expect(d.divergences).toBe(1);
    expect(d.movements).toBe(Number(independent));
    expect(d.movements).toBeGreaterThanOrEqual(5);
    expect(d.per1000).toBe(Math.round((1 / d.movements) * 10000) / 10);
  });

  it("assinaturas: só conta a fatura paga e confirmada pelo evento do gateway", async () => {
    const result = await run(ids("site", "pdv", "ml"));
    // Três assinaturas ativas; a do site tem fatura paga e confirmada; a do balcão tem fatura paga sem confirmação.
    expect(pair(result.metrics.paidConfirmedSubscriptions)).toEqual([1, 3]);
  });

  it("lojas que saíram no mês: usa a base do início do mês e mostra o número absoluto", async () => {
    const result = await run(ids("oldstay", "oldleave"));
    expect(pair(result.metrics.storesLeftInMonth)).toEqual([1, 2]);
    expect(result.metrics.storesLeftInMonth.percent).toBe(50);
  });

  it("base vazia: taxa sem denominador sai como 'sem base', nunca como zero nem erro", async () => {
    const result = await run([randomUUID()]);
    expect(pair(result.metrics.storesWithPaidSale)).toEqual([0, 0]);
    expect(result.metrics.storesWithPaidSale.percent).toBeNull();
    expect(result.metrics.stockDivergencesPer1000Movements.per1000).toBeNull();
    expect(formatScoreboard(result)).toContain("sem base");
  });

  it("uma tentativa de escrita dentro do script é recusada pelo banco (transação somente leitura)", async () => {
    const client = await pool.connect();
    try {
      await expect(
        withReadOnly(client, (db: { query: (text: string) => Promise<unknown> }) => db.query("update public.tenants set name = name where false")),
      ).rejects.toMatchObject({ code: "25006" });
      await expect(
        withReadOnly(client, (db: { query: (text: string) => Promise<unknown> }) => db.query("create temp table placar_escrita (x int)")),
      ).rejects.toMatchObject({ code: "25006" });
      // A conexão volta limpa: nada ficou aberto.
      expect((await client.query("select current_setting('transaction_read_only') as ro")).rows[0].ro).toBe("off");
    } finally {
      client.release();
    }
  });

  it("o cálculo não deixa rastro: as lojas e os movimentos deste arquivo ficam idênticos depois de rodar", async () => {
    const mine = Object.values(stores).map((s) => s.tenantId);
    const fingerprint = async () =>
      (
        await sql<{ s: string }>(
          `select md5(coalesce((select string_agg(t::text, '|' order by t.id) from public.tenants t where t.id = any($1::uuid[])), '')
               || coalesce((select string_agg(m::text, '|' order by m.id) from public.inventory_movements m where m.tenant_id = any($1::uuid[])), '')
               || coalesce((select string_agg(i::text, '|' order by i.id) from public.product_inventory i where i.tenant_id = any($1::uuid[])), '')) as s`,
          [mine],
        )
      ).rows[0]!.s;
    const before = await fingerprint();
    await run(mine, ids("internal"));
    expect(await fingerprint()).toBe(before);
  });

  describe("linha de comando", () => {
    const script = join(process.cwd(), "scripts/operations/scoreboard.mjs");
    const call = (args: string[], env: Record<string, string> = {}) =>
      spawnSync("node", [script, ...args], { encoding: "utf8", env: { ...process.env, SCOREBOARD_DATABASE_URL: "", ...env }, timeout: 60_000 });

    it("imprime o placar com numerador e denominador, sem ID, e-mail, nome de loja nem a conexão", () => {
      const dir = mkdtempSync(join(tmpdir(), "placar-"));
      cleanup.push(dir);
      const file = join(dir, "internas.txt");
      writeFileSync(file, `# lojas internas (sintético)\n${stores.internal!.tenantId}\n`);

      const text = call(["--exclude", file, "--week", weekOf], { SCOREBOARD_DATABASE_URL: DATABASE_URL });
      expect(text.status, text.stderr).toBe(0);
      expect(text.stdout).toMatch(/PRINCIPAL · Lojas com venda e baixa de estoque conciliada: \d+ de \d+/);
      expect(text.stdout).toMatch(/Divergências de estoque: \d+ em \d+ movimentos/);

      const json = call(["--exclude", file, "--week", weekOf, "--json"], { SCOREBOARD_DATABASE_URL: DATABASE_URL });
      expect(json.status, json.stderr).toBe(0);
      expect(() => JSON.parse(json.stdout)).not.toThrow();

      for (const output of [text.stdout, json.stdout, text.stderr, json.stderr]) {
        expect(output).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        expect(output).not.toContain("@");
        expect(output).not.toContain("Loja Sintetica");
        expect(output).not.toContain(DATABASE_URL);
      }
    });

    it("recusa rodar sem a lista de exclusão, a não ser que se declare que não há contas internas", () => {
      const refused = call(["--week", weekOf], { SCOREBOARD_DATABASE_URL: DATABASE_URL });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("--exclude");
      expect(refused.stdout).toBe("");
    });

    it("com conexão errada, a mensagem não revela a senha nem o endereço", () => {
      const dir = mkdtempSync(join(tmpdir(), "placar-"));
      cleanup.push(dir);
      const file = join(dir, "vazio.txt");
      writeFileSync(file, "# nenhuma\n");
      const secret = "senha-sintetica-do-teste";
      const failed = call(["--exclude", file], { SCOREBOARD_DATABASE_URL: `postgresql://placar:${secret}@127.0.0.1:1/nada` });
      expect(failed.status).toBe(1);
      expect(failed.stderr).not.toContain(secret);
      expect(failed.stderr).not.toContain("127.0.0.1");
    });

    it("lista de exclusão com linha inválida: avisa a linha, sem repetir o conteúdo", () => {
      const dir = mkdtempSync(join(tmpdir(), "placar-"));
      cleanup.push(dir);
      const file = join(dir, "ruim.txt");
      writeFileSync(file, "Loja do Fulano\n");
      const failed = call(["--exclude", file], { SCOREBOARD_DATABASE_URL: DATABASE_URL });
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("linha 1");
      expect(failed.stderr).not.toContain("Fulano");
    });
  });
});
