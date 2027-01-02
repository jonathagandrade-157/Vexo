/**
 * Expedição (JON-191).
 *
 * Aceite: pedido dividido em dois volumes, um despachado e outro entregue
 * por retirada; SKU errado sinaliza erro; repetir confirmação não expede nem
 * baixa duas vezes. Também: leitura concorrente da última unidade, trava de
 * cancelamento depois que algo saiu, histórico do pedido, isolamento.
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

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Expedição: volumes, leitura, despacho e retirada", { timeout: 60_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let operatorId: string;
  let orderId: string;
  let orderNumber: string;
  let fulfillmentId: string;
  let shirt: string;
  let sizeM: string;
  let sizeG: string;
  let mug: string;
  let shipPkg: string;
  let pickupPkg: string;

  const as = <T,>(userId: string, sql: string, params: unknown[] = []) =>
    asActor({ role: "authenticated", userId }, (c) => c.query<T & Record<string, unknown>>(sql, params), { commit: true });
  const op = <T,>(sql: string, params: unknown[] = []) => as<T>(operatorId, sql, params);
  type R = { status_code: string; reason?: string; allocated?: number; status?: string; package_id?: string; fulfillment_id?: string };
  const rpc = async (sql: string, params: unknown[]) => (await op<{ r: R }>(sql, params)).rows[0]!.r;
  const scan = (pkg: string, code: string, key = randomUUID()) => rpc("select public.fulfillment_scan($1, $2, $3, $4) as r", [tenantId, pkg, code, key]);
  const orderStatus = async () => (await withSuperuser((c) => c.query<{ status: string }>("select status from public.orders where id = $1", [orderId]))).rows[0]!.status;
  const stockSnapshot = async () =>
    (
      await withSuperuser((c) =>
        c.query<{ s: string; m: string }>(
          "select (select string_agg(stock_quantity::text, ',' order by variant_id nulls last) from public.product_inventory where tenant_id = $1) as s, (select count(*) from public.inventory_movements where tenant_id = $1) as m",
          [tenantId],
        ),
      )
    ).rows[0]!;

  beforeAll(async () => {
    fx = await buildFixtures();
    await withSuperuser(async (c) => {
      const mk = async (label: string) => (await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`${label}-exp-${runId}@fixtures.test`])).rows[0]!.id;
      ownerId = await mk("owner");
      operatorId = await mk("operator");
      tenantId = (await c.query<{ id: string }>("insert into public.tenants (name, slug, created_by, status, onboarding_completed_at) values ('Loja expedição', $1, $2, 'active', now()) returning id", [`exped-${runId}`, ownerId])).rows[0]!.id;
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3), ($1, $4, $5)", [tenantId, ownerId, fx.roleIds.OWNER, operatorId, fx.roleIds.OPERATOR]);
      await giveUnlimitedPlan(c, [tenantId]);
      shirt = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, 'Camiseta', 'camiseta', 60, 'active') returning id", [tenantId])).rows[0]!.id;
      mug = (await c.query<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status, sku) values ($1, 'Caneca', 'caneca', 30, 'active', 'CAN-01') returning id", [tenantId])).rows[0]!.id;
      const opt = (await c.query<{ id: string }>("insert into public.product_options (tenant_id, product_id, name, position) values ($1, $2, 'Tamanho', 0) returning id", [tenantId, shirt])).rows[0]!.id;
      const val = async (v: string, i: number) => (await c.query<{ id: string }>("insert into public.product_option_values (tenant_id, product_option_id, value, position) values ($1, $2, $3, $4) returning id", [tenantId, opt, v, i])).rows[0]!.id;
      const variant = async (sku: string, barcode: string, value: string) =>
        (await c.query<{ id: string }>("insert into public.product_variants (tenant_id, product_id, sku, barcode, price, option_value_ids, is_active) values ($1, $2, $3, $4, 60, array[$5]::uuid[], true) returning id", [tenantId, shirt, sku, barcode, value])).rows[0]!.id;
      sizeM = await variant("CAM-M", "7890000000011", await val("M", 0));
      sizeG = await variant("CAM-G", "7890000000028", await val("G", 1));
      await c.query("insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values ($1, $2, $3, 8), ($1, $2, $4, 4), ($1, $5, null, 6)", [tenantId, shirt, sizeM, sizeG, mug]);
      orderNumber = `EXP-${runId}`;
      orderId = (
        await c.query<{ id: string }>(
          `insert into public.orders (tenant_id, order_number, status, payment_status, customer_name, customer_email, customer_phone, shipping_address, subtotal, total)
           values ($1, $2, 'PAID', 'APPROVED', 'Cliente Expedição', 'cliente@example.test', '11999999999', '{"zip":"01310100","street":"Rua","number":"1","neighborhood":"C","city":"SP","state":"SP"}', 210, 210) returning id`,
          [tenantId, orderNumber],
        )
      ).rows[0]!.id;
      await c.query(
        `insert into public.order_items (tenant_id, order_id, product_id, product_name, product_slug, quantity, unit_price, subtotal, variant_id, variant_sku, variant_label, stock_reserved) values
          ($1, $2, $3, 'Camiseta', 'camiseta', 2, 60, 120, $4, 'CAM-M', 'Tamanho: M', true),
          ($1, $2, $3, 'Camiseta', 'camiseta', 1, 60, 60, $5, 'CAM-G', 'Tamanho: G', true),
          ($1, $2, $6, 'Caneca', 'caneca', 1, 30, 30, null, null, null, true)`,
        [tenantId, orderId, shirt, sizeM, sizeG, mug],
      );
    });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("fila e abertura: separação por variação, pedido vai para Em preparo; abrir de novo não duplica", async () => {
    const queue = (await op<{ r: Array<{ reference: string; channel: string; fulfillment_id: string | null }> }>("select public.fulfillment_queue($1) as r", [tenantId])).rows[0]!.r;
    expect(queue.find((q) => q.reference === orderNumber)).toMatchObject({ channel: "Site", fulfillment_id: null });
    const opened = await rpc("select public.fulfillment_open($1, 'site_order', $2) as r", [tenantId, orderId]);
    fulfillmentId = opened.fulfillment_id!;
    expect((await rpc("select public.fulfillment_open($1, 'site_order', $2) as r", [tenantId, orderId])).status_code).toBe("duplicate");
    const { rows } = await withSuperuser((c) => c.query<{ label: string; sku: string; quantity: number }>("select label, sku, quantity from public.fulfillment_lines where fulfillment_id = $1 order by sku", [fulfillmentId]));
    expect(rows).toEqual([
      { label: "Camiseta · Tamanho: G", sku: "CAM-G", quantity: 1 },
      { label: "Camiseta · Tamanho: M", sku: "CAM-M", quantity: 2 },
      { label: "Caneca", sku: "CAN-01", quantity: 1 },
    ]);
    expect(await orderStatus()).toBe("PREPARING");
  });

  it("leitura: código certo entra, SKU errado sinaliza erro, unidade a mais é recusada, repetir a leitura não soma", async () => {
    const before = await stockSnapshot();
    shipPkg = (await rpc("select public.fulfillment_new_package($1, $2, 'shipping', $3) as r", [tenantId, fulfillmentId, randomUUID()])).package_id!;
    const k = randomUUID();
    expect(await scan(shipPkg, "7890000000011", k)).toMatchObject({ status_code: "applied", allocated: 1 });
    expect(await scan(shipPkg, "7890000000011", k)).toMatchObject({ status_code: "duplicate", allocated: 1 });
    expect(await scan(shipPkg, "cam-m")).toMatchObject({ status_code: "applied", allocated: 2 });
    expect(await scan(shipPkg, "CAM-XG")).toMatchObject({ status_code: "error", reason: "not_in_order" });
    expect(await scan(shipPkg, "7890000000011")).toMatchObject({ status_code: "error", reason: "already_complete" });
    const { rows } = await withSuperuser((c) => c.query<{ kind: string; code: string }>("select kind, code from public.fulfillment_events where package_id = $1 and kind like 'scan%' order by created_at", [shipPkg]));
    expect(rows.map((r) => r.kind)).toEqual(["scan_ok", "scan_ok", "scan_error", "scan_error"]);
    expect(rows[2]!.code).toBe("CAM-XG");
    expect(await stockSnapshot()).toEqual(before);
  });

  it("concorrência: duas leituras simultâneas da última unidade, só uma entra", async () => {
    pickupPkg = (await rpc("select public.fulfillment_new_package($1, $2, 'pickup', $3) as r", [tenantId, fulfillmentId, randomUUID()])).package_id!;
    const results = await Promise.all([scan(pickupPkg, "CAM-G"), scan(pickupPkg, "7890000000028")]);
    expect(results.map((r) => r.status_code).sort()).toEqual(["applied", "error"]);
    expect(await scan(pickupPkg, "CAN-01")).toMatchObject({ status_code: "applied" });
  });

  it("volume 1 despachado: etiqueta, despacho idempotente, pedido não cancela mais", async () => {
    const before = await stockSnapshot();
    const packKey = randomUUID();
    expect((await rpc("select public.fulfillment_pack($1, $2, $3) as r", [tenantId, shipPkg, packKey])).status).toBe("packed");
    expect((await rpc("select public.fulfillment_pack($1, $2, $3) as r", [tenantId, shipPkg, packKey])).status_code).toBe("duplicate");
    await expectCode(op("select public.fulfillment_ship($1, $2, $3)", [tenantId, shipPkg, randomUUID()]), "P0001"); // sem rastreio
    await expectCode(op("select public.fulfillment_label($1, $2, 'Correios', 'x')", [tenantId, shipPkg]), "22023");
    await op("select public.fulfillment_label($1, $2, 'Correios', 'BR123456789BR')", [tenantId, shipPkg]);
    const shipKey = randomUUID();
    expect((await rpc("select public.fulfillment_ship($1, $2, $3) as r", [tenantId, shipPkg, shipKey])).status_code).toBe("applied");
    expect((await rpc("select public.fulfillment_ship($1, $2, $3) as r", [tenantId, shipPkg, shipKey])).status_code).toBe("duplicate");
    expect((await rpc("select public.fulfillment_ship($1, $2, $3) as r", [tenantId, shipPkg, randomUUID()])).status_code).toBe("duplicate");
    const { rows: shippedEvents } = await withSuperuser((c) => c.query("select 1 from public.fulfillment_events where package_id = $1 and kind = 'shipped'", [shipPkg]));
    expect(shippedEvents).toHaveLength(1);
    expect(await orderStatus()).toBe("PREPARING"); // o volume 2 ainda está na loja
    expect((await withSuperuser((c) => c.query<{ status: string }>("select status from public.fulfillments where id = $1", [fulfillmentId]))).rows[0]!.status).toBe("partial");
    // Cancelar agora devolveria ao estoque o que já saiu: bloqueado.
    await expectCode(withSuperuser((c) => c.query("update public.orders set status = 'CANCELLED' where id = $1", [orderId])), "P0001");
    expect(await stockSnapshot()).toEqual(before);
  });

  it("volume 2 por retirada: código errado é recusado; retirada idempotente; pedido segue para enviado e entregue", async () => {
    const before = await stockSnapshot();
    expect((await rpc("select public.fulfillment_pack($1, $2, $3) as r", [tenantId, pickupPkg, randomUUID()])).status).toBe("ready_for_pickup");
    const { rows } = await withSuperuser((c) => c.query<{ pickup_code: string }>("select pickup_code from public.fulfillment_packages where id = $1", [pickupPkg]));
    const code = rows[0]!.pickup_code;
    const wrong = code === "000000" ? "111111" : "000000";
    expect(await rpc("select public.fulfillment_pickup($1, $2, $3, $4, 'Cliente') as r", [tenantId, pickupPkg, randomUUID(), wrong])).toMatchObject({ status_code: "error", reason: "wrong_pickup_code" });
    const key = randomUUID();
    expect((await rpc("select public.fulfillment_pickup($1, $2, $3, $4, 'Cliente Expedição') as r", [tenantId, pickupPkg, key, code])).status_code).toBe("applied");
    expect((await rpc("select public.fulfillment_pickup($1, $2, $3, $4, 'Cliente Expedição') as r", [tenantId, pickupPkg, key, code])).status_code).toBe("duplicate");
    expect((await rpc("select public.fulfillment_pickup($1, $2, $3, $4, 'Outra pessoa') as r", [tenantId, pickupPkg, randomUUID(), code])).status_code).toBe("duplicate");
    expect(await orderStatus()).toBe("SHIPPED"); // tudo saiu; o volume 1 ainda está com a transportadora
    expect((await rpc("select public.fulfillment_mark_delivered($1, $2, $3) as r", [tenantId, shipPkg, randomUUID()])).status_code).toBe("applied");
    expect(await orderStatus()).toBe("DELIVERED");
    expect((await withSuperuser((c) => c.query<{ status: string }>("select status from public.fulfillments where id = $1", [fulfillmentId]))).rows[0]!.status).toBe("completed");
    expect(await stockSnapshot()).toEqual(before);

    // Histórico do pedido: eventos da expedição e mudanças de status.
    const { rows: hist } = await withSuperuser((c) =>
      c.query<{ action: string }>("select action from public.audit_logs where resource_type = 'order' and resource_id = $1 order by created_at, action", [orderId]),
    );
    const actions = hist.map((h) => h.action);
    for (const a of ["FULFILLMENT_OPENED", "FULFILLMENT_PACKED", "FULFILLMENT_SHIPPED", "FULFILLMENT_READY_FOR_PICKUP", "FULFILLMENT_PICKED_UP", "FULFILLMENT_DELIVERED"]) expect(actions).toContain(a);
    expect(actions.filter((a) => a === "ORDER_STATUS_CHANGED").length).toBe(3); // PREPARING, SHIPPED, DELIVERED
  });

  it("isolamento e permissões", async () => {
    await expectCode(as(fx.userBOwner, "select public.fulfillment_queue($1)", [tenantId]), "42501");
    await expectCode(as(fx.userBOwner, "select public.fulfillment_scan($1, $2, 'CAM-M', $3)", [tenantId, shipPkg, randomUUID()]), "42501");
    expect((await as(fx.userBOwner, "select id from public.fulfillment_packages where tenant_id = $1", [tenantId])).rows).toHaveLength(0);
    await expectCode(asActor({ role: "anon" }, (c) => c.query("select public.fulfillment_queue($1)", [tenantId])), "42501");
  });
});
