import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

/**
 * JON-222 — conta a receber do pedido criado pelo checkout real.
 *
 * create_order_from_cart insere o pedido com total 0 e grava o total (e o
 * frete) depois, na mesma transação. O título agora nasce no commit, relendo
 * o pedido: um título por pedido, com valor igual a orders.total. Todos os
 * pedidos daqui passam por checkout_cart_secure, nunca por INSERT direto.
 */

const runId = randomUUID().slice(0, 8);
const ADDRESS = {
  zip: "01310100",
  street: "Av. Paulista",
  number: "1000",
  complement: null,
  neighborhood: "Bela Vista",
  city: "São Paulo",
  state: "SP",
};

type Channel = "gateway" | "external";

interface Title {
  count: number;
  amount_cents: string | null;
  paid_cents: string | null;
  status: string | null;
  settlements: number;
  settled_cents: string;
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Financeiro do pedido do checkout (JON-222)", { timeout: 30_000 }, () => {
  let fx: Fixtures;
  let productId: string;
  let shippingMethodId: string;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (client) => {
      await giveUnlimitedPlan(client, [fx.tenantA]);
      await client.query("update public.shipping_settings set enabled = false where tenant_id = $1", [fx.tenantA]);
      const { rows } = await client.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Produto financeiro', $2, 45.5, 'active') returning id",
        [fx.tenantA, `produto-financeiro-${runId}`],
      );
      productId = rows[0]!.id;
      await client.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, 1000)", [
        fx.tenantA,
        productId,
      ]);
      const method = await client.query<{ id: string }>(
        "insert into public.shipping_methods (tenant_id, name, price, status) values ($1, 'Entrega financeiro', 19.9, 'active') returning id",
        [fx.tenantA],
      );
      shippingMethodId = method.rows[0]!.id;
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  /** Carrinho com 2 unidades (R$ 91,00) e a compra pelo checkout, na conexão dada. */
  async function checkoutWith(client: PoolClient, channel: Channel, shipping: boolean, couponCode: string | null = null) {
    const cartId = randomUUID();
    const ownerHash = randomUUID().replace(/-/g, "").padEnd(64, "0");
    await client.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, fx.tenantA, ownerHash]);
    await client.query("insert into public.cart_items (cart_id, tenant_id, product_id, quantity) values ($1, $2, $3, 2)", [
      cartId,
      fx.tenantA,
      productId,
    ]);
    const { rows } = await client.query<{ result: { orderId: string } }>(
      `select public.${couponCode ? "checkout_cart_secure_v2" : "checkout_cart_secure"}(
         $1::uuid, $2::uuid, $3::text, 'Cliente Sintético', 'cliente@example.test', '+5511912345678',
         $4::jsonb, $5::text, $6::text, $7::text, null::numeric,
         $8::text, $9::uuid, $10::numeric, null::text, null::text, null::numeric, null::integer${couponCode ? ", $11::text" : ""}
       ) as result`,
      [
        fx.tenantA,
        cartId,
        ownerHash,
        JSON.stringify(ADDRESS),
        channel === "gateway" ? "vexo_checkout" : "whatsapp",
        channel,
        channel === "external" ? "pix" : null,
        shipping ? "method" : "none",
        shipping ? shippingMethodId : null,
        shipping ? 19.9 : null,
        ...(couponCode ? [couponCode] : []),
      ],
    );
    const orderId = rows[0]!.result.orderId;
    if (channel === "gateway") {
      await client.query("select public.create_payment_for_order($1, $2, 'mercadopago')", [fx.tenantA, orderId]);
      await client.query("select public.attach_payment_preference($1, $2, $3)", [fx.tenantA, orderId, `pref-${randomUUID()}`]);
    }
    return orderId;
  }

  function checkout(channel: Channel, shipping = false, couponCode: string | null = null) {
    return asActor({ role: "service_role" }, (client) => checkoutWith(client, channel, shipping, couponCode), { commit: true });
  }

  async function totalOf(orderId: string) {
    const { rows } = await withSuperuser((c) => c.query<{ total: string }>("select total::text from public.orders where id = $1", [orderId]));
    return Number(rows[0]!.total);
  }

  /** Notificação do Mercado Pago com o valor do pedido (apply_payment_update ignora valor diferente). */
  async function notify(orderId: string, externalId: string, status: string, client?: PoolClient) {
    const amount = client
      ? Number((await client.query<{ total: string }>("select total::text from public.orders where id = $1", [orderId])).rows[0]!.total)
      : await totalOf(orderId);
    const sql = "select public.apply_payment_update($1, $2, 'mercadopago', $3, $4, 'pix', $5)";
    const params = [fx.tenantA, orderId, externalId, status, amount];
    if (client) return client.query(sql, params);
    return asActor({ role: "service_role" }, (c) => c.query(sql, params), { commit: true });
  }

  const merchantCancel = (orderId: string) =>
    asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("select public.update_order_status($1, $2, 'CANCELLED', null)", [fx.tenantA, orderId]), {
      commit: true,
    });

  const merchantConfirm = (orderId: string) =>
    asActor(
      { role: "authenticated", userId: fx.userAOwner },
      (c) => c.query("select public.confirm_external_payment($1, $2, 'Pix conferido no extrato')", [fx.tenantA, orderId]),
      { commit: true },
    );

  async function title(orderId: string): Promise<Title> {
    const { rows } = await withSuperuser((c) =>
      c.query<Title>(
        `select count(t.id)::int as count, max(t.amount_cents)::text as amount_cents, max(t.paid_cents)::text as paid_cents, max(t.status) as status,
                (select count(*)::int from public.finance_settlements s join public.finance_titles x on x.id = s.title_id
                  where x.source_type = 'site_order' and x.source_id = $1) as settlements,
                (select coalesce(sum(s.amount_cents), 0)::text from public.finance_settlements s join public.finance_titles x on x.id = s.title_id
                  where x.source_type = 'site_order' and x.source_id = $1) as settled_cents
           from public.finance_titles t where t.source_type = 'site_order' and t.source_id = $1`,
        [orderId],
      ),
    );
    return rows[0]!;
  }

  /** Um título só, com o valor do pedido em centavos. */
  async function expectOneTitleMatchingTotal(orderId: string) {
    const t = await title(orderId);
    const cents = Math.round((await totalOf(orderId)) * 100);
    expect(t.count).toBe(1);
    expect(Number(t.amount_cents)).toBe(cents);
    return { t, cents };
  }

  // Cupom: o título e o ORDER_CREATED usam o total já com o desconto (e com o frete zerado no frete grátis).
  const COUPON_CASES = [
    { kind: "percent", label: "percentual de 10%", shipping: false, total: 81.9 },
    { kind: "fixed", label: "fixo de R$ 15,00", shipping: false, total: 76 },
    { kind: "free_shipping", label: "frete grátis", shipping: true, total: 91 },
  ] as const;
  for (const channel of ["gateway", "external"] as const) {
    for (const coupon of COUPON_CASES) {
      it(`cupom ${coupon.label} (${channel}): título = orders.total = R$ ${coupon.total.toFixed(2)} e ORDER_CREATED com o mesmo total`, async () => {
        const code = `FIN${coupon.kind.slice(0, 3).toUpperCase()}${channel.slice(0, 3).toUpperCase()}${runId.slice(0, 6).toUpperCase()}`;
        await withSuperuser((c) =>
          c.query(
            `insert into public.coupons (tenant_id, code, kind, percent_off, amount_off)
             values ($1, $2, $3, $4, $5)`,
            [fx.tenantA, code, coupon.kind, coupon.kind === "percent" ? 10 : null, coupon.kind === "fixed" ? 15 : null],
          ),
        );
        const orderId = await checkout(channel, coupon.shipping, code);
        expect(await totalOf(orderId)).toBe(coupon.total);
        const { t } = await expectOneTitleMatchingTotal(orderId);
        expect(Number(t.amount_cents)).toBe(Math.round(coupon.total * 100));
        expect(t.status).toBe("open");
        const audit = await withSuperuser((c) =>
          c.query<{ total: string }>(
            "select (after->>'total') as total from public.audit_logs where tenant_id = $1 and resource_id = $2 and action = 'ORDER_CREATED'",
            [fx.tenantA, orderId],
          ),
        );
        expect(audit.rows).toHaveLength(1);
        expect(Number(audit.rows[0]!.total)).toBe(coupon.total);
      });
    }
  }

  it("sem frete: o título nasce aberto com o total do pedido (R$ 91,00)", async () => {
    const id = await checkout("gateway");
    expect(await totalOf(id)).toBe(91);
    const { t } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "open", paid_cents: "0", settlements: 0 });
  });

  it("com frete: o título inclui o frete (R$ 91,00 + R$ 19,90)", async () => {
    const id = await checkout("external", true);
    expect(await totalOf(id)).toBe(110.9);
    const { t } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "open", amount_cents: "11090" });
  });

  it("gateway: criado, pago e estornado; notificação repetida não duplica", async () => {
    const id = await checkout("gateway", true);
    const ext = `mp-${randomUUID()}`;
    await notify(id, ext, "APPROVED");
    await notify(id, ext, "APPROVED");
    const { t, cents } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "paid", settlements: 1 });
    expect(Number(t.paid_cents)).toBe(cents);

    await notify(id, ext, "REFUNDED");
    await notify(id, ext, "REFUNDED");
    expect(await title(id)).toMatchObject({ count: 1, status: "cancelled", paid_cents: "0", settlements: 2, settled_cents: "0" });
  });

  it("external: criado e confirmado pelo lojista; a confirmação repetida não duplica", async () => {
    const id = await checkout("external");
    expect((await title(id)).status).toBe("open");
    await merchantConfirm(id);
    await merchantConfirm(id);
    const { t, cents } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "paid", settlements: 1 });
    expect(Number(t.paid_cents)).toBe(cents);
  });

  it("recusado, nova tentativa e pago: um título, liquidado uma vez", async () => {
    const id = await checkout("gateway");
    await notify(id, `mp-${randomUUID()}`, "REJECTED");
    expect(await title(id)).toMatchObject({ count: 1, status: "cancelled", settlements: 0 });
    const retry = `mp-${randomUUID()}`;
    await notify(id, retry, "PENDING");
    expect(await title(id)).toMatchObject({ count: 1, status: "open", settlements: 0 });
    await notify(id, retry, "APPROVED");
    const { t } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "paid", settlements: 1 });
  });

  it("criado e aprovado na mesma transação: o título nasce já liquidado", async () => {
    const id = await asActor(
      { role: "service_role" },
      async (client) => {
        const orderId = await checkoutWith(client, "gateway", true);
        await notify(orderId, `mp-${randomUUID()}`, "APPROVED", client);
        return orderId;
      },
      { commit: true },
    );
    const { t, cents } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "paid", settlements: 1 });
    expect(Number(t.paid_cents)).toBe(cents);
  });

  it.each<Channel>(["gateway", "external"])("cancelado sem pagamento (%s): o título não fica aberto", async (channel) => {
    const id = await checkout(channel);
    await merchantCancel(id);
    expect(await title(id)).toMatchObject({ count: 1, status: "cancelled", paid_cents: "0", settlements: 0 });
  });

  it("external cancelado e confirmado depois: o dinheiro entrou, o título reabre e liquida", async () => {
    const id = await checkout("external");
    await merchantCancel(id);
    await merchantConfirm(id);
    const { t } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "paid", settlements: 1 });
  });

  it("pago e depois cancelado pelo lojista: o título segue liquidado (o valor foi recebido)", async () => {
    const id = await checkout("gateway");
    await notify(id, `mp-${randomUUID()}`, "APPROVED");
    await merchantCancel(id);
    expect(await title(id)).toMatchObject({ count: 1, status: "paid", settlements: 1 });
  });

  it("pedido sem título (criado antes desta correção) e pago depois: a aprovação cria e liquida", async () => {
    const id = await checkout("gateway", true);
    await withSuperuser((c) => c.query("delete from public.finance_titles where source_type = 'site_order' and source_id = $1", [id]));
    expect((await title(id)).count).toBe(0);
    await notify(id, `mp-${randomUUID()}`, "APPROVED");
    const { t, cents } = await expectOneTitleMatchingTotal(id);
    expect(t).toMatchObject({ status: "paid", settlements: 1 });
    expect(Number(t.paid_cents)).toBe(cents);
  });

  it("pedido sem título cancelado sem pagamento: nada é criado (sem título aberto)", async () => {
    const id = await checkout("external");
    await withSuperuser((c) => c.query("delete from public.finance_titles where source_type = 'site_order' and source_id = $1", [id]));
    await merchantCancel(id);
    expect((await title(id)).count).toBe(0);
  });
});
