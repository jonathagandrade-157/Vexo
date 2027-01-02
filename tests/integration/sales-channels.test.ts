/**
 * Canais de venda — o que só o Postgres real prova (migration
 * 20261222120000_sales_channels.sql):
 * - isolamento entre lojas por RLS (conexões, pedidos, itens, execuções);
 * - tabela de credenciais sem acesso nenhum para a equipe;
 * - funções de escrita executáveis só por service_role;
 * - chave única do pedido externo: reimportar e importar em paralelo nunca duplica;
 * - versão mais antiga não regride status; cancelamento atualiza;
 * - uma execução em andamento por conexão, retomada e sucesso só no fim;
 * - conta externa não pode ser usada por duas lojas.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, expectPgError, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, type Fixtures } from "./helpers/fixtures";

function orderPayload(id: string, status: string, updatedAt: string, items = 1) {
  return {
    external_order_id: id,
    external_status: status,
    vexo_status: status === "cancelled" ? "CANCELLED" : status === "paid" ? "PAID" : "PENDING",
    currency: "BRL",
    total_amount: 149.9,
    paid_amount: 149.9,
    ordered_at: "2026-12-20T13:15:00.000Z",
    external_updated_at: updatedAt,
    items: Array.from({ length: items }, (_, i) => ({
      external_item_id: `MLB${i}`,
      seller_sku: "CAM-PRETA-M",
      title: "Camiseta básica",
      variation_label: "Cor: Preta · Tamanho: M",
      quantity: 1,
      unit_price: 149.9,
    })),
  };
}

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Canais de venda (marketplaces)", () => {
  let fx: Fixtures;

  beforeAll(async () => {
    fx = await buildFixtures();
  });

  afterAll(async () => {
    await pool.end();
  });

  async function connect(tenantId: string, account: string, channel = "mercadolivre"): Promise<string> {
    const { rows } = await asActor(
      { role: "service_role" },
      (c) =>
        c.query<{ id: string }>(
          "select public.sales_channel_connect($1, $2, $3, 'LOJA_TESTE', 'MLB', 'access-secret', 'refresh-secret', now() + interval '6 hours', now() + interval '180 days') as id",
          [tenantId, channel, account],
        ),
      { commit: true },
    );
    return rows[0]!.id;
  }

  async function upsert(connectionId: string, payload: unknown): Promise<string> {
    const { rows } = await asActor(
      { role: "service_role" },
      (c) => c.query<{ r: string }>("select public.sales_channel_upsert_order($1, $2::jsonb) as r", [connectionId, JSON.stringify(payload)]),
      { commit: true },
    );
    return rows[0]!.r;
  }

  /**
   * Limpa só as contas deste arquivo (IDs numéricos fixos). Outros arquivos
   * de integração usam contas próprias no mesmo banco e rodam em paralelo.
   */
  async function reset() {
    await withSuperuser(async (c) => {
      const mine = "external_account_id ~ '^[0-9]+$'";
      const myOrders = `select id from public.sales_channel_orders where ${mine}`;
      // Movimentos, linhas e eventos de estoque (migration 20261222180000) referenciam os pedidos.
      await c.query(`delete from public.sales_channel_stock_movements where order_id in (${myOrders})`);
      await c.query(`delete from public.sales_channel_stock_events where order_id in (${myOrders})`);
      await c.query(`delete from public.sales_channel_stock_lines where order_id in (${myOrders})`);
      await c.query(`delete from public.sales_channel_orders where ${mine}`);
      const myConnections = `select id from public.sales_channel_connections where ${mine}`;
      await c.query(`delete from public.sales_channel_sync_runs where connection_id in (${myConnections})`);
      await c.query(`delete from public.sales_channel_stock_activations where connection_id in (${myConnections})`);
      await c.query(`select private.sales_channel_drop_credentials(id) from public.sales_channel_connections where ${mine}`);
      await c.query(`delete from public.sales_channel_connections where ${mine}`);
    });
  }

  it("conecta, grava tokens só no Vault e a equipe da própria loja vê a conexão sem nenhum token", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1001");

    const vaultRows = await withSuperuser((c) =>
      c.query(
        "select d.decrypted_secret from public.sales_channel_credentials sc join vault.decrypted_secrets d on d.id in (sc.access_token_secret_id, sc.refresh_token_secret_id) where sc.connection_id = $1 order by 1",
        [connectionId],
      ),
    );
    expect(vaultRows.rows.map((r) => r.decrypted_secret)).toEqual(["access-secret", "refresh-secret"]);

    const asOwner = await asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("select * from public.sales_channel_connections"));
    expect(asOwner.rows).toHaveLength(1);
    expect(JSON.stringify(asOwner.rows[0])).not.toContain("secret");

    const asManager = await asActor({ role: "authenticated", userId: fx.userAManager }, (c) => c.query("select id from public.sales_channel_connections"));
    expect(asManager.rows).toHaveLength(1);
  });

  it("outra loja e usuário de fora não veem a conexão nem os pedidos da loja A", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1002");
    await upsert(connectionId, orderPayload("O-1", "paid", "2026-12-20T14:00:00.000Z"));

    for (const userId of [fx.userBOwner, fx.userOutsider]) {
      const conns = await asActor({ role: "authenticated", userId }, (c) => c.query("select id from public.sales_channel_connections"));
      const orders = await asActor({ role: "authenticated", userId }, (c) => c.query("select id from public.sales_channel_orders"));
      const items = await asActor({ role: "authenticated", userId }, (c) => c.query("select id from public.sales_channel_order_items"));
      const runs = await asActor({ role: "authenticated", userId }, (c) => c.query("select id from public.sales_channel_sync_runs"));
      expect(conns.rows).toHaveLength(0);
      expect(orders.rows).toHaveLength(0);
      expect(items.rows).toHaveLength(0);
      expect(runs.rows).toHaveLength(0);
    }

    const ownerA = await asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("select external_order_id from public.sales_channel_orders"));
    expect(ownerA.rows.map((r) => r.external_order_id)).toEqual(["O-1"]);
  });

  it("equipe autenticada nunca lê credenciais nem executa funções de escrita", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1003");

    const credentials = await expectPgError(
      asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query("select * from public.sales_channel_credentials")),
    );
    expect(credentials.message).toMatch(/permission denied/);

    for (const sql of [
      ["select * from public.sales_channel_get_credentials($1)", [connectionId]],
      ["select public.sales_channel_upsert_order($1, '{}'::jsonb)", [connectionId]],
      ["select public.sales_channel_disconnect($1, $2, 'disconnected', null)", [connectionId, fx.tenantA]],
      ["select * from public.sales_channel_acquire_refresh_lease($1, 60, 60)", [connectionId]],
      ["select * from public.sales_channel_start_sync($1, 'manual', now(), now(), 0, 60)", [connectionId]],
      [
        "select public.sales_channel_connect($1, 'mercadolivre', '9999', null, null, 'a', 'r', null, null)",
        [fx.tenantA],
      ],
    ] as const) {
      const err = await expectPgError(asActor({ role: "authenticated", userId: fx.userAOwner }, (c) => c.query(sql[0], [...sql[1]])));
      expect(err.message).toMatch(/permission denied/);
    }

    const insert = await expectPgError(
      asActor({ role: "authenticated", userId: fx.userAOwner }, (c) =>
        c.query(
          "insert into public.sales_channel_orders (tenant_id, connection_id, channel, external_account_id, external_order_id, external_status, ordered_at) values ($1, $2, 'mercadolivre', '1003', 'X', 'paid', now())",
          [fx.tenantA, connectionId],
        ),
      ),
    );
    expect(insert.message).toMatch(/permission denied/);

    const anon = await expectPgError(asActor({ role: "anon" }, (c) => c.query("select * from public.sales_channel_get_credentials($1)", [connectionId])));
    expect(anon.message).toMatch(/permission denied/);
  });

  it("a mesma conta externa não pode ser conectada por outra loja", async () => {
    await reset();
    await connect(fx.tenantA, "1004");
    const err = await expectPgError(connect(fx.tenantB, "1004"));
    expect(err.message).toMatch(/account_in_use/);
  });

  it("conta desconectada que já tem pedidos importados pela loja A continua bloqueada para a loja B", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1005");
    await upsert(connectionId, orderPayload("O-1", "paid", "2026-12-20T14:00:00.000Z"));
    await asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_disconnect($1, $2, 'disconnected', null)", [connectionId, fx.tenantA]), { commit: true });
    const err = await expectPgError(connect(fx.tenantB, "1005"));
    expect(err.message).toMatch(/account_in_use/);
  });

  it("reimportar o mesmo pedido atualiza a mesma linha, substitui os itens e atualiza o status", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1006");
    expect(await upsert(connectionId, orderPayload("O-1", "payment_required", "2026-12-20T14:00:00.000Z", 2))).toBe("inserted");
    expect(await upsert(connectionId, orderPayload("O-1", "paid", "2026-12-20T15:00:00.000Z", 1))).toBe("updated");
    expect(await upsert(connectionId, orderPayload("O-1", "cancelled", "2026-12-21T10:00:00.000Z", 1))).toBe("updated");

    const { rows } = await withSuperuser((c) =>
      c.query("select o.external_status, o.vexo_status, o.item_count, (select count(*)::int from public.sales_channel_order_items i where i.order_id = o.id) as items from public.sales_channel_orders o where external_order_id = 'O-1'"),
    );
    expect(rows).toEqual([{ external_status: "cancelled", vexo_status: "CANCELLED", item_count: 1, items: 1 }]);
  });

  it("versão mais antiga do pedido é ignorada (sincronizações fora de ordem não regridem status)", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1007");
    await upsert(connectionId, orderPayload("O-1", "cancelled", "2026-12-21T10:00:00.000Z"));
    expect(await upsert(connectionId, orderPayload("O-1", "paid", "2026-12-20T15:00:00.000Z"))).toBe("stale");
    const { rows } = await withSuperuser((c) => c.query("select external_status from public.sales_channel_orders where external_order_id = 'O-1'"));
    expect(rows).toEqual([{ external_status: "cancelled" }]);
  });

  it("duas sincronizações simultâneas importando o mesmo pedido criam uma única linha", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1008");
    const payload = JSON.stringify(orderPayload("O-PAR", "paid", "2026-12-20T14:00:00.000Z"));
    const a = await pool.connect();
    const b = await pool.connect();
    try {
      for (const c of [a, b]) {
        await c.query("begin");
        await c.query("set local role service_role");
        await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "service_role" })]);
      }
      const first = await a.query("select public.sales_channel_upsert_order($1, $2::jsonb) as r", [connectionId, payload]);
      const secondPromise = b.query("select public.sales_channel_upsert_order($1, $2::jsonb) as r", [connectionId, payload]);
      await new Promise((r) => setTimeout(r, 100));
      await a.query("commit");
      const second = await secondPromise;
      await b.query("commit");
      expect(first.rows[0].r).toBe("inserted");
      expect(second.rows[0].r).toBe("updated");
    } finally {
      a.release();
      b.release();
    }
    const { rows } = await withSuperuser((c) => c.query("select count(*)::int as n from public.sales_channel_orders where external_order_id = 'O-PAR'"));
    expect(rows[0].n).toBe(1);
  });

  it("execuções: uma por vez, falha mantém checkpoint e é retomada, sucesso só ao finalizar", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1009");
    const sr = { role: "service_role" } as const;

    const start = () =>
      asActor(sr, (c) => c.query("select * from public.sales_channel_start_sync($1, 'scheduled', now() - interval '30 days', now(), 3600, 600)", [connectionId]), { commit: true });

    const first = await start();
    expect(first.rows[0].outcome).toBe("started");
    const runId = first.rows[0].run_id;

    const concurrent = await start();
    expect(concurrent.rows[0].outcome).toBe("already_running");

    await asActor(sr, (c) => c.query(`select public.sales_channel_checkpoint_sync($1, '{"phase":"search","page":"50"}'::jsonb, 50, 0, 0, 1)`, [runId]), { commit: true });
    await asActor(sr, (c) => c.query("select public.sales_channel_finish_sync($1, 'failed', 'server_error')", [runId]), { commit: true });

    let conn = await withSuperuser((c) => c.query("select sync_status, sync_cursor, last_successful_sync_at, last_sync_error_code from public.sales_channel_connections where id = $1", [connectionId]));
    expect(conn.rows[0]).toMatchObject({ sync_status: "failed", sync_cursor: null, last_successful_sync_at: null, last_sync_error_code: "server_error" });

    const resumed = await start();
    expect(resumed.rows[0]).toMatchObject({ outcome: "resumed", run_id: runId, resumed: true });
    expect(resumed.rows[0].checkpoint).toEqual({ phase: "search", page: "50" });

    await asActor(sr, (c) => c.query("select public.sales_channel_finish_sync($1, 'succeeded', null)", [runId]), { commit: true });
    conn = await withSuperuser((c) => c.query("select sync_status, sync_cursor is not null as has_cursor, last_successful_sync_at is not null as has_success from public.sales_channel_connections where id = $1", [connectionId]));
    expect(conn.rows[0]).toEqual({ sync_status: "succeeded", has_cursor: true, has_success: true });

    const next = await start();
    expect(next.rows[0].outcome).toBe("started");
    expect(next.rows[0].run_id).not.toBe(runId);
  });

  it("lease de renovação é exclusivo: só uma de duas execuções reivindica", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1010");
    await withSuperuser((c) => c.query("update public.sales_channel_credentials set expires_at = now() + interval '1 minute' where connection_id = $1", [connectionId]));
    const claim = () =>
      asActor({ role: "service_role" }, (c) => c.query("select claimed, reason, refresh_token from public.sales_channel_acquire_refresh_lease($1, 300, 60)", [connectionId]), { commit: true });
    const [a, b] = await Promise.all([claim(), claim()]);
    const claimed = [a.rows[0], b.rows[0]].filter((r) => r.claimed);
    expect(claimed).toHaveLength(1);
    expect(claimed[0].refresh_token).toBe("refresh-secret");
    expect([a.rows[0].reason, b.rows[0].reason].sort()).toEqual(["already_refreshing", "claimed"]);
  });

  it("desconectar apaga os tokens do Vault, mantém os pedidos e bloqueia novas importações", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1011");
    await upsert(connectionId, orderPayload("O-1", "paid", "2026-12-20T14:00:00.000Z"));
    const secretIds = await withSuperuser((c) => c.query("select access_token_secret_id, refresh_token_secret_id from public.sales_channel_credentials where connection_id = $1", [connectionId]));

    await asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_disconnect($1, $2, 'disconnected', null)", [connectionId, fx.tenantA]), { commit: true });

    const remaining = await withSuperuser((c) =>
      c.query("select count(*)::int as n from vault.secrets where id = any($1::uuid[])", [[secretIds.rows[0].access_token_secret_id, secretIds.rows[0].refresh_token_secret_id]]),
    );
    expect(remaining.rows[0].n).toBe(0);
    const creds = await asActor({ role: "service_role" }, (c) => c.query("select * from public.sales_channel_get_credentials($1)", [connectionId]));
    expect(creds.rows).toHaveLength(0);
    const orders = await withSuperuser((c) => c.query("select count(*)::int as n from public.sales_channel_orders where connection_id = $1", [connectionId]));
    expect(orders.rows[0].n).toBe(1);

    const err = await expectPgError(upsert(connectionId, orderPayload("O-2", "paid", "2026-12-20T14:00:00.000Z")));
    expect(err.message).toMatch(/connection_not_active/);
  });

  it("desconectar com o tenant errado não afeta a conexão de outra loja", async () => {
    await reset();
    const connectionId = await connect(fx.tenantA, "1012");
    const { rows } = await asActor({ role: "service_role" }, (c) => c.query("select public.sales_channel_disconnect($1, $2, 'disconnected', null) as ok", [connectionId, fx.tenantB]), { commit: true });
    expect(rows[0].ok).toBe(false);
    const conn = await withSuperuser((c) => c.query("select status from public.sales_channel_connections where id = $1", [connectionId]));
    expect(conn.rows[0].status).toBe("connected");
  });

  it("MANAGER vê mas não tem sales_channels.manage; permissões criadas", async () => {
    const { rows } = await asActor({ role: "authenticated", userId: fx.userAManager }, (c) =>
      c.query("select private.has_permission($1, 'sales_channels.view') as v, private.has_permission($1, 'sales_channels.manage') as m", [fx.tenantA]),
    );
    expect(rows[0]).toEqual({ v: true, m: false });
    const admin = await asActor({ role: "authenticated", userId: fx.userAAdmin }, (c) =>
      c.query("select private.has_permission($1, 'sales_channels.manage') as m", [fx.tenantA]),
    );
    expect(admin.rows[0].m).toBe(true);
  });
});
