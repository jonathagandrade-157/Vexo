import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

/**
 * JON-222 Vendas 1 — cupom de desconto no banco. O servidor decide tudo:
 * o checkout recebe só o código; desconto, limites e datas vêm do banco.
 * Concorrência com conexões independentes do pool, como em
 * checkout-concurrency.test.ts: uma conexão extra segura a linha do cupom
 * até as duas compras estarem bloqueadas nela.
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

interface CheckoutResult {
  orderId: string;
  created: boolean;
}

interface CouponInput {
  code: string;
  kind: "percent" | "fixed" | "free_shipping";
  percentOff?: number | null;
  amountOff?: number | null;
  minSubtotal?: number;
  startsLocal?: string | null;
  endsLocal?: string | null;
  usageLimit?: number | null;
  perCustomerLimit?: number | null;
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Cupom de desconto", { timeout: 30_000 }, () => {
  let fx: Fixtures;
  let shippingMethodId: string;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (client) => {
      await giveUnlimitedPlan(client, [fx.tenantA, fx.tenantB]);
      await client.query("update public.shipping_settings set enabled = false where tenant_id in ($1, $2)", [fx.tenantA, fx.tenantB]);
      const { rows } = await client.query<{ id: string }>(
        "insert into public.shipping_methods (tenant_id, name, price, status) values ($1, 'Entrega cupom', 20, 'active') returning id",
        [fx.tenantA],
      );
      shippingMethodId = rows[0]!.id;
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  const code = (label: string) => `${label}${runId}`.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 30);

  function createCoupon(input: CouponInput, userId = fx.userAManager, tenantId = fx.tenantA, client?: PoolClient) {
    const run = (c: PoolClient) =>
      c.query<{ id: string }>(
        "select public.coupon_create($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as id",
        [
          tenantId,
          input.code,
          input.kind,
          input.percentOff ?? null,
          input.amountOff ?? null,
          input.minSubtotal ?? 0,
          input.startsLocal ?? null,
          input.endsLocal ?? null,
          input.usageLimit ?? null,
          input.perCustomerLimit ?? null,
        ],
      );
    if (client) return run(client).then((r) => r.rows[0]!.id);
    return asActor({ role: "authenticated", userId }, run, { commit: true }).then((r) => r.rows[0]!.id);
  }

  async function createProduct(price: number, stock: number, tenantId = fx.tenantA): Promise<string> {
    return withSuperuser(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        "insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, $4, 'active') returning id",
        [tenantId, `Cupom ${runId}`, `cupom-${runId}-${randomUUID().slice(0, 8)}`, price],
      );
      await client.query("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [
        tenantId,
        rows[0]!.id,
        stock,
      ]);
      return rows[0]!.id;
    });
  }

  async function createCart(productId: string, quantity = 1, tenantId = fx.tenantA) {
    const cartId = randomUUID();
    const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await asActor(
      { role: "service_role" },
      async (client) => {
        await client.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenantId, ownerHash]);
        await client.query("insert into public.cart_items (cart_id, tenant_id, product_id, quantity) values ($1, $2, $3, $4)", [
          cartId,
          tenantId,
          productId,
          quantity,
        ]);
      },
      { commit: true },
    );
    return { cartId, ownerHash, tenantId };
  }

  type Cart = Awaited<ReturnType<typeof createCart>>;

  function checkoutSql(
    client: PoolClient,
    cart: Cart,
    email: string,
    couponCode: string | null,
    options: { shipping?: boolean; channel?: "gateway" | "external" } = {},
  ) {
    const channel = options.channel ?? "external";
    return client.query<{ result: CheckoutResult }>(
      `select public.checkout_cart_secure_v2(
         $1::uuid, $2::uuid, $3::text, 'Cliente cupom', $4::text, '+5511999999999',
         $5::jsonb, 'whatsapp', $6::text, $7::text, null::numeric,
         $8::text, $9::uuid, $10::numeric, null::text, null::text, null::numeric, null::integer,
         $11::text
       ) as result`,
      [
        cart.tenantId,
        cart.cartId,
        cart.ownerHash,
        email,
        JSON.stringify(ADDRESS),
        channel,
        channel === "external" ? "pix" : null,
        options.shipping ? "method" : "none",
        options.shipping ? shippingMethodId : null,
        options.shipping ? 20 : null,
        couponCode,
      ],
    );
  }

  async function checkout(cart: Cart, email: string, couponCode: string | null, options: { shipping?: boolean; channel?: "gateway" | "external" } = {}) {
    const { rows } = await asActor({ role: "service_role" }, (client) => checkoutSql(client, cart, email, couponCode, options), { commit: true });
    return rows[0]!.result;
  }

  async function order(orderId: string) {
    const { rows } = await withSuperuser((client) =>
      client.query<{
        subtotal: string;
        discount_total: string;
        shipping_total: string;
        total: string;
        coupon_code: string | null;
        coupon_shipping_discount: string;
      }>("select subtotal, discount_total, shipping_total, total, coupon_code, coupon_shipping_discount from public.orders where id = $1", [orderId]),
    );
    return rows[0]!;
  }

  async function usesOf(couponId: string) {
    const { rows } = await withSuperuser((client) =>
      client.query<{ uses_count: number }>("select uses_count from public.coupons where id = $1", [couponId]),
    );
    return rows[0]!.uses_count;
  }

  async function check(codeValue: string, subtotal: number, email: string | null = null, tenantId = fx.tenantA) {
    const { rows } = await asActor({ role: "service_role" }, (client) =>
      client.query<{ result: { status: string; discount?: number; code?: string } }>("select public.coupon_check($1, $2, $3, $4) as result", [
        tenantId,
        codeValue,
        subtotal,
        email,
      ]),
    );
    return rows[0]!.result;
  }

  describe("painel", () => {
    it("gerente cria com código normalizado e datas de São Paulo; código repetido é recusado", async () => {
      const value = code("verao");
      const id = await createCoupon({
        code: `  ${value.toLowerCase()} `,
        kind: "percent",
        percentOff: 10,
        startsLocal: "2026-12-01T00:00",
        endsLocal: "2026-12-31T23:59",
      });
      const { rows } = await withSuperuser((client) =>
        client.query<{ code: string; starts: string; ends: string }>(
          "select code, to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as starts, to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as ends from public.coupons where id = $1",
          [id],
        ),
      );
      // São Paulo é UTC-3 o ano todo (sem horário de verão desde 2019).
      expect(rows[0]).toEqual({ code: value, starts: "2026-12-01 03:00", ends: "2027-01-01 02:59" });
      const error = await expectPgError(createCoupon({ code: value, kind: "fixed", amountOff: 5 }));
      expect(error.message).toMatch(/coupons_tenant_code_key/);
    });

    it("sem permissão ou de outra loja não cria; plano sem cupom não cria nem reativa, mas pausa", async () => {
      expect((await expectPgError(createCoupon({ code: code("fora"), kind: "fixed", amountOff: 5 }, fx.userBOwner))).message).toMatch(/insufficient permission/);
      const id = await createCoupon({ code: code("plano"), kind: "fixed", amountOff: 5 });
      const basic = await withSuperuser(async (client) => {
        const { rows } = await client.query<{ id: string }>("select id from public.plans where slug = 'basic'");
        await client.query("update public.subscriptions set plan_id = $2 where tenant_id = $1", [fx.tenantA, rows[0]!.id]);
        return rows[0]!.id;
      });
      try {
        expect(basic).toBeTruthy();
        expect((await expectPgError(createCoupon({ code: code("basico"), kind: "fixed", amountOff: 5 }))).message).toMatch(/not included in the current plan/);
        await asActor({ role: "authenticated", userId: fx.userAManager }, (c) => c.query("select public.coupon_set_status($1, $2, 'paused')", [fx.tenantA, id]), {
          commit: true,
        });
        const reactivate = asActor({ role: "authenticated", userId: fx.userAManager }, (c) =>
          c.query("select public.coupon_set_status($1, $2, 'active')", [fx.tenantA, id]),
        );
        expect((await expectPgError(reactivate)).message).toMatch(/not included in the current plan/);
        // Loja sem o recurso: nenhum código vale no checkout, nem os já criados.
        expect((await check(code("plano"), 100)).status).toBe("invalid");
      } finally {
        await withSuperuser((client) => giveUnlimitedPlan(client, [fx.tenantA]));
      }
    });

    it("isolamento: outra loja não lê os cupons nem o relatório", async () => {
      await createCoupon({ code: code("isolado"), kind: "fixed", amountOff: 5 });
      const { rows } = await asActor({ role: "authenticated", userId: fx.userBOwner }, (c) =>
        c.query("select id from public.coupons where tenant_id = $1", [fx.tenantA]),
      );
      expect(rows).toHaveLength(0);
      const report = asActor({ role: "authenticated", userId: fx.userBOwner }, (c) => c.query("select * from public.coupon_report($1)", [fx.tenantA]));
      expect((await expectPgError(report)).message).toMatch(/insufficient permission/);
    });
  });

  describe("regra do desconto", () => {
    it("percentual arredonda uma vez em centavos; fixo nunca passa do subtotal; maiúsculas não importam", async () => {
      await createCoupon({ code: code("quinze"), kind: "percent", percentOff: 15 });
      // 33,33 × 15% = 4,9995 → 5,00 (um arredondamento, no total, não por item).
      expect(await check(code("quinze").toLowerCase(), 33.33)).toMatchObject({ status: "ok", discount: 5 });
      await createCoupon({ code: code("cem"), kind: "fixed", amountOff: 100 });
      expect(await check(code("cem"), 40)).toMatchObject({ status: "ok", discount: 40 });
    });

    it("mínimo, validade, pausa, esgotado e cupom de outra loja", async () => {
      await createCoupon({ code: code("minimo"), kind: "fixed", amountOff: 10, minSubtotal: 100 });
      expect((await check(code("minimo"), 99.99)).status).toBe("minimum_not_met");
      expect((await check(code("minimo"), 100)).status).toBe("ok");

      await createCoupon({ code: code("vencido"), kind: "fixed", amountOff: 10, startsLocal: "2020-01-01T00:00", endsLocal: "2020-01-31T23:59" });
      expect((await check(code("vencido"), 50)).status).toBe("expired");
      await createCoupon({ code: code("futuro"), kind: "fixed", amountOff: 10, startsLocal: "2099-01-01T00:00" });
      expect((await check(code("futuro"), 50)).status).toBe("not_started");

      const paused = await createCoupon({ code: code("pausado"), kind: "fixed", amountOff: 10 });
      await asActor({ role: "authenticated", userId: fx.userAManager }, (c) => c.query("select public.coupon_set_status($1, $2, 'paused')", [fx.tenantA, paused]), {
        commit: true,
      });
      // Pausado responde igual a inexistente: nada sobre o cupom é revelado.
      expect(await check(code("pausado"), 50)).toEqual({ status: "invalid" });
      expect(await check("NAOEXISTE", 50)).toEqual({ status: "invalid" });

      await createCoupon({ code: code("dalojab"), kind: "fixed", amountOff: 10 }, fx.userBOwner, fx.tenantB);
      expect(await check(code("dalojab"), 50)).toEqual({ status: "invalid" });
      expect((await check(code("dalojab"), 50, null, fx.tenantB)).status).toBe("ok");
    });
  });

  describe("checkout", () => {
    it("percentual com frete: o pedido guarda desconto e total = subtotal + frete − desconto", async () => {
      await createCoupon({ code: code("dez"), kind: "percent", percentOff: 10 });
      const product = await createProduct(45.5, 5);
      const cart = await createCart(product, 2);
      const result = await checkout(cart, `dez-${runId}@example.com`, code("dez").toLowerCase(), { shipping: true });
      expect(await order(result.orderId)).toEqual({
        subtotal: "91.00",
        discount_total: "9.10",
        shipping_total: "20.00",
        total: "101.90",
        coupon_code: code("dez"),
        coupon_shipping_discount: "0.00",
      });
    });

    it("frete grátis zera o frete cobrado e guarda o valor; sem frete a cobrar é recusado sem criar pedido", async () => {
      await createCoupon({ code: code("frete"), kind: "free_shipping" });
      const product = await createProduct(30, 5);
      const withShipping = await checkout(await createCart(product), `frete-${runId}@example.com`, code("frete"), { shipping: true });
      expect(await order(withShipping.orderId)).toMatchObject({ subtotal: "30.00", discount_total: "0.00", shipping_total: "0.00", total: "30.00", coupon_shipping_discount: "20.00" });

      const cart = await createCart(product);
      const error = await expectPgError(checkout(cart, `frete2-${runId}@example.com`, code("frete")));
      expect(error.message).toBe("coupon_no_shipping");
      const { rows } = await withSuperuser((c) => c.query("select checkout_order_id from public.carts where id = $1", [cart.cartId]));
      expect(rows[0]!.checkout_order_id).toBeNull();
    });

    it("cupom que zeraria um pedido a pagar online é recusado; com pagamento combinado na entrega vale", async () => {
      await createCoupon({ code: code("tudo"), kind: "percent", percentOff: 100 });
      const product = await createProduct(25, 5);
      expect((await expectPgError(checkout(await createCart(product), `zero-${runId}@example.com`, code("tudo"), { channel: "gateway" }))).message).toBe(
        "coupon_zero_total",
      );
      const ok = await checkout(await createCart(product), `zero2-${runId}@example.com`, code("tudo"));
      expect(await order(ok.orderId)).toMatchObject({ discount_total: "25.00", total: "0.00" });
    });

    it("cupom de outra loja no checkout: recusado como inválido, sem pedido nem uso", async () => {
      const couponB = await createCoupon({ code: code("checkoutb"), kind: "fixed", amountOff: 10 }, fx.userBOwner, fx.tenantB);
      const product = await createProduct(50, 5);
      const error = await expectPgError(checkout(await createCart(product), `b-${runId}@example.com`, code("checkoutb")));
      expect(error.message).toBe("coupon_invalid");
      expect(await usesOf(couponB)).toBe(0);
    });

    it("limite por cliente conta pelo e-mail normalizado", async () => {
      await createCoupon({ code: code("umporcliente"), kind: "fixed", amountOff: 5, perCustomerLimit: 1 });
      const product = await createProduct(50, 5);
      await checkout(await createCart(product), `Cliente-${runId}@Example.com`, code("umporcliente"));
      const again = await expectPgError(checkout(await createCart(product), ` cliente-${runId}@example.com `, code("umporcliente")));
      expect(again.message).toBe("coupon_customer_limit");
      await checkout(await createCart(product), `outra-${runId}@example.com`, code("umporcliente"));
    });

    it("checkout antigo (sem cupom) continua igual", async () => {
      const product = await createProduct(12, 5);
      const cart = await createCart(product);
      const { rows } = await asActor(
        { role: "service_role" },
        (client) =>
          client.query<{ result: CheckoutResult }>(
            `select public.checkout_cart_secure($1::uuid, $2::uuid, $3::text, 'Cliente', $4::text, '+5511999999999', $5::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
               'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer) as result`,
            [cart.tenantId, cart.cartId, cart.ownerHash, `antigo-${runId}@example.com`, JSON.stringify(ADDRESS)],
          ),
        { commit: true },
      );
      expect(await order(rows[0]!.result.orderId)).toMatchObject({ subtotal: "12.00", discount_total: "0.00", total: "12.00", coupon_code: null });
    });
  });

  describe("concorrência e cancelamento", () => {
    /** Segura a linha do cupom numa conexão própria até `release()`. */
    async function holdCoupon(couponId: string) {
      const holder = await pool.connect();
      await holder.query("begin");
      await holder.query("select id from public.coupons where id = $1 for update", [couponId]);
      const { rows } = await holder.query<{ pid: number }>("select pg_backend_pid() as pid");
      return {
        pid: rows[0]!.pid,
        async release() {
          await holder.query("rollback").catch(() => {});
          holder.release();
        },
      };
    }

    async function waitUntilBlocked(holderPid: number, expected: number) {
      const deadline = Date.now() + 15_000;
      for (;;) {
        const { rows } = await withSuperuser((client) =>
          client.query<{ total: number }>(
            `with recursive chain(pid) as (
               select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))
               union
               select a.pid from pg_stat_activity a join chain c on c.pid = any(pg_blocking_pids(a.pid))
             )
             select count(distinct pid)::int as total from chain`,
            [holderPid],
          ),
        );
        if (rows[0]!.total >= expected) return;
        if (Date.now() > deadline) throw new Error(`only ${rows[0]!.total}/${expected} transactions reached the lock`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }

    it("dois compradores disputam o último uso: um pedido com desconto, o outro recusado sem resíduo", async () => {
      const couponId = await createCoupon({ code: code("ultimo"), kind: "fixed", amountOff: 10, usageLimit: 1 });
      const product = await createProduct(50, 5);
      const carts = [await createCart(product), await createCart(product)];
      const lock = await holdCoupon(couponId);
      const attempts = carts.map((cart, index) =>
        checkout(cart, `ultimo-${runId}-${index}@example.com`, code("ultimo")).then(
          (value) => ({ ok: true as const, value }),
          (error: Error) => ({ ok: false as const, error }),
        ),
      );
      try {
        await waitUntilBlocked(lock.pid, carts.length);
      } finally {
        await lock.release();
      }
      const results = await Promise.all(attempts);
      const winners = results.filter((r) => r.ok);
      const losers = results.filter((r) => !r.ok);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(losers[0]!.ok ? "" : losers[0]!.error.message).toBe("coupon_sold_out");
      expect(await usesOf(couponId)).toBe(1);
      expect(await order(winners[0]!.ok ? winners[0]!.value.orderId : "")).toMatchObject({ discount_total: "10.00", total: "40.00" });

      // O perdedor não deixa pedido, item nem estoque reservado.
      const loserCart = carts[results.findIndex((r) => !r.ok)]!;
      const { rows } = await withSuperuser((c) =>
        c.query<{ checkout_order_id: string | null; stock: number; redemptions: number }>(
          `select (select checkout_order_id from public.carts where id = $1) as checkout_order_id,
                  (select stock_quantity from public.product_inventory where product_id = $2) as stock,
                  (select count(*)::int from public.coupon_redemptions where coupon_id = $3) as redemptions`,
          [loserCart.cartId, product, couponId],
        ),
      );
      expect(rows[0]).toEqual({ checkout_order_id: null, stock: 4, redemptions: 1 });
    });

    it("cancelado sem pagamento libera o uso; cancelado depois de pago mantém", async () => {
      const couponId = await createCoupon({ code: code("libera"), kind: "fixed", amountOff: 5, usageLimit: 1 });
      const product = await createProduct(50, 5);
      const first = await checkout(await createCart(product), `libera-${runId}@example.com`, code("libera"));
      expect(await usesOf(couponId)).toBe(1);
      expect((await check(code("libera"), 50)).status).toBe("sold_out");

      await asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("select public.update_order_status($1, $2, 'CANCELLED')", [fx.tenantA, first.orderId]), {
        commit: true,
      });
      expect(await usesOf(couponId)).toBe(0);
      const { rows } = await withSuperuser((c) =>
        c.query<{ status: string }>("select status from public.coupon_redemptions where order_id = $1", [first.orderId]),
      );
      expect(rows[0]!.status).toBe("released");

      // Liberado, vale de novo. Este segundo pedido é pago e depois cancelado: o uso fica.
      const second = await checkout(await createCart(product), `libera2-${runId}@example.com`, code("libera"));
      await withSuperuser((c) => c.query("update public.orders set status = 'PAID', payment_status = 'APPROVED' where id = $1", [second.orderId]));
      await asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("select public.update_order_status($1, $2, 'CANCELLED')", [fx.tenantA, second.orderId]), {
        commit: true,
      });
      expect(await usesOf(couponId)).toBe(1);
    });

    it("relatório: usos reservados e vendas pagas com o cupom", async () => {
      const couponId = await createCoupon({ code: code("relatorio"), kind: "fixed", amountOff: 10 });
      const product = await createProduct(60, 10);
      const paid = await checkout(await createCart(product), `rel1-${runId}@example.com`, code("relatorio"));
      await checkout(await createCart(product), `rel2-${runId}@example.com`, code("relatorio"));
      await withSuperuser((c) => c.query("update public.orders set status = 'PAID', payment_status = 'APPROVED' where id = $1", [paid.orderId]));
      const { rows } = await asActor({ role: "authenticated", userId: fx.userAManager }, (c) =>
        c.query(
          "select reserved_uses, paid_orders, paid_total::text, paid_discount::text, awaiting_orders, awaiting_total::text from public.coupon_report($1) where coupon_id = $2",
          [fx.tenantA, couponId],
        ),
      );
      expect(rows[0]).toEqual({
        reserved_uses: 2,
        paid_orders: 1,
        paid_total: "50.00",
        paid_discount: "10.00",
        awaiting_orders: 1,
        awaiting_total: "50.00",
      });
    });

    it("usos presos em pedidos não pagos: a loja vê aguardando pagamento e amplia o limite; nunca abaixo dos usos", async () => {
      const couponCode = code("preso");
      const couponId = await createCoupon({ code: couponCode, kind: "fixed", amountOff: 5, usageLimit: 1, endsLocal: "2027-01-31T23:59" });
      const product = await createProduct(40, 10);
      await checkout(await createCart(product), `preso1-${runId}@example.com`, couponCode); // nunca pago
      expect((await check(couponCode, 40)).status).toBe("sold_out");

      const update = (userId: string, usageLimit: number | null, perCustomer: number | null, endsLocal: string | null) =>
        asActor(
          { role: "authenticated", userId },
          (c) => c.query("select public.coupon_update_limits($1, $2, $3, $4, $5)", [fx.tenantA, couponId, usageLimit, perCustomer, endsLocal]),
          { commit: true },
        );
      expect((await expectPgError(update(fx.userAManager, 0, null, null))).message).toMatch(/coupon_limit_below_uses/);
      expect((await expectPgError(update(fx.userBOwner, 5, null, null))).message).toMatch(/insufficient permission/);
      await update(fx.userAManager, 2, 1, "2027-02-28T23:59");
      expect((await check(couponCode, 40)).status).toBe("ok");

      const { rows } = await withSuperuser((c) =>
        c.query("select code, kind, amount_off::text, usage_limit, per_customer_limit, ends_at = '2027-03-01 02:59:00+00'::timestamptz as ends_ok from public.coupons where id = $1", [couponId]),
      );
      expect(rows[0]).toEqual({ code: couponCode, kind: "fixed", amount_off: "5.00", usage_limit: 2, per_customer_limit: 1, ends_ok: true });

      // Sem limite total (null) também vale.
      await update(fx.userAManager, null, null, null);
      expect((await withSuperuser((c) => c.query("select usage_limit, ends_at from public.coupons where id = $1", [couponId]))).rows[0]).toEqual({
        usage_limit: null,
        ends_at: null,
      });
    });

    it("auditoria: criar, alterar, pausar e reativar ficam registrados", async () => {
      const couponId = await createCoupon({ code: code("audit"), kind: "percent", percentOff: 5 });
      const as = (sql: string, params: unknown[]) => asActor({ role: "authenticated", userId: fx.userAManager }, (c) => c.query(sql, params), { commit: true });
      await as("select public.coupon_update_limits($1, $2, 10, null, null)", [fx.tenantA, couponId]);
      await as("select public.coupon_set_status($1, $2, 'paused')", [fx.tenantA, couponId]);
      await as("select public.coupon_set_status($1, $2, 'active')", [fx.tenantA, couponId]);
      const { rows } = await withSuperuser((c) =>
        c.query<{ action: string; actor_user_id: string }>(
          "select action, actor_user_id from public.audit_logs where tenant_id = $1 and resource_type = 'coupons' and resource_id = $2 order by created_at, action",
          [fx.tenantA, couponId],
        ),
      );
      expect(rows.map((r) => r.action)).toEqual(["COUPON_CREATED", "COUPON_UPDATED", "COUPON_PAUSED", "COUPON_ACTIVATED"]);
      expect(new Set(rows.map((r) => r.actor_user_id))).toEqual(new Set([fx.userAManager]));
    });
  });

  describe("estado da assinatura", () => {
    it("painel e checkout aceitam cupom exatamente nos mesmos estados (past_due como ativo; trial vencido não)", async () => {
      const activeCode = code("assin");
      await createCoupon({ code: activeCode, kind: "percent", percentOff: 10 });
      const cases: Array<{ label: string; status: string; trial?: "active" | "expired"; tenantStatus?: string; expected: boolean }> = [
        { label: "active", status: "active", expected: true },
        { label: "past_due", status: "past_due", expected: true },
        { label: "trialing com trial ativo", status: "trialing", trial: "active", expected: true },
        { label: "trialing com trial vencido", status: "trialing", trial: "expired", expected: false },
        { label: "suspended", status: "suspended", expected: false },
        { label: "cancelled", status: "cancelled", expected: false },
        { label: "active com loja suspensa", status: "active", tenantStatus: "suspended", expected: false },
      ];
      const results: Record<string, { panel: boolean; checkout: boolean }> = {};
      // Só um admin da plataforma muda tenants.status (trigger); o MASTER de teste faz isso.
      const setTenantStatus = (status: string) =>
        asActor({ role: "authenticated", userId: fx.userMaster }, (c) => c.query("update public.tenants set status = $2 where id = $1", [fx.tenantA, status]), {
          commit: true,
        });
      try {
        for (const [index, item] of cases.entries()) {
          await withSuperuser(async (c) => {
            await c.query("update public.subscriptions set status = $2 where tenant_id = $1", [fx.tenantA, item.status]);
            await c.query("delete from public.trial_records where tenant_id = $1", [fx.tenantA]);
            if (item.trial) {
              await c.query(
                "insert into public.trial_records (tenant_id, started_at, ends_at, status) values ($1, now() - interval '40 days', now() + ($2 || ' days')::interval, $3)",
                [fx.tenantA, item.trial === "active" ? "5" : "-10", item.trial === "active" ? "active" : "expired"],
              );
            }
          });
          await setTenantStatus(item.tenantStatus ?? "active");
          const panel = await createCoupon({ code: code(`assin${index}x`), kind: "fixed", amountOff: 1 }).then(
            () => true,
            () => false,
          );
          const checkout = (await check(activeCode, 50)).status === "ok";
          results[item.label] = { panel, checkout };
        }
      } finally {
        await withSuperuser(async (c) => {
          await c.query("update public.subscriptions set status = 'active' where tenant_id = $1", [fx.tenantA]);
          await c.query("delete from public.trial_records where tenant_id = $1", [fx.tenantA]);
        });
        await setTenantStatus("active");
      }
      expect(results).toEqual(Object.fromEntries(cases.map((item) => [item.label, { panel: item.expected, checkout: item.expected }])));
    });
  });

  it("cupom gravado no carrinho: só o servidor escreve (anon e usuário logado não alcançam carts) e o formato é o do código", async () => {
    const cart = await createCart(await createProduct(10, 5), 1);
    for (const actor of [{ role: "anon" as const }, { role: "authenticated" as const, userId: fx.userAOwner }]) {
      const err = await expectPgError(asActor(actor, (c) => c.query("update public.carts set coupon_code = 'ADIVINHA1' where id = $1", [cart.cartId])));
      expect(err.message).toMatch(/permission denied/);
    }
    const bad = await expectPgError(asActor({ role: "service_role" }, (c) => c.query("update public.carts set coupon_code = 'x y' where id = $1", [cart.cartId])));
    expect(bad.message).toMatch(/check constraint/);
    await asActor({ role: "service_role" }, (c) => c.query("update public.carts set coupon_code = 'VALIDO10' where id = $1", [cart.cartId]));
  });

  describe("leitores do desconto", () => {
    async function multiCart(lines: Array<{ price: number; quantity: number }>) {
      const cart = await createCart(await createProduct(lines[0]!.price, 50), lines[0]!.quantity);
      for (const line of lines.slice(1)) {
        const productId = await createProduct(line.price, 50);
        await asActor(
          { role: "service_role" },
          (c) => c.query("insert into public.cart_items (cart_id, tenant_id, product_id, quantity) values ($1, $2, $3, $4)", [cart.cartId, cart.tenantId, productId, line.quantity]),
          { commit: true },
        );
      }
      return cart;
    }

    async function approve(orderId: string) {
      const { rows } = await withSuperuser((c) => c.query<{ total: string }>("select total::text from public.orders where id = $1", [orderId]));
      const total = rows[0]!.total;
      await asActor({ role: "service_role" }, (c) => c.query("select create_payment_for_order($1, $2, 'mercadopago')", [fx.tenantA, orderId]), { commit: true });
      await asActor({ role: "service_role" }, (c) => c.query("select apply_payment_update($1, $2, 'mercadopago', $3, 'APPROVED', 'pix', $4)", [fx.tenantA, orderId, `ext-${orderId}`, total]), {
        commit: true,
      });
      return Number(total);
    }

    type FiscalItem = { quantity: number; unit_cents: number; discount_cents: number };
    async function fiscalDocument(orderId: string) {
      const { rows } = await withSuperuser((c) => c.query<{ order_number: string }>("select order_number from public.orders where id = $1", [orderId]));
      const { rows: doc } = await asActor(
        { role: "authenticated", userId: fx.userAOwner },
        (c) =>
          c.query<{ r: { document: { total_cents: number; items: FiscalItem[] } } }>("select public.fiscal_prepare_document($1, 'site_order', $2, null, null) as r", [
            fx.tenantA,
            rows[0]!.order_number,
          ]),
        { commit: true },
      );
      return doc[0]!.r.document;
    }

    it("fiscal: desconto rateado por item, soma exata, nenhum item negativo, centavos que não dividem", async () => {
      const couponCode = code("fiscal");
      await createCoupon({ code: couponCode, kind: "percent", percentOff: 33.33 });
      const cart = await multiCart([
        { price: 10.01, quantity: 3 },
        { price: 7.77, quantity: 1 },
        { price: 0.99, quantity: 2 },
      ]);
      const placed = await checkout(cart, `fiscal-${runId}@example.com`, couponCode);
      const placedOrder = await order(placed.orderId);
      expect([placedOrder.subtotal, placedOrder.discount_total]).toEqual(["39.78", "13.26"]); // 39,78 × 33,33% = 13,2587 → 13,26
      await approve(placed.orderId);

      const doc = await fiscalDocument(placed.orderId);
      const gross = doc.items.map((item) => item.unit_cents * item.quantity);
      const shares = doc.items.map((item) => item.discount_cents);
      expect(shares.reduce((a, b) => a + b, 0)).toBe(1326);
      shares.forEach((share, i) => {
        expect(Number.isInteger(share)).toBe(true);
        expect(share).toBeGreaterThanOrEqual(0);
        expect(share).toBeLessThanOrEqual(gross[i]!);
        expect(Math.abs(share - (1326 * gross[i]!) / 3978)).toBeLessThan(1); // proporcional, no máximo 1 centavo de diferença
      });
      expect(doc.total_cents).toBe(3978 - 1326);
    });

    it("fiscal: 3 itens iguais de R$ 10,00 com desconto de R$ 10,00 dão 333, 333 e 334 centavos (inteiros)", async () => {
      const couponCode = code("terco");
      await createCoupon({ code: couponCode, kind: "fixed", amountOff: 10 });
      const cart = await multiCart([
        { price: 10, quantity: 1 },
        { price: 10, quantity: 1 },
        { price: 10, quantity: 1 },
      ]);
      const placed = await checkout(cart, `terco-${runId}@example.com`, couponCode);
      expect((await order(placed.orderId)).discount_total).toBe("10.00");
      await approve(placed.orderId);

      const doc = await fiscalDocument(placed.orderId);
      const shares = doc.items.map((item) => item.discount_cents);
      shares.forEach((share) => expect(Number.isInteger(share)).toBe(true));
      expect(shares).toEqual([333, 333, 334]);
      expect(doc.total_cents).toBe(2000);
    });

    it("fiscal e ERP sem cupom: valores de hoje (rateio 0, total = soma dos itens)", async () => {
      const cart = await multiCart([
        { price: 10.01, quantity: 3 },
        { price: 0.99, quantity: 2 },
      ]);
      const placed = await checkout(cart, `semcupom-${runId}@example.com`, null);
      await approve(placed.orderId);
      const doc = await fiscalDocument(placed.orderId);
      expect(doc.items.map((item) => item.discount_cents)).toEqual([0, 0]);
      expect(doc.total_cents).toBe(3003 + 198);
    });

    it("ERP: documento de venda fecha a conta com desconto e frete (itens − desconto + frete = total)", async () => {
      const couponCode = code("erp");
      await createCoupon({ code: couponCode, kind: "fixed", amountOff: 7.5 });
      const cart = await multiCart([
        { price: 19.9, quantity: 2 },
        { price: 5.05, quantity: 1 },
      ]);
      const placed = await checkout(cart, `erp-${runId}@example.com`, couponCode, { shipping: true });
      const { rows } = await withSuperuser((c) =>
        c.query<{ doc: { total_cents: number; discount_cents: number; shipping_cents: number; coupon_code: string; items: Array<{ quantity: number; unit_price_cents: number }> } }>(
          `select private.erp_sale_document(jsonb_populate_record(null::public.erp_sync_records,
             jsonb_build_object('source_type', 'site_order', 'source_id', $1::text, 'idem_key', 'erp-teste'))) as doc`,
          [placed.orderId],
        ),
      );
      const doc = rows[0]!.doc;
      const items = doc.items.reduce((sum, item) => sum + item.unit_price_cents * item.quantity, 0);
      expect({ items, discount: doc.discount_cents, shipping: doc.shipping_cents, total: doc.total_cents, code: doc.coupon_code }).toEqual({
        items: 4485,
        discount: 750,
        shipping: 2000,
        total: 4485 - 750 + 2000,
        code: couponCode,
      });
    });

    it("confirmação (página e e-mail): lê o desconto gravado no pedido", async () => {
      const couponCode = code("email");
      await createCoupon({ code: couponCode, kind: "percent", percentOff: 10 });
      const placed = await checkout(await multiCart([{ price: 45.5, quantity: 2 }]), `email-${runId}@example.com`, couponCode);
      const { rows } = await asActor({ role: "service_role" }, (c) =>
        c.query<{ r: { subtotal: number; discountTotal: number; total: number } }>("select public.get_order_confirmation($1, $2) as r", [fx.tenantA, placed.orderId]),
      );
      expect([Number(rows[0]!.r.subtotal), Number(rows[0]!.r.discountTotal), Number(rows[0]!.r.total)]).toEqual([91, 9.1, 81.9]);
    });

    it("reembolso do pedido do site com cupom: estorna só o que foi pago, sem o frete não cobrado", async () => {
      const couponCode = code("reembolso");
      await createCoupon({ code: couponCode, kind: "free_shipping" });
      const cart = await multiCart([{ price: 30.01, quantity: 3 }]);
      const placed = await checkout(cart, `reembolso-${runId}@example.com`, couponCode, { shipping: true, channel: "gateway" });
      expect(await order(placed.orderId)).toMatchObject({ subtotal: "90.03", shipping_total: "0.00", coupon_shipping_discount: "20.00", total: "90.03" });

      // Valor divergente do total líquido (preço cheio + frete) não é aplicado: o pedido segue sem pagamento.
      await asActor({ role: "service_role" }, (c) => c.query("select apply_payment_update($1, $2, 'mercadopago', 'ext-x', 'APPROVED', 'pix', 110.03)", [fx.tenantA, placed.orderId]), {
        commit: true,
      });
      expect((await withSuperuser((c) => c.query("select payment_status from public.orders where id = $1", [placed.orderId]))).rows[0]).toEqual({ payment_status: "PENDING" });

      const paid = await approve(placed.orderId);
      await asActor({ role: "service_role" }, (c) => c.query("select apply_payment_update($1, $2, 'mercadopago', $3, 'REFUNDED', 'pix', $4)", [fx.tenantA, placed.orderId, `ext-${placed.orderId}`, paid]), {
        commit: true,
      });
      // O estorno é integral do pagamento (refundPayment sem valor), e o pagamento é o total líquido: 90,03, sem os 20,00 de frete.
      // (O título financeiro do pedido do site não é conferido aqui: o checkout não gera título hoje, achado relatado à parte.)
      const { rows } = await withSuperuser((c) =>
        c.query<{ payment: string; payment_status: string; order_status: string; margin: string }>(
          `select (select amount::text from public.payments where order_id = $1) as payment,
                  (select status from public.payments where order_id = $1) as payment_status,
                  (select payment_status from public.orders where id = $1) as order_status,
                  (select status from public.sale_margins where source_type = 'site_order' and source_id = $1) as margin`,
          [placed.orderId],
        ),
      );
      expect(rows[0]).toEqual({ payment: "90.03", payment_status: "REFUNDED", order_status: "REFUNDED", margin: "refunded" });
    });
  });
});
