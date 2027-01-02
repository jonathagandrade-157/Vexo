/**
 * JON-222 "Meus pedidos": código por e-mail e sessão do comprador.
 *
 * As tabelas e funções são só do servidor (service_role). Aqui: permissões,
 * código só para quem tem pedido, uso único, vencido, tentativas, navegador
 * errado, outra loja, limpeza, cascata da loja e a lista sem rua nem número.
 */
import { createHash, randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

import { asActor, withSuperuser } from "./helpers/db";
import { buildFixtures, type Fixtures } from "./helpers/fixtures";

const ADDRESS = { zip: "01310-100", street: "Rua Sintética", number: "10", neighborhood: "Centro", city: "São Paulo", state: "SP" };
const hex = (value: string) => createHash("sha256").update(value).digest("hex");

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Meus pedidos do comprador (JON-222)", () => {
  let fx: Fixtures;

  const service = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    asActor({ role: "service_role" }, (c) => c.query(sql, params), { commit: true }).then((r) => r.rows as T[]);

  const issue = async (tenantId: string, email: string, browser = "browser-1", code = "123456", ttl = 600) =>
    (await service<{ ok: boolean }>("select public.buyer_login_code_issue($1, $2, $3, $4, $5) as ok", [tenantId, email, hex(browser), hex(code), ttl]))[0]!.ok;

  const verify = async (tenantId: string, email: string, browser = "browser-1", code = "123456", ttl = 30 * 24 * 3600) =>
    (await service<{ r: { status: string; session_id?: string } }>("select public.buyer_login_code_verify($1, $2, $3, $4, $5, $6) as r", [
      tenantId,
      email,
      hex(browser),
      hex(code),
      hex(`token-${randomUUID()}`),
      ttl,
    ]))[0]!.r;

  const codesFor = (tenantId: string, email: string) =>
    withSuperuser(async (c) => (await c.query("select * from public.buyer_login_codes where tenant_id = $1 and email = $2", [tenantId, email])).rows);

  async function newOrder(tenantId: string, email: string, items: string[] = []) {
    return withSuperuser(async (c) => {
      const { rows } = await c.query<{ id: string }>(
        `insert into public.orders (tenant_id, order_number, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
         values ($1, $2, 'Cliente Sintético', $3, '11912345678', $4, 120, 120) returning id`,
        [tenantId, `PED${randomUUID().slice(0, 8)}`, email, ADDRESS],
      );
      const orderId = rows[0]!.id;
      for (const [index, name] of items.entries()) {
        await c.query(
          `insert into public.order_items (order_id, tenant_id, product_id, product_name, product_slug, quantity, unit_price, subtotal)
           values ($1, $2, null, $3, $4, 1, 40, 40)`,
          [orderId, tenantId, name, `item-${index}`],
        );
      }
      return orderId;
    });
  }

  const freshEmail = () => `comprador-${randomUUID().slice(0, 8)}@example.test`;

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  it("só service_role: anon e lojista não leem as tabelas nem chamam as funções", async () => {
    const email = freshEmail();
    for (const actor of [{ role: "anon" as const }, { role: "authenticated" as const, userId: fx.userAOwner }]) {
      for (const table of ["buyer_login_codes", "buyer_sessions"]) {
        await expect(asActor(actor, (c) => c.query(`select 1 from public.${table}`))).rejects.toThrow(/permission denied/);
      }
      await expect(asActor(actor, (c) => c.query("select public.buyer_login_code_issue($1, $2, $3, $4, 600)", [fx.tenantA, email, hex("b"), hex("c")]))).rejects.toThrow(/permission denied/);
      await expect(asActor(actor, (c) => c.query("select public.buyer_login_code_verify($1, $2, $3, $4, $5, 600)", [fx.tenantA, email, hex("b"), hex("c"), hex("t")]))).rejects.toThrow(/permission denied/);
      await expect(asActor(actor, (c) => c.query("select public.buyer_orders_page($1, $2, 20, 0)", [fx.tenantA, email]))).rejects.toThrow(/permission denied/);
      await expect(asActor(actor, (c) => c.query("select public.buyer_access_forget($1, $2)", [fx.tenantA, email]))).rejects.toThrow(/permission denied/);
    }
  });

  it("e-mail sem pedido na loja: devolve false e não grava nada; com pedido, um único código por navegador vale", async () => {
    const email = freshEmail();
    expect(await issue(fx.tenantA, email)).toBe(false);
    expect(await codesFor(fx.tenantA, email)).toHaveLength(0);

    await newOrder(fx.tenantA, email.toUpperCase());
    expect(await issue(fx.tenantA, email, "browser-1", "111111")).toBe(true);
    expect(await issue(fx.tenantA, email, "browser-1", "222222")).toBe(true);
    const codes = await codesFor(fx.tenantA, email);
    expect(codes).toHaveLength(1);
    expect(codes[0]!.code_hash).toBe(hex("222222"));
    expect((await verify(fx.tenantA, email, "browser-1", "111111")).status).toBe("invalid");
  });

  it("acerto cria a sessão e apaga o código; reutilizar o mesmo código não vale", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    await issue(fx.tenantA, email);
    const ok = await verify(fx.tenantA, email);
    expect(ok.status).toBe("ok");
    const sessions = await withSuperuser(async (c) => (await c.query("select * from public.buyer_sessions where id = $1", [ok.session_id])).rows);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.email).toBe(email);
    expect(sessions[0]!.tenant_id).toBe(fx.tenantA);
    expect(new Date(sessions[0]!.expires_at).getTime() - new Date(sessions[0]!.created_at).getTime()).toBe(30 * 24 * 3600 * 1000);
    expect(await codesFor(fx.tenantA, email)).toHaveLength(0);
    expect((await verify(fx.tenantA, email)).status).toBe("invalid");
  });

  it("código vencido: expired, e some", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    await issue(fx.tenantA, email);
    await withSuperuser((c) => c.query("update public.buyer_login_codes set expires_at = now() - interval '1 second' where email = $1", [email]));
    expect((await verify(fx.tenantA, email)).status).toBe("expired");
    expect(await codesFor(fx.tenantA, email)).toHaveLength(0);
  });

  it("5 erros travam o código, mesmo que o 6º esteja certo", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    await issue(fx.tenantA, email);
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      expect((await verify(fx.tenantA, email, "browser-1", "000000")).status).toBe("invalid");
    }
    expect((await verify(fx.tenantA, email, "browser-1", "000000")).status).toBe("locked");
    expect((await verify(fx.tenantA, email, "browser-1", "123456")).status).toBe("locked");
    expect((await codesFor(fx.tenantA, email))[0]!.attempts).toBe(5);
  });

  it("outro navegador não atrapalha: B pede código e erra 5 vezes, e o código de A continua valendo", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    expect(await issue(fx.tenantA, email, "browser-A", "123456")).toBe(true);
    expect(await issue(fx.tenantA, email, "browser-B", "654321")).toBe(true);
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await verify(fx.tenantA, email, "browser-B", "000000");
    }
    expect((await verify(fx.tenantA, email, "browser-B", "654321")).status).toBe("locked");
    // Palpite do código de A vindo de um terceiro navegador, sem código próprio: não acha nada e não soma tentativa em A.
    expect((await verify(fx.tenantA, email, "browser-C", "123456")).status).toBe("invalid");
    const codes = await codesFor(fx.tenantA, email);
    expect(codes.find((code) => code.browser_hash === hex("browser-A"))!.attempts).toBe(0);
    expect((await verify(fx.tenantA, email, "browser-A", "123456")).status).toBe("ok");
  });

  it("um código por loja + e-mail + navegador garantido no banco", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    await issue(fx.tenantA, email, "browser-1", "111111");
    await expect(
      withSuperuser((c) =>
        c.query("insert into public.buyer_login_codes (tenant_id, email, browser_hash, code_hash, expires_at) values ($1, $2, $3, $4, now() + interval '5 minutes')", [
          fx.tenantA,
          email,
          hex("browser-1"),
          hex("999999"),
        ]),
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("sem pedido e com pedido: os erros que a tela mostra iguais vêm do banco como invalid, expired ou locked", async () => {
    // A tela e a resposta são as mesmas para os três (features/buyer-orders/actions.ts); aqui só a origem de cada um.
    const without = freshEmail();
    expect(await issue(fx.tenantA, without)).toBe(false);
    expect((await verify(fx.tenantA, without, "browser-1", "123456")).status).toBe("invalid");
    const withOrder = freshEmail();
    await newOrder(fx.tenantA, withOrder);
    await issue(fx.tenantA, withOrder);
    expect((await verify(fx.tenantA, withOrder, "browser-1", "000000")).status).toBe("invalid");
  });

  it("esquecer o comprador: apaga códigos e sessões desse e-mail só nessa loja", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    await newOrder(fx.tenantB, email);
    await issue(fx.tenantA, email);
    expect((await verify(fx.tenantA, email)).status).toBe("ok");
    await issue(fx.tenantA, email, "browser-2");
    await issue(fx.tenantB, email);
    const removed = await service<{ n: number }>("select public.buyer_access_forget($1, $2) as n", [fx.tenantA, email.toUpperCase()]);
    expect(removed[0]!.n).toBe(1);
    expect(await codesFor(fx.tenantA, email)).toHaveLength(0);
    expect(await codesFor(fx.tenantB, email)).toHaveLength(1);
    const sessions = await withSuperuser(async (c) => (await c.query("select 1 from public.buyer_sessions where tenant_id = $1 and email = $2", [fx.tenantA, email])).rows);
    expect(sessions).toHaveLength(0);
  });

  it("código de uma loja não abre outra", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    await newOrder(fx.tenantB, email);
    await issue(fx.tenantA, email);
    expect((await verify(fx.tenantB, email)).status).toBe("invalid");
    expect((await verify(fx.tenantA, email)).status).toBe("ok");
  });

  it("recusa e-mail não normalizado, validade fora do intervalo e sessão acima de 30 dias", async () => {
    await expect(issue(fx.tenantA, " Pessoa@Example.test ")).rejects.toThrow(/e-mail não normalizado/);
    await expect(issue(fx.tenantA, freshEmail(), "b", "c", 3600)).rejects.toThrow(/validade fora do intervalo/);
    await expect(verify(fx.tenantA, freshEmail(), "b", "c", 31 * 24 * 3600)).rejects.toThrow(/validade da sessão/);
  });

  it("limpeza: códigos vencidos e sessões vencidas ou encerradas somem no próximo pedido de código", async () => {
    const email = freshEmail();
    await newOrder(fx.tenantA, email);
    await issue(fx.tenantA, email);
    const { session_id: live } = await verify(fx.tenantA, email);
    await issue(fx.tenantA, email);
    const { session_id: revoked } = await verify(fx.tenantA, email);
    const stale = freshEmail();
    await newOrder(fx.tenantB, stale);
    await issue(fx.tenantB, stale);
    const ids = await withSuperuser(async (c) => {
      await c.query("update public.buyer_sessions set revoked_at = now() where id = $1", [revoked]);
      const expired = await c.query<{ id: string }>(
        `insert into public.buyer_sessions (tenant_id, email, token_hash, created_at, expires_at)
         values ($1, $2, $3, now() - interval '31 days', now() - interval '1 day') returning id`,
        [fx.tenantA, email, hex("old")],
      );
      await c.query("update public.buyer_login_codes set expires_at = now() - interval '1 minute' where email = $1", [stale]);
      return { expired: expired.rows[0]!.id };
    });

    await issue(fx.tenantA, freshEmail());

    const left = await withSuperuser(async (c) => (await c.query<{ id: string }>("select id from public.buyer_sessions where id = any($1)", [[live, revoked, ids.expired]])).rows.map((r) => r.id));
    expect(left).toEqual([live]);
    expect(await codesFor(fx.tenantB, stale)).toHaveLength(0);
  });

  it("loja apagada leva junto códigos e sessões (on delete cascade)", async () => {
    // Nenhuma loja deste banco pode ser apagada de fato: criar a loja já grava em audit_logs, que é só de inclusão.
    // Então a garantia é conferida no catálogo.
    const rules = await withSuperuser(async (c) =>
      (
        await c.query<{ table: string; rule: string }>(
          `select conrelid::regclass::text as table, confdeltype as rule from pg_constraint
           where contype = 'f' and confrelid = 'public.tenants'::regclass and conrelid in ('public.buyer_login_codes'::regclass, 'public.buyer_sessions'::regclass)
           order by 1`,
        )
      ).rows,
    );
    expect(rules).toEqual([
      { table: "buyer_login_codes", rule: "c" },
      { table: "buyer_sessions", rule: "c" },
    ]);
  });

  it("lista: só da loja e do e-mail (sem diferenciar maiúsculas), paginada, sem rua nem número", async () => {
    const email = freshEmail();
    const first = await newOrder(fx.tenantA, email, ["Camiseta", "Boné", "Meia", "Cinto"]);
    const second = await newOrder(fx.tenantA, ` ${email.toUpperCase()} `);
    await newOrder(fx.tenantA, freshEmail());
    await newOrder(fx.tenantB, email);

    const page = async (limit: number, offset: number) =>
      (await service<{ p: { total: number; orders: Record<string, unknown>[] } }>("select public.buyer_orders_page($1, $2, $3, $4) as p", [fx.tenantA, email, limit, offset]))[0]!.p;

    const all = await page(20, 0);
    expect(all.total).toBe(2);
    expect(all.orders.map((o) => o.id)).toEqual([second, first]);
    const firstOrder = all.orders[1]!;
    expect(firstOrder).toMatchObject({ city: "São Paulo", state: "SP", zip_prefix: "01310", item_count: 4, status: "PENDING", payment_status: "PENDING" });
    expect((firstOrder.items as { name: string }[]).map((i) => i.name)).toEqual(["Camiseta", "Boné", "Meia"]);
    expect(JSON.stringify(all)).not.toContain("Rua Sintética");
    expect(JSON.stringify(all)).not.toContain("Centro");
    expect(JSON.stringify(all)).not.toContain("11912345678");

    const secondPage = await page(1, 1);
    expect(secondPage.total).toBe(2);
    expect(secondPage.orders.map((o) => o.id)).toEqual([first]);
  });
});
