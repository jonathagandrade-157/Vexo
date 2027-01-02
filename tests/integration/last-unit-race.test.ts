/**
 * A ÚLTIMA UNIDADE NUNCA É VENDIDA DUAS VEZES (JON-246)
 *
 * Roteiro da demonstração, em português simples. Uma loja tem UMA peça em
 * estoque e três jeitos de vendê-la ao mesmo tempo: o site, o balcão (PDV) e
 * um marketplace. O teste roda no PostgreSQL real, com as funções reais do
 * banco, e confere o resultado no banco, não na tela.
 *
 *   1. Três compras ao mesmo tempo, uma por canal. Só uma leva a peça. O site e
 *      o balcão recebem uma recusa clara ("insufficient stock"). O pedido do
 *      marketplace fica visível, marcado como "sem saldo", sem baixar nada.
 *      O saldo nunca fica negativo.
 *   2. O aviso do marketplace chega duas vezes (e as duas ao mesmo tempo). Nada
 *      muda: continua um único movimento de estoque.
 *   3. A resposta do balcão se perde e a venda é reenviada com a mesma chave.
 *      Quem tinha vencido recebe a mesma venda, sem baixa nova; quem tinha
 *      perdido continua recusado.
 *   4. Quem levou a peça cancela. A unidade volta ao estoque (um único
 *      estorno) e a compra seguinte leva a peça.
 *
 * Em cada passo, três afirmações: o saldo nunca é negativo, há um único
 * movimento por venda e cada movimento registra de onde veio. No fim, o saldo é
 * exatamente 1 mais a soma de todos os movimentos.
 *
 * Quem vence muda de rodada para rodada. Nas três primeiras rodadas cada canal
 * chega primeiro na fila do saldo (as três compras estão em andamento ao mesmo
 * tempo, esperando o mesmo bloqueio, e o banco as atende na ordem de chegada):
 * assim os três canais vencem em toda execução. Nas duas últimas a corrida é
 * livre. O arquivo todo deve passar 20 vezes seguidas.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asActor, holdStockPublicationQueue, pool, withSuperuser } from "./helpers/db";
import { buildFixtures, giveUnlimitedPlan, type Fixtures } from "./helpers/fixtures";

type Channel = "site" | "pdv" | "marketplace";
const runId = randomUUID().slice(0, 8);
/** Rodadas com o primeiro da fila combinado (cada canal uma vez) e rodadas de corrida livre (null). */
const LINE_UP: Array<Channel[] | null> = [["site", "pdv", "marketplace"], ["marketplace", "site", "pdv"], ["pdv", "marketplace", "site"], null, null];
const ROUNDS = LINE_UP.length;
const TAG = `last-unit-${runId}`;
const ADDRESS = { zip: "01310100", street: "Av. Paulista", number: "1000", complement: null, neighborhood: "Bela Vista", city: "São Paulo", state: "SP" };

/** O marketplace só devolve a unidade quando sabe que o envio ainda não saiu. */
const NOT_SHIPPED = { status: "cancelled", shippedAt: null };

describe.skipIf(!process.env.RUN_INTEGRATION_TESTS)("Última unidade: site × balcão × marketplace", { timeout: 180_000 }, () => {
  let fx: Fixtures;
  let tenantId: string;
  let ownerId: string;
  let connectionId: string;
  let account: string;
  let cashSession: string;
  let releaseQueue: () => Promise<void>;
  let activationStart: number;
  let clock = 0;

  /** Marca a conexão para o teste enxergar, no banco, quem está esperando o bloqueio do saldo. */
  const tagged = async <T,>(c: PoolClient, text: string, params: unknown[]) => {
    await c.query("select set_config('application_name', $1, true)", [TAG]);
    return c.query<T & Record<string, unknown>>(text, params);
  };
  const service = <T,>(text: string, params: unknown[] = []) => asActor({ role: "service_role" }, (c) => tagged<T>(c, text, params), { commit: true });
  const asOwner = <T,>(text: string, params: unknown[] = []) => asActor({ role: "authenticated", userId: ownerId }, (c) => tagged<T>(c, text, params), { commit: true });
  const sql = <T,>(text: string, params: unknown[] = []) => withSuperuser((c) => c.query<T & Record<string, unknown>>(text, params));

  interface Piece {
    productId: string;
    item: string;
  }

  async function newPiece(round: number, stock = 1): Promise<Piece> {
    const productId = (
      await sql<{ id: string }>("insert into public.products (tenant_id, name, slug, price, status) values ($1, $2, $3, 59.9, 'active') returning id", [
        tenantId,
        `Fone ${round}`,
        `fone-${round}-${runId}`,
      ])
    ).rows[0]!.id;
    await sql("insert into public.product_inventory (tenant_id, product_id, stock_quantity) values ($1, $2, $3)", [tenantId, productId, stock]);
    const item = `MLB${runId}${round}`;
    await service("select public.sales_channel_upsert_listings($1, $2::jsonb)", [
      connectionId,
      JSON.stringify([{ external_item_id: item, external_variation_id: "", title: `Fone ${round}`, item_status: "active", channel_stock: stock }]),
    ]);
    await sql(
      `insert into public.sales_channel_listing_links (tenant_id, channel, external_account_id, external_item_id, external_variation_id, product_id, variant_id, confirmed_by)
       values ($1, 'mercadolivre', $2, $3, '', $4, null, $5)`,
      [tenantId, account, item, productId, ownerId],
    );
    return { productId, item };
  }

  const stockOf = async (productId: string) => (await sql<{ stock_quantity: number }>("select stock_quantity from public.product_inventory where product_id = $1", [productId])).rows[0]!.stock_quantity;
  const movementsOf = async (productId: string) =>
    (
      await sql<{ delta: number; balance_after: number; reason: string; reference_type: string | null; reference_id: string | null }>(
        "select delta, balance_after, reason, reference_type, reference_id from public.inventory_movements where product_id = $1 order by created_at, id",
        [productId],
      )
    ).rows;

  // --- Os três jeitos de vender -------------------------------------------------------------------------

  async function siteBuy(piece: Piece) {
    const cartId = randomUUID();
    const ownerHash = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await asActor(
      { role: "service_role" },
      async (c) => {
        await c.query("insert into public.carts (id, tenant_id, owner_token_hash) values ($1, $2, $3)", [cartId, tenantId, ownerHash]);
        await c.query("insert into public.cart_items (cart_id, tenant_id, product_id, variant_id, quantity) values ($1, $2, $3, null, 1)", [cartId, tenantId, piece.productId]);
      },
      { commit: true },
    );
    // A corrida começa aqui: o carrinho já existe, falta só a compra.
    return () =>
      service<{ checkout_cart_secure: unknown }>(
        `select public.checkout_cart_secure(
           $1::uuid, $2::uuid, $3::text, 'Cliente site', 'site@example.test', '+5511999999999',
           $4::jsonb, 'whatsapp', 'external', 'pix', null::numeric,
           'none', null::uuid, null::numeric, null::text, null::text, null::numeric, null::integer)`,
        [tenantId, cartId, ownerHash, JSON.stringify(ADDRESS)],
      );
  }

  const pdvBuy = (piece: Piece, key: string) =>
    asOwner<{ r: { saleId: string } }>("select public.pos_finalize_sale($1, $2, $3, $4::jsonb, 'pix', null, 59.9) as r", [
      tenantId,
      cashSession,
      key,
      JSON.stringify([{ product_id: piece.productId, quantity: 1 }]),
    ]);

  function marketplacePayload(piece: Piece, externalId: string, status: string, shipment?: { status: string; shippedAt: string | null }) {
    clock += 1;
    const paidAt = new Date(Math.max(Date.now(), activationStart + 1000)).toISOString();
    return {
      external_order_id: externalId,
      external_pack_id: null,
      external_status: status,
      external_status_detail: null,
      vexo_status: null,
      currency: "BRL",
      total_amount: 59.9,
      paid_amount: 59.9,
      ordered_at: paidAt,
      external_updated_at: new Date(Date.parse(paidAt) + clock * 1000).toISOString(),
      external_closed_at: paidAt,
      shipping_id: null,
      shipment_known: Boolean(shipment),
      shipment_status: shipment?.status ?? null,
      shipment_shipped_at: shipment?.shippedAt ?? null,
      items: [{ external_item_id: piece.item, external_variation_id: "", seller_sku: null, title: "Fone", variation_label: null, quantity: 1, unit_price: 59.9, currency: "BRL" }],
    };
  }
  const marketplaceSend = (payload: ReturnType<typeof marketplacePayload>) =>
    service("select public.sales_channel_upsert_order($1, $2::jsonb) as r", [connectionId, JSON.stringify(payload)]);

  const marketplaceState = async (externalId: string) =>
    (
      await sql<{ stock_status: string; stock_reason: string | null }>(
        "select stock_status, stock_reason from public.sales_channel_orders where external_account_id = $1 and external_order_id = $2",
        [account, externalId],
      )
    ).rows[0];

  beforeAll(async () => {
    releaseQueue = await holdStockPublicationQueue();
    fx = await buildFixtures();
    ({ tenantId, ownerId } = await withSuperuser(async (c) => {
      const owner = await c.query<{ id: string }>("insert into auth.users (email) values ($1) returning id", [`owner-last-${runId}@fixtures.test`]);
      const tenant = await c.query<{ id: string }>(
        `insert into public.tenants (name, slug, created_by, status, onboarding_completed_at, checkout_mode, whatsapp_phone)
         values ('Loja da última unidade', $1, $2, 'active', now(), 'whatsapp', '11999999999') returning id`,
        [`ultima-${runId}`, owner.rows[0]!.id],
      );
      await c.query("insert into public.tenant_members (tenant_id, user_id, role_id) values ($1, $2, $3)", [tenant.rows[0]!.id, owner.rows[0]!.id, fx.roleIds.OWNER]);
      await giveUnlimitedPlan(c, [tenant.rows[0]!.id]);
      await c.query("update public.shipping_settings set enabled = false where tenant_id = $1", [tenant.rows[0]!.id]);
      return { tenantId: tenant.rows[0]!.id, ownerId: owner.rows[0]!.id };
    }));
    account = `ULTIMA-${runId}`;
    connectionId = (
      await service<{ id: string }>("select public.sales_channel_connect($1, 'mercadolivre', $2, 'Loja', 'BR', 'a', 'r', now() + interval '4 hours', now() + interval '30 days') as id", [tenantId, account])
    ).rows[0]!.id;
    await asOwner("select public.sales_channel_set_stock_sync($1, $2, true)", [tenantId, connectionId]);
    await asOwner("select public.sales_channel_set_stock_publish($1, $2, true)", [tenantId, connectionId]);
    activationStart = (await sql<{ t: Date }>("select max(started_at) as t from public.sales_channel_stock_activations where connection_id = $1", [connectionId])).rows[0]!.t.getTime();
    cashSession = (await asOwner<{ id: string }>("select public.pos_open_cash_session($1, 0) as id", [tenantId])).rows[0]!.id;
  }, 120_000);

  afterAll(async () => {
    await releaseQueue?.();
    await pool.end();
  });

  // --- A corrida --------------------------------------------------------------------------------------------

  type Settled = PromiseSettledResult<unknown>;
  /**
   * Dispara as três compras ao mesmo tempo. Com `lineUp`, um bloqueio no saldo da peça segura as três, e cada uma
   * só é disparada depois de a anterior estar esperando no banco: a ordem de chegada na fila é a combinada.
   */
  async function race(piece: Piece, lineUp: Channel[] | null, calls: Record<Channel, () => Promise<unknown>>): Promise<Record<Channel, Settled>> {
    if (!lineUp) {
      const [site, pdv, marketplace] = await Promise.allSettled([calls.site(), calls.pdv(), calls.marketplace()]);
      return { site, pdv, marketplace };
    }
    const settled = {} as Record<Channel, Promise<Settled>>;
    const lock = await pool.connect();
    try {
      await lock.query("begin");
      await lock.query("select 1 from public.product_inventory where product_id = $1 for update", [piece.productId]);
      let waiting = 0;
      for (const channel of lineUp) {
        settled[channel] = calls[channel]().then(
          (value): Settled => ({ status: "fulfilled", value }),
          (reason): Settled => ({ status: "rejected", reason }),
        );
        waiting += 1;
        await expect
          .poll(async () => Number((await sql<{ n: string }>("select count(*) as n from pg_stat_activity where application_name = $1 and wait_event_type = 'Lock'", [TAG])).rows[0]!.n), { timeout: 15_000 })
          .toBe(waiting);
      }
      await lock.query("commit");
    } catch (error) {
      await lock.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      lock.release();
    }
    const [site, pdv, marketplace] = await Promise.all([settled.site, settled.pdv, settled.marketplace]);
    return { site, pdv, marketplace };
  }

  // --- Quem cancela depois de vencer ------------------------------------------------------------------------

  /** Cancela a compra vencedora pelo caminho de cada canal. */
  async function cancelWinner(winner: Channel, piece: Piece, externalId: string, pdvSaleId: string | null) {
    if (winner === "site") {
      const order = (await sql<{ id: string }>("select o.id from public.orders o join public.order_items oi on oi.order_id = o.id where oi.product_id = $1", [piece.productId])).rows[0]!.id;
      await asOwner("select public.update_order_status($1, $2, 'CANCELLED', 'Cancelamento sintético')", [tenantId, order]);
    } else if (winner === "marketplace") {
      await marketplaceSend(marketplacePayload(piece, externalId, "cancelled", NOT_SHIPPED));
    } else {
      // Balcão: devolução da venda inteira, recebida e inspecionada como apta.
      const found = await asOwner<{ r: { sale_id: string; items: Array<{ sale_item_id: string }> } }>(
        "select public.after_sales_find_sale($1, (select sale_number from public.pos_sales where id = $2)) as r",
        [tenantId, pdvSaleId],
      );
      const line = found.rows[0]!.r.items[0]!.sale_item_id;
      const opened = await asOwner<{ r: { case_id: string } }>("select public.after_sales_open_case($1, $2, $3, 'return', 'Desistiu', 'Cliente', $4::jsonb, '[]'::jsonb) as r", [
        tenantId,
        `dev-open-${randomUUID()}`,
        found.rows[0]!.r.sale_id,
        JSON.stringify([{ sale_item_id: line, quantity: 1 }]),
      ]);
      const caseId = opened.rows[0]!.r.case_id;
      const caseItem = (await sql<{ id: string }>("select id from public.after_sales_case_items where case_id = $1", [caseId])).rows[0]!.id;
      await asOwner("select public.after_sales_receive($1, $2, $3, $4::jsonb)", [tenantId, caseId, `dev-rec-${randomUUID()}`, JSON.stringify([{ case_item_id: caseItem, quantity: 1 }])]);
      await asOwner("select public.after_sales_inspect($1, $2, $3, null, $4::jsonb)", [tenantId, caseId, `dev-insp-${randomUUID()}`, JSON.stringify([{ case_item_id: caseItem, apt: 1 }])]);
    }
  }

  /** A peça nunca fica negativa e o saldo é 1 mais a soma de todos os movimentos. */
  async function expectLedgerBalanced(piece: Piece, label: string) {
    const stock = await stockOf(piece.productId);
    const moves = await movementsOf(piece.productId);
    expect(stock, `${label}: saldo negativo`).toBeGreaterThanOrEqual(0);
    expect(moves.every((m) => m.balance_after >= 0), `${label}: saldo negativo no histórico`).toBe(true);
    expect(1 + moves.reduce((sum, m) => sum + m.delta, 0), `${label}: saldo ≠ 1 + soma dos movimentos`).toBe(stock);
    return { stock, moves };
  }
  const saleMoves = (moves: Awaited<ReturnType<typeof movementsOf>>) => moves.filter((m) => m.delta < 0);
  const returnMoves = (moves: Awaited<ReturnType<typeof movementsOf>>) => moves.filter((m) => m.delta > 0);

  for (let round = 1; round <= ROUNDS; round++) {
    it(`rodada ${round}: três compras ao mesmo tempo, aviso repetido, resposta perdida e cancelamento`, async () => {
      const piece = await newPiece(round);
      const externalId = `ML-${runId}-${round}`;
      const pdvKey = randomUUID();
      const buySite = await siteBuy(piece);

      // 1. Três compras ao mesmo tempo, uma por canal, sobre a única peça.
      const lineUp = LINE_UP[round - 1]!;
      const { site, pdv, marketplace } = await race(piece, lineUp, {
        site: buySite,
        pdv: () => pdvBuy(piece, pdvKey),
        marketplace: () => marketplaceSend(marketplacePayload(piece, externalId, "paid")),
      });
      expect(marketplace.status, "o aviso do marketplace nunca falha: o pedido fica registrado").toBe("fulfilled");
      const marketState = await marketplaceState(externalId);
      const winners: Channel[] = [];
      if (site.status === "fulfilled") winners.push("site");
      if (pdv.status === "fulfilled") winners.push("pdv");
      if (marketState?.stock_status === "applied") winners.push("marketplace");
      expect(winners, "exatamente um canal leva a última unidade").toHaveLength(1);
      const winner = winners[0]!;
      if (lineUp) expect(winner, "quem chega primeiro na fila do saldo leva a peça").toBe(lineUp[0]);

      // Quem perdeu recebe uma recusa clara, sem baixar nada.
      if (winner !== "site") expect((site as PromiseRejectedResult).reason.message).toMatch(/insufficient stock/i);
      if (winner !== "pdv") expect((pdv as PromiseRejectedResult).reason.message).toMatch(/insufficient stock/i);
      if (winner !== "marketplace") expect(marketState).toEqual({ stock_status: "pending", stock_reason: "insufficient_stock" });

      let state = await expectLedgerBalanced(piece, "passo 1");
      expect(state.stock).toBe(0);
      expect(saleMoves(state.moves), "um único movimento de venda").toHaveLength(1);
      expect(saleMoves(state.moves)[0]).toMatchObject({ delta: -1, balance_after: 0, reason: "sale" });
      expect(saleMoves(state.moves)[0]!.reference_type, "o movimento registra de onde veio").toBeTruthy();
      const movementsAfterRace = state.moves.length;
      // Cada canal guarda a venda no próprio lugar: só o vencedor tem registro de venda.
      const salesRecords = async () => ({
        siteOrders: Number((await sql<{ n: string }>("select count(*) as n from public.orders o join public.order_items oi on oi.order_id = o.id where oi.product_id = $1", [piece.productId])).rows[0]!.n),
        pdvSales: Number((await sql<{ n: string }>("select count(*) as n from public.pos_sale_items where product_id = $1", [piece.productId])).rows[0]!.n),
        marketplaceApplied: Number((await sql<{ n: string }>("select count(*) as n from public.sales_channel_orders where external_account_id = $1 and external_order_id = $2 and stock_status = 'applied'", [account, externalId])).rows[0]!.n),
      });
      const recordsAfterRace = await salesRecords();
      expect(recordsAfterRace, "só o vencedor tem venda registrada").toEqual({
        siteOrders: winner === "site" ? 1 : 0,
        pdvSales: winner === "pdv" ? 1 : 0,
        marketplaceApplied: winner === "marketplace" ? 1 : 0,
      });

      // 2. O aviso do marketplace chega de novo, duas vezes ao mesmo tempo.
      const again = marketplacePayload(piece, externalId, "paid");
      await Promise.all([marketplaceSend(again), marketplaceSend(again)]);
      expect(await marketplaceState(externalId)).toEqual(marketState);
      state = await expectLedgerBalanced(piece, "passo 2");
      expect(state.moves, "aviso repetido não gera movimento").toHaveLength(movementsAfterRace);
      expect(await salesRecords(), "aviso repetido não cria venda").toEqual(recordsAfterRace);

      // 3. A resposta do balcão se perdeu: a venda é reenviada com a mesma chave.
      const resend = await Promise.allSettled([pdvBuy(piece, pdvKey), pdvBuy(piece, pdvKey)]);
      if (winner === "pdv") {
        expect(resend.every((r) => r.status === "fulfilled"), "a mesma venda volta, sem baixa nova").toBe(true);
        const ids = resend.map((r) => (r as PromiseFulfilledResult<{ rows: Array<{ r: { saleId: string } }> }>).value.rows[0]!.r.saleId);
        expect(new Set([...ids, (pdv as PromiseFulfilledResult<{ rows: Array<{ r: { saleId: string } }> }>).value.rows[0]!.r.saleId]).size).toBe(1);
      } else {
        expect(resend.every((r) => r.status === "rejected" && /insufficient stock/i.test((r.reason as Error).message))).toBe(true);
      }
      state = await expectLedgerBalanced(piece, "passo 3");
      expect(state.moves, "reenvio não gera movimento").toHaveLength(movementsAfterRace);
      expect(await salesRecords(), "reenvio não cria venda").toEqual(recordsAfterRace);

      // 4. Quem levou a peça cancela: a unidade volta uma vez e a compra seguinte leva.
      const pdvSaleId = winner === "pdv" ? (pdv as PromiseFulfilledResult<{ rows: Array<{ r: { saleId: string } }> }>).value.rows[0]!.r.saleId : null;
      await cancelWinner(winner, piece, externalId, pdvSaleId);
      state = await expectLedgerBalanced(piece, "passo 4 (cancelamento)");
      expect(state.stock, `a unidade voltou (venceu ${winner})`).toBe(1);
      expect(returnMoves(state.moves), "um único estorno").toHaveLength(1);
      if (winner !== "site") {
        // Balcão e marketplace registram de onde veio a devolução. (O site: ver o it.todo no fim do arquivo.)
        expect(["sale_reversal", "after_sales_restock"]).toContain(returnMoves(state.moves)[0]!.reason);
        expect(returnMoves(state.moves)[0]!.reference_type, "o estorno registra de onde veio").toBeTruthy();
      }
      // Cancelar de novo (aviso repetido) não devolve a mesma unidade duas vezes.
      if (winner === "marketplace") await marketplaceSend(marketplacePayload(piece, externalId, "cancelled", NOT_SHIPPED));
      state = await expectLedgerBalanced(piece, "passo 4 (cancelamento repetido)");
      expect(returnMoves(state.moves)).toHaveLength(1);
      expect(state.stock).toBe(1);

      const next = winner === "pdv" ? "site" : "pdv";
      if (next === "pdv") await pdvBuy(piece, randomUUID());
      else await (await siteBuy(piece))();
      state = await expectLedgerBalanced(piece, "passo 4 (próxima compra)");
      expect(state.stock).toBe(0);
      expect(saleMoves(state.moves), "duas vendas no total: a vencedora e a seguinte").toHaveLength(2);
      expect(returnMoves(state.moves)).toHaveLength(1);
      if (process.env.LAST_UNIT_VERBOSE) console.log(`rodada ${round}: venceu ${winner}; cancelou; levou ${next}; movimentos ${JSON.stringify(state.moves.map((m) => `${m.reason}${m.delta > 0 ? "+" : ""}${m.delta}[${m.reference_type ?? "-"}]`))}`);
    });
  }

  it("cancelamento do marketplace sem saber do envio não devolve a unidade: vai para revisão", async () => {
    const piece = await newPiece(99);
    const externalId = `ML-${runId}-sem-envio`;
    await marketplaceSend(marketplacePayload(piece, externalId, "paid"));
    expect(await marketplaceState(externalId)).toMatchObject({ stock_status: "applied" });
    expect(await stockOf(piece.productId)).toBe(0);
    // Cancelado, mas o canal não diz se a peça já saiu: a unidade fica fora do saldo até alguém conferir.
    await marketplaceSend(marketplacePayload(piece, externalId, "cancelled"));
    const { stock, moves } = await expectLedgerBalanced(piece, "sem informação de envio");
    expect(stock).toBe(0);
    expect(returnMoves(moves)).toHaveLength(0);
    expect(await marketplaceState(externalId)).toMatchObject({ stock_status: "review" });
    const review = await sql<{ stock_review_reason: string | null }>("select stock_review_reason from public.sales_channel_orders where external_account_id = $1 and external_order_id = $2", [account, externalId]);
    expect(review.rows[0]!.stock_review_reason).toBe("cancelled_shipment_unknown");
    // Quem tenta comprar a mesma peça continua sem conseguir vendê-la duas vezes.
    await expect(pdvBuy(piece, randomUUID())).rejects.toThrow(/insufficient stock/i);
  });

  // Lacuna conhecida, fora desta ordem (exige migration): ao cancelar um pedido do site, `update_order_status`
  // devolve a unidade pelo gatilho genérico, e o movimento fica com origem "external" e sem referência ao pedido.
  // O saldo está certo; só falta o rastro de qual pedido gerou o estorno.
  it.todo("o estorno do cancelamento de pedido do site registra a origem (hoje: reason 'external', sem referência)");
});
