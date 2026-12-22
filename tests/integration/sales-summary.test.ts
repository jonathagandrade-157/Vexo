/**
 * Resumo de vendas do painel (migration 20261222200000_sales_summary.sql),
 * no Postgres real. Cenário pedido pelo lojista: R$ 10 na Shopee, nada no
 * Mercado Livre → painel soma; uma venda nova no Mercado Livre muda o total
 * na hora; cancelamento faz o valor voltar. Loja online e PDV entram na
 * mesma soma. Revisão fica à parte; moeda estrangeira fica fora; outra loja
 * e quem não tem reports.view não leem nada.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

const runId = randomUUID().slice(0, 8);

afterAll(async () => {
  await pool.end();
});

interface Store {
  tenantId: string;
  ownerId: string;
  managerId: string;
  ml: { id: string; account: string };
  shopee: { id: string; account: string };
}

interface SummaryRow {
  channel: string;
  sold_amount: string;
  sold_count: string;
  review_amount: string;
  review_count: string;
  other_currency_count: string;
  last_sale_at: Date | null;
}

let clock = Date.now() - 60 * 60_000;

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Resumo de vendas do painel", { timeout: 60_000 }, () => {
  let fx: Fixtures;

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  async function newStore(label: string): Promise<Store> {
    const tag = `${label}-${runId}-${randomUUID().slice(0, 6)}`;
    const base = await withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-${tag}@fixtures.test`]);
      const manager = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`manager-${tag}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>(
        "insert into public.tenants (name, slug, created_by) values ($1, $2, $3) returning id",
        [`Loja ${label}`, `loja-${tag}`, owner.rows[0]!.id],
      );
      const tenantId = tenant.rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [
        tenantId,
        owner.rows[0]!.id,
        fx.roleIds.OWNER,
        manager.rows[0]!.id,
        fx.roleIds.MANAGER,
      ]);
      await giveUnlimitedPlan(c, [tenantId]);
      return { tenantId, ownerId: owner.rows[0]!.id, managerId: manager.rows[0]!.id };
    });
    const connect = async (channel: string, site: string) => {
      const account = `SUM-${channel}-${tag}`;
      const { rows } = await asActor(
        { role: "service_role" },
        (c) =>
          c.query<{ id: string }>(
            "select public.sales_channel_connect($1, $2, $3, 'Conta', $4, 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id",
            [base.tenantId, channel, account, site],
          ),
        { commit: true },
      );
      return { id: rows[0]!.id, account };
    };
    return { ...base, ml: await connect("mercadolivre", "MLB"), shopee: await connect("shopee", "BR") };
  }

  async function importOrder(connectionId: string, order: { id: string; status: string; amount: number; currency?: string; paidAt?: string }) {
    clock += 60_000;
    const paidAt = order.paidAt ?? new Date().toISOString();
    const payload = {
      external_order_id: order.id,
      external_status: order.status,
      currency: order.currency ?? "BRL",
      total_amount: order.amount,
      paid_amount: order.amount,
      ordered_at: paidAt,
      external_updated_at: new Date(clock).toISOString(),
      external_closed_at: paidAt,
      shipping_id: null,
      shipment_known: false,
      items: [{ external_item_id: "IT-1", external_variation_id: null, title: "Produto", quantity: 1, unit_price: order.amount }],
    };
    await asActor(
      { role: "service_role" },
      (c) => c.query("select public.sales_channel_upsert_order($1, $2::jsonb)", [connectionId, JSON.stringify(payload)]),
      { commit: true },
    );
  }

  async function onlineOrder(tenantId: string, status: string, total: number) {
    await withSuperuser((c) =>
      c.query(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total,
                                    payment_channel, payment_status, requested_payment_method, status)
         values ($1, $2, 'Cliente', 'cliente@example.com', '11999999999', $3, $4, $4, 'external', 'EXTERNAL', 'pix', $5)`,
        [tenantId, `SUM${randomUUID().slice(0, 10)}`, JSON.stringify({ zip: "01310100", street: "Av. Paulista", number: "1000", neighborhood: "Bela Vista", city: "São Paulo", state: "SP" }), total, status],
      ),
    );
  }

  async function pdvSale(store: Store, price: number) {
    const productId = await withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Boné', $2, $3, 'active') returning id",
        [store.tenantId, `bone-${runId}-${randomUUID().slice(0, 8)}`, price],
      );
      await c.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 5)", [store.tenantId, rows[0]!.id]);
      return rows[0]!.id;
    });
    await asActor(
      { role: "authenticated", userId: store.ownerId },
      async (c) => {
        let session = (await c.query<{ id: string }>("select id from public.pos_cash_sessions where tenant_id = $1 and status = 'open'", [store.tenantId]))
          .rows[0]?.id;
        if (!session) session = (await c.query<{ id: string }>("select public.pos_open_cash_session($1, 0) as id", [store.tenantId])).rows[0]!.id;
        await c.query("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, $5)", [
          store.tenantId,
          session,
          randomUUID(),
          JSON.stringify([{ product_id: productId, variant_id: null, quantity: 1 }]),
          price,
        ]);
      },
      { commit: true },
    );
  }

  async function summary(store: Store, period = "today", userId = store.ownerId) {
    const { rows } = await asActor({ role: "authenticated", userId }, (c) =>
      c.query<SummaryRow>("select * from public.sales_summary($1, $2)", [store.tenantId, period]),
    );
    const by = Object.fromEntries(rows.map((r) => [r.channel, r]));
    const total = rows.reduce((sum, r) => sum + Number(r.sold_amount), 0);
    return { rows, by, total };
  }

  it("Shopee R$ 10 + Mercado Livre R$ 0 = R$ 10; venda nova no Mercado Livre muda o total; cancelamento devolve o valor", async () => {
    const store = await newStore("cenario");
    let s = await summary(store);
    expect(s.rows.map((r) => r.channel)).toEqual(["online", "pdv", "mercadolivre", "shopee", "tiktokshop"]);
    expect(s.total).toBe(0);

    await importOrder(store.shopee.id, { id: "SN-1", status: "READY_TO_SHIP", amount: 10 });
    s = await summary(store);
    expect(Number(s.by.shopee!.sold_amount)).toBe(10);
    expect(Number(s.by.mercadolivre!.sold_amount)).toBe(0);
    expect(s.total).toBe(10);

    // Reimportar e avançar o status do mesmo pedido não soma de novo.
    await importOrder(store.shopee.id, { id: "SN-1", status: "SHIPPED", amount: 10 });
    expect((await summary(store)).total).toBe(10);

    // Acabou de vender R$ 20 no Mercado Livre.
    await importOrder(store.ml.id, { id: "2000001", status: "paid", amount: 20 });
    s = await summary(store);
    expect(Number(s.by.mercadolivre!.sold_amount)).toBe(20);
    expect(Number(s.by.mercadolivre!.sold_count)).toBe(1);
    expect(s.total).toBe(30);

    // Mais uma de R$ 10 no Mercado Livre: 40.
    await importOrder(store.ml.id, { id: "2000002", status: "paid", amount: 10 });
    expect((await summary(store)).total).toBe(40);

    // Cancelada: sai da soma.
    await importOrder(store.ml.id, { id: "2000002", status: "cancelled", amount: 10 });
    expect((await summary(store)).total).toBe(30);
  });

  it("loja online e PDV entram na mesma soma; pedido online pendente ou cancelado não entra", async () => {
    const store = await newStore("canais");
    await onlineOrder(store.tenantId, "PAID", 15.5);
    await onlineOrder(store.tenantId, "DELIVERED", 4.5);
    await onlineOrder(store.tenantId, "PENDING", 100);
    await onlineOrder(store.tenantId, "CANCELLED", 100);
    await pdvSale(store, 7);
    await importOrder(store.shopee.id, { id: "SN-2", status: "COMPLETED", amount: 3 });
    const s = await summary(store);
    expect(Number(s.by.online!.sold_amount)).toBe(20);
    expect(Number(s.by.online!.sold_count)).toBe(2);
    expect(Number(s.by.pdv!.sold_amount)).toBe(7);
    expect(s.total).toBe(30);
    expect(s.by.pdv!.last_sale_at).not.toBeNull();
  });

  it("revisão fica à parte, não pago e outra moeda ficam fora", async () => {
    const store = await newStore("revisao");
    await importOrder(store.shopee.id, { id: "SN-3", status: "IN_CANCEL", amount: 50 });
    await importOrder(store.shopee.id, { id: "SN-4", status: "UNPAID", amount: 70 });
    await importOrder(store.ml.id, { id: "2000003", status: "paid", amount: 90, currency: "USD" });
    await importOrder(store.ml.id, { id: "2000004", status: "partially_refunded", amount: 11 });
    const s = await summary(store);
    expect(s.total).toBe(0);
    expect(Number(s.by.shopee!.review_amount)).toBe(50);
    expect(Number(s.by.mercadolivre!.review_amount)).toBe(11);
    expect(Number(s.by.mercadolivre!.other_currency_count)).toBe(1);
  });

  it("período: venda de 2 dias atrás conta em 7 dias, não em hoje", async () => {
    const store = await newStore("periodo");
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString();
    await importOrder(store.shopee.id, { id: "SN-5", status: "COMPLETED", amount: 12, paidAt: twoDaysAgo });
    await importOrder(store.shopee.id, { id: "SN-6", status: "COMPLETED", amount: 1 });
    expect((await summary(store, "today")).total).toBe(1);
    expect((await summary(store, "7d")).total).toBe(13);
    await expectPgError(summary(store, "ano"));
  });

  it("só quem tem reports.view, e só da própria loja", async () => {
    const store = await newStore("acesso");
    const other = await newStore("outra");
    const code = async (p: Promise<unknown>) => ((await expectPgError(p)) as Error & { code?: string }).code;
    expect(await code(summary(store, "today", store.managerId))).toBe("42501");
    expect(await code(summary(other, "today", store.ownerId))).toBe("42501");
    await expect(
      asActor({ role: "anon" }, (c) => c.query("select * from public.sales_summary($1, 'today')", [store.tenantId])),
    ).rejects.toMatchObject({ code: "42501" });
  });
});

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Sinal em tempo real (live_signals)", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  beforeAll(async () => {
    fx = await buildFixtures();
  });

  async function signal(tenantId: string, topic: string) {
    const { rows } = await withSuperuser((c) =>
      c.query<{ n: string }>("select count(*) as n from public.live_signals where tenant_id = $1 and topic = $2", [tenantId, topic]),
    );
    return Number(rows[0]!.n);
  }

  it("venda e estoque disparam o sinal; só quem pode ver recebe; ninguém escreve direto", async () => {
    const tag = randomUUID().slice(0, 8);
    const { tenantId, ownerId, viewerId } = await withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`sig-owner-${tag}@fixtures.test`]);
      const viewer = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`sig-viewer-${tag}@fixtures.test`]);
      const t = await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by) values ('Sinal', $1, $2) returning id", [
        `sinal-${tag}`,
        owner.rows[0]!.id,
      ]);
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [
        t.rows[0]!.id,
        owner.rows[0]!.id,
        fx.roleIds.OWNER,
        viewer.rows[0]!.id,
        fx.roleIds.MANAGER,
      ]);
      await giveUnlimitedPlan(c, [t.rows[0]!.id]);
      return { tenantId: t.rows[0]!.id, ownerId: owner.rows[0]!.id, viewerId: viewer.rows[0]!.id };
    });

    const connectionId = (
      await asActor(
        { role: "service_role" },
        (c) =>
          c.query<{ id: string }>(
            "select public.sales_channel_connect($1, 'shopee', $2, 'Conta', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id",
            [tenantId, `SIG-${tag}`],
          ),
        { commit: true },
      )
    ).rows[0]!.id;

    expect(await signal(tenantId, "sales")).toBe(0);
    const order = {
      external_order_id: "SN-SIG",
      external_status: "READY_TO_SHIP",
      currency: "BRL",
      total_amount: 10,
      paid_amount: 10,
      ordered_at: new Date().toISOString(),
      external_updated_at: new Date().toISOString(),
      external_closed_at: new Date().toISOString(),
      shipment_known: false,
      items: [{ external_item_id: "IT", external_variation_id: null, title: "X", quantity: 1, unit_price: 10 }],
    };
    await asActor(
      { role: "service_role" },
      (c) => c.query("select public.sales_channel_upsert_order($1, $2::jsonb)", [connectionId, JSON.stringify(order)]),
      { commit: true },
    );
    expect(await signal(tenantId, "sales")).toBe(1);
    // Reimportar sem mudança de status ou valor não gera sinal.
    await asActor(
      { role: "service_role" },
      (c) =>
        c.query("select public.sales_channel_upsert_order($1, $2::jsonb)", [
          connectionId,
          JSON.stringify({ ...order, external_updated_at: new Date(Date.now() + 1000).toISOString() }),
        ]),
      { commit: true },
    );
    expect(await signal(tenantId, "sales")).toBe(1);

    const productId = await withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Item', $2, 5, 'active') returning id",
        [tenantId, `item-${tag}`],
      );
      await c.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 3)", [tenantId, rows[0]!.id]);
      return rows[0]!.id;
    });
    const stockBefore = await signal(tenantId, "stock");
    expect(stockBefore).toBeGreaterThanOrEqual(1);
    await withSuperuser((c) => c.query("update public.product_inventory set stock_quantity = 2 where product_id = $1", [productId]));
    expect(await signal(tenantId, "stock")).toBe(stockBefore + 1);

    const visible = async (userId: string) =>
      (
        await asActor({ role: "authenticated", userId }, (c) =>
          c.query<{ topic: string }>("select distinct topic from public.live_signals where tenant_id = $1 order by topic", [tenantId]),
        )
      ).rows.map((r) => r.topic);
    expect(await visible(ownerId)).toEqual(["sales", "stock"]);
    // MANAGER vê estoque (products.view), não vendas (reports.view).
    expect(await visible(viewerId)).toEqual(["stock"]);

    const err = (await expectPgError(
      asActor({ role: "authenticated", userId: ownerId }, (c) =>
        c.query("insert into public.live_signals (tenant_id, topic) values ($1, 'sales')", [tenantId]),
      ),
    )) as Error & { code?: string };
    expect(err.code).toBe("42501");

    // Limpeza: só o service_role apaga, e só sinais com mais de 15 minutos.
    await withSuperuser((c) => c.query("update public.live_signals set created_at = now() - interval '1 hour' where tenant_id = $1 and topic = 'sales'", [tenantId]));
    const pruned = await asActor({ role: "service_role" }, (c) => c.query<{ n: number }>("select public.prune_live_signals() as n"), { commit: true });
    expect(pruned.rows[0]!.n).toBeGreaterThanOrEqual(1);
    expect(await signal(tenantId, "sales")).toBe(0);
    expect(await signal(tenantId, "stock")).toBeGreaterThanOrEqual(2);
    await expect(
      asActor({ role: "authenticated", userId: ownerId }, (c) => c.query("select public.prune_live_signals()")),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
