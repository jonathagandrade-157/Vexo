#!/usr/bin/env node
/**
 * Placar semanal do Only Seller (JON-236). SOMENTE LEITURA.
 *
 *   SCOREBOARD_DATABASE_URL=... node scripts/operations/scoreboard.mjs \
 *     --exclude /caminho/fora/do/git/lojas-internas.txt [--week 2026-12-21] [--json]
 *
 * - Toda a consulta roda dentro de `BEGIN READ ONLY`; qualquer escrita falha
 *   com SQLSTATE 25006 e a transação termina sempre em ROLLBACK.
 * - A conexão vem só de SCOREBOARD_DATABASE_URL e nunca é impressa.
 * - As lojas internas e de teste vêm de um arquivo de IDs (um UUID por linha,
 *   `#` comenta) que fica FORA do repositório. Não se adivinha pelo nome. Sem
 *   `--exclude` o script se recusa a rodar, a não ser com `--no-exclude`
 *   (declaração explícita de que não há contas internas).
 * - A saída só traz contagens: nenhum ID, e-mail ou nome de loja.
 * - Cada taxa sai com numerador e denominador. As definições estão em
 *   docs/runbooks/scoreboard.md.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

export const TIME_ZONE = "America/Sao_Paulo";
/** Situações de pedido que contam como venda concluída (pago ou depois). */
export const PAID_STATUSES = ["PAID", "PREPARING", "SHIPPED", "DELIVERED"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lê a lista de exclusão. Nunca devolve nem imprime o conteúdo das linhas inválidas. */
export function parseExcludeList(text) {
  const ids = new Set();
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/#.*/, "").trim();
    if (!line) continue;
    if (!UUID.test(line)) throw new Error(`Lista de exclusão: a linha ${index + 1} não é um UUID.`);
    ids.add(line.toLowerCase());
  }
  return [...ids];
}

/** Executa `fn` numa transação somente leitura e sempre desfaz. */
export async function withReadOnly(client, fn) {
  await client.query("BEGIN READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query(`SET LOCAL TIME ZONE '${TIME_ZONE}'`);
    await client.query("SET LOCAL lock_timeout = '2s'");
    return await fn(client);
  } finally {
    await client.query("ROLLBACK");
  }
}

const ratio = (numerator, denominator) => ({
  numerator,
  denominator,
  percent: denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null,
});

const toInt = (value) => Number(value ?? 0);

/**
 * Parâmetros comuns a todas as consultas: $1 = lojas excluídas, $2 = escopo opcional
 * (só para testes; o CLI não o expõe). As demais posições variam por consulta.
 */
const inScope = (column) => `(not (${column} = any ($1::uuid[])) and ($2::uuid[] is null or ${column} = any ($2::uuid[])))`;

/**
 * Vendas de todos os canais, com o instante da venda ($5 = situações pagas):
 * - site: pedido em situação paga, não reembolsado, na data de criação do pedido;
 * - PDV: venda concluída do balcão;
 * - marketplace: pedido importado com situação "paid" no canal (o critério que a regra de
 *   estoque do banco usa) ou já mapeado para paga no Only Seller, e cujo estoque não foi
 *   estornado depois; na data do pedido no canal.
 */
const SALES_CTE = `
  sales as (
    select 'site'::text as channel, o.tenant_id, o.id as sale_id, o.created_at as sold_at
      from public.orders o
     where o.status = any ($5::text[]) and o.payment_status <> 'REFUNDED' and ${inScope("o.tenant_id")}
    union all
    select 'pdv', p.tenant_id, p.id, p.created_at
      from public.pos_sales p
     where ${inScope("p.tenant_id")}
    union all
    select 'marketplace', s.tenant_id, s.id, coalesce(s.ordered_at, s.created_at)
      from public.sales_channel_orders s
     where (s.external_status = 'paid' or s.vexo_status = any ($5::text[]))
       and coalesce(s.vexo_status, '') <> 'CANCELLED' and s.stock_status <> 'reversed' and ${inScope("s.tenant_id")}
  )`;

/**
 * Venda com baixa de estoque conciliada: a venda tem itens com estoque
 * controlado, existe movimento de estoque (motivo "sale") ligado a ela, da
 * mesma loja, com a quantidade igual à dos itens, e o saldo atual de cada item
 * movimentado é o saldo gravado no último movimento dele.
 */
const RECONCILED_CTES = `
  window_sales as (select * from sales where sold_at >= $3 and sold_at < $4),
  expected as (
    select 'site'::text as channel, i.order_id as sale_id, sum(i.quantity)::bigint as qty
      from public.order_items i where i.stock_reserved and i.order_id in (select sale_id from window_sales where channel = 'site') group by i.order_id
    union all
    select 'pdv', i.sale_id, sum(i.quantity)::bigint
      from public.pos_sale_items i where i.stock_tracked and i.sale_id in (select sale_id from window_sales where channel = 'pdv') group by i.sale_id
    union all
    select 'marketplace', l.order_id, sum(l.quantity)::bigint
      from public.sales_channel_stock_lines l where l.present and l.order_id in (select sale_id from window_sales where channel = 'marketplace') group by l.order_id
  ),
  moved as (
    select case m.reference_type when 'order' then 'site' when 'pos_sale' then 'pdv' else 'marketplace' end as channel,
           m.reference_id as sale_id, m.tenant_id,
           (-sum(m.delta))::bigint as qty,
           bool_and(inv.stock_quantity = last.balance_after) as balance_ok
      from public.inventory_movements m
      join public.product_inventory inv on inv.id = m.inventory_id and inv.tenant_id = m.tenant_id
      cross join lateral (
        select l.balance_after from public.inventory_movements l
         where l.inventory_id = m.inventory_id order by l.created_at desc, l.id desc limit 1
      ) last
     where m.reason = 'sale' and m.reference_type in ('order', 'pos_sale', 'sales_channel_order')
       and m.reference_id in (select sale_id from window_sales)
     group by 1, 2, 3
  ),
  sale_check as (
    select s.channel, s.tenant_id, s.sale_id,
           coalesce(e.qty, 0) > 0 and mv.sale_id is not null and mv.qty = e.qty and mv.balance_ok as reconciled
      from window_sales s
      left join expected e on e.channel = s.channel and e.sale_id = s.sale_id
      left join moved mv on mv.channel = s.channel and mv.sale_id = s.sale_id and mv.tenant_id = s.tenant_id
  )`;

/**
 * Calcula o placar de uma semana (segunda 00:00 a segunda 00:00, horário de
 * Brasília). `weekOf` é qualquer data AAAA-MM-DD da semana; sem ela, a semana
 * fechada anterior. `excluded` é a lista de UUIDs de lojas internas ou de teste.
 * `only` restringe o cálculo a certas lojas e existe para testes; o CLI não o usa.
 */
export async function computeScoreboard(client, { weekOf, excluded, only = null }) {
  if (!Array.isArray(excluded)) throw new Error("A lista de exclusão é obrigatória (pode ser vazia).");
  return withReadOnly(client, async (db) => {
    const { rows: [window] } = await db.query(
      `select w.week_start, w.week_start + interval '7 days' as week_end,
              (date_trunc('month', w.week_start at time zone $2::text) at time zone $2::text) as month_start,
              ((date_trunc('month', w.week_start at time zone $2::text) + interval '1 month') at time zone $2::text) as month_end,
              to_char(w.week_start at time zone $2::text, 'YYYY-MM-DD') as week_label,
              to_char(((w.week_start + interval '7 days') - interval '1 second') at time zone $2::text, 'YYYY-MM-DD') as week_last_day,
              to_char(date_trunc('month', w.week_start at time zone $2::text), 'YYYY-MM') as month_label
         from (select (date_trunc('week', coalesce($1::date, ((now() at time zone $2::text)::date - 7))::timestamp) at time zone $2::text) as week_start) w`,
      [weekOf ?? null, TIME_ZONE],
    );

    const weekParams = [excluded, only, window.week_start, window.week_end, PAID_STATUSES];

    // 1) lojas com venda e baixa conciliada. Denominador: lojas ativas no fim da semana
    // mais qualquer loja que vendeu (mesmo que hoje não esteja ativa), para a taxa nunca passar de 100%.
    const { rows: [sales] } = await db.query(
      `with ${SALES_CTE}, ${RECONCILED_CTES}
       select (select count(*) from public.tenants t
                where t.created_at < $4 and ${inScope("t.id")}
                  and (t.status = 'active' or t.id in (select tenant_id from window_sales)))::int as active_stores,
              (select count(*) from public.tenants t where t.id = any ($1::uuid[]) and ($2::uuid[] is null or t.id = any ($2::uuid[])))::int as excluded_found,
              count(distinct tenant_id)::int as stores_with_sale,
              count(distinct tenant_id) filter (where reconciled)::int as stores_with_reconciled_sale,
              count(*)::int as sales,
              count(*) filter (where reconciled)::int as reconciled_sales
         from sale_check`,
      weekParams,
    );

    // 2) lojas criadas na semana com a primeira venda em até 7 dias.
    const { rows: [cohort] } = await db.query(
      `with ${SALES_CTE},
       first_sale as (select tenant_id, min(sold_at) as first_sold_at from sales group by tenant_id),
       new_stores as (
         select t.id, t.created_at from public.tenants t
          where t.created_at >= $3 and t.created_at < $4 and ${inScope("t.id")}
       )
       select count(*)::int as cohort,
              count(*) filter (where f.first_sold_at is not null and f.first_sold_at < n.created_at + interval '7 days')::int as sold_within_7d,
              count(*) filter (where (f.first_sold_at is null or f.first_sold_at >= n.created_at + interval '7 days') and n.created_at + interval '7 days' > now())::int as still_observing
         from new_stores n left join first_sale f on f.tenant_id = n.id`,
      weekParams,
    );

    // 3) divergências de estoque a cada 1.000 movimentos (conferência e reconciliação).
    const { rows: [stock] } = await db.query(
      `select (select count(*) from public.inventory_movements m where m.created_at >= $3 and m.created_at < $4 and ${inScope("m.tenant_id")})::int as movements,
              (select count(*) from public.inventory_movements m where m.reason = 'count_adjustment' and m.created_at >= $3 and m.created_at < $4 and ${inScope("m.tenant_id")})::int as count_adjustments,
              (select count(*) from public.sales_channel_stock_decisions d where d.created_at >= $3 and d.created_at < $4 and ${inScope("d.tenant_id")})::int as channel_decisions`,
      [excluded, only, window.week_start, window.week_end],
    );

    // 4) assinaturas pagas e confirmadas: ativas, com fatura paga e confirmada por evento do gateway cobrindo a semana.
    const { rows: [subs] } = await db.query(
      `select count(*) filter (
                where s.status = 'active' and exists (
                  select 1 from public.billing_invoices b
                   where b.subscription_id = s.id and b.status = 'PAID' and b.confirmed_by_event_id is not null
                     and b.period_start < $4 and b.period_end >= $3))::int as paid_confirmed,
              count(*)::int as billable
         from public.subscriptions s
        where s.status in ('active', 'past_due') and s.created_at < $4 and ${inScope("s.tenant_id")}`,
      [excluded, only, window.week_start, window.week_end],
    );

    // 5) lojas que saíram no mês da semana (assinatura cancelada ou loja excluída).
    const { rows: [churn] } = await db.query(
      `with base as (
         select t.id, t.status, t.updated_at,
                (select min(s.cancelled_at) from public.subscriptions s where s.tenant_id = t.id and s.cancelled_at is not null) as cancelled_at
           from public.tenants t
          where t.created_at < $3 and ${inScope("t.id")}
       ), left_at as (
         select id, least(cancelled_at, case when status = 'deleted' then updated_at end) as left_at from base
       )
       select count(*) filter (where left_at is null or left_at >= $3)::int as stores_at_month_start,
              count(*) filter (where left_at >= $3 and left_at < $4)::int as left_in_month
         from left_at`,
      [excluded, only, window.month_start, window.month_end],
    );

    const divergences = toInt(stock.count_adjustments) + toInt(stock.channel_decisions);
    const movements = toInt(stock.movements);
    const withSale = toInt(sales.stores_with_sale);
    const active = toInt(sales.active_stores);
    return {
      week: { start: window.week_label, end: window.week_last_day, timeZone: TIME_ZONE },
      excludedStores: toInt(sales.excluded_found),
      activeStores: active,
      metrics: {
        storesWithPaidSale: ratio(withSale, active),
        storesWithReconciledStockSale: {
          ...ratio(toInt(sales.stores_with_reconciled_sale), withSale),
          ofActiveStores: ratio(toInt(sales.stores_with_reconciled_sale), active),
        },
        salesWithReconciledStock: ratio(toInt(sales.reconciled_sales), toInt(sales.sales)),
        newStoresFirstSaleWithin7Days: { ...ratio(toInt(cohort.sold_within_7d), toInt(cohort.cohort)), stillObserving: toInt(cohort.still_observing) },
        stockDivergencesPer1000Movements: {
          divergences,
          movements,
          per1000: movements > 0 ? Math.round((divergences / movements) * 10000) / 10 : null,
          countAdjustments: toInt(stock.count_adjustments),
          channelDecisions: toInt(stock.channel_decisions),
        },
        paidConfirmedSubscriptions: ratio(toInt(subs.paid_confirmed), toInt(subs.billable)),
        storesLeftInMonth: { ...ratio(toInt(churn.left_in_month), toInt(churn.stores_at_month_start)), month: window.month_label },
      },
    };
  });
}

const pct = (r) => (r.percent === null ? "sem base" : `${String(r.percent).replace(".", ",")}%`);
const line = (label, r, extra = "") => `${label}: ${r.numerator} de ${r.denominator} (${pct(r)})${extra}`;

export function formatScoreboard(result) {
  const m = result.metrics;
  const d = m.stockDivergencesPer1000Movements;
  return [
    `Placar Only Seller · semana ${result.week.start} a ${result.week.end} (${result.week.timeZone})`,
    `Lojas ativas: ${result.activeStores} · lojas internas/de teste fora da conta: ${result.excludedStores}`,
    "",
    line("PRINCIPAL · Lojas com venda e baixa de estoque conciliada", m.storesWithReconciledStockSale, ` — das lojas com venda; ${m.storesWithReconciledStockSale.ofActiveStores.numerator} de ${m.storesWithReconciledStockSale.ofActiveStores.denominator} das ativas`),
    line("1. Lojas com ao menos uma venda paga (site, PDV ou marketplace)", m.storesWithPaidSale, " — das ativas"),
    line("   Vendas com baixa de estoque conciliada", m.salesWithReconciledStock),
    line("2. Lojas novas com a primeira venda em até 7 dias", m.newStoresFirstSaleWithin7Days, ` — ${m.newStoresFirstSaleWithin7Days.stillObserving} ainda dentro dos 7 dias`),
    `3. Divergências de estoque: ${d.divergences} em ${d.movements} movimentos` + (d.per1000 === null ? " (sem base)" : ` = ${String(d.per1000).replace(".", ",")} a cada 1.000`) + ` (contagens ${d.countAdjustments}, decisões de canal ${d.channelDecisions})`,
    line("4. Assinaturas pagas e confirmadas na semana", m.paidConfirmedSubscriptions, " — das ativas ou em atraso"),
    line(`5. Lojas que saíram em ${m.storesLeftInMonth.month}`, m.storesLeftInMonth, " — das que existiam no início do mês"),
  ].join("\n");
}

function readArgs(argv) {
  const args = { json: false, noExclude: false, exclude: undefined, week: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") args.json = true;
    else if (arg === "--no-exclude") args.noExclude = true;
    else if (arg === "--exclude") args.exclude = argv[++i];
    else if (arg === "--week") args.week = argv[++i];
    else throw new Error(`Argumento desconhecido: ${arg.startsWith("--") ? arg : "(valor solto)"}.`);
  }
  if (args.week && !/^\d{4}-\d{2}-\d{2}$/.test(args.week)) throw new Error("--week espera AAAA-MM-DD.");
  if (!args.exclude && !args.noExclude) throw new Error("Informe --exclude <arquivo de IDs> ou, se não há contas internas, --no-exclude.");
  if (args.exclude && args.noExclude) throw new Error("Use --exclude ou --no-exclude, não os dois.");
  return args;
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const url = process.env.SCOREBOARD_DATABASE_URL?.trim();
  if (!url) throw new Error("Defina SCOREBOARD_DATABASE_URL (a conexão nunca é impressa).");
  const excluded = args.exclude ? parseExcludeList(readFileSync(resolve(args.exclude), "utf8")) : [];
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await computeScoreboard(client, { weekOf: args.week, excluded });
    console.log(args.json ? JSON.stringify(result, null, 2) : formatScoreboard(result));
  } finally {
    await client.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Mensagens próprias, sem a conexão, sem IDs e sem o texto do banco.
  main().catch((error) => {
    const known = error instanceof Error && /^(Informe|Use|Defina|--week|Argumento|Lista de exclusão|A lista)/.test(error.message);
    console.error(known ? error.message : "Falha ao calcular o placar (a conexão e o conteúdo do banco não são impressos).");
    process.exitCode = 1;
  });
}
