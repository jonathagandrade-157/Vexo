-- Resumo de vendas consolidado do painel (loja online, PDV e marketplaces).
--
-- Somente leitura: não altera pedido, estoque nem pagamento. O valor
-- vendido de cada canal segue as mesmas regras do estoque:
-- - marketplaces: pedido em estado "pago" pela função por canal
--   private.sales_channel_order_stock_state; "revisão" (cancelamento pedido,
--   devolução, reembolso parcial) aparece à parte e fica fora do total;
--   cancelado ou não pago não entra. O valor é o pago pelo comprador
--   (paid_amount), ou o total do pedido quando o canal não informa o pago;
-- - loja online: pedidos com status PAID, PREPARING, SHIPPED ou DELIVERED;
-- - PDV: vendas de balcão concluídas.
-- Só BRL entra na soma; pedidos de marketplace em outra moeda são contados
-- à parte. A data de referência é a do pagamento no canal
-- (external_closed_at) ou, sem ela, a do pedido no canal. O período segue o
-- horário de Brasília.
--
-- Permissão: reports.view (OWNER e ADMIN), ou administrador da plataforma.

create function public.sales_summary(p_tenant_id uuid, p_period text)
returns table (
  channel text,
  sold_amount numeric,
  sold_count bigint,
  review_amount numeric,
  review_count bigint,
  other_currency_count bigint,
  last_sale_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  v_start timestamptz;
begin
  if auth.uid() is null or not (private.has_permission(p_tenant_id, 'reports.view') or private.is_platform_admin()) then
    raise exception 'insufficient permission to view sales summary' using errcode = '42501';
  end if;

  v_start := case coalesce(p_period, 'today')
    when 'today' then v_today
    when '7d' then v_today - interval '6 days'
    when 'month' then date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'
  end;
  if v_start is null then
    raise exception 'invalid period' using errcode = '22023';
  end if;

  return query
  with marketplace as (
    select o.channel as ch,
           private.sales_channel_order_stock_state(o.channel, o.external_status) as state,
           upper(coalesce(o.currency, 'BRL')) = 'BRL' as brl,
           coalesce(o.paid_amount, o.total_amount, 0) as amount,
           coalesce(o.external_closed_at, o.ordered_at) as at
    from public.sales_channel_orders o
    where o.tenant_id = p_tenant_id
      and coalesce(o.external_closed_at, o.ordered_at) >= v_start
  ),
  rows as (
    select m.ch, m.state, m.brl, m.amount, m.at from marketplace m where m.state in ('paid', 'review')
    union all
    select 'online', 'paid', true, o.total, o.created_at
    from public.orders o
    where o.tenant_id = p_tenant_id and o.created_at >= v_start
      and o.status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED')
    union all
    select 'pdv', 'paid', true, s.total, s.created_at
    from public.pos_sales s
    where s.tenant_id = p_tenant_id and s.created_at >= v_start and s.status = 'completed'
  ),
  channels(ch, position) as (
    values ('online', 1), ('pdv', 2), ('mercadolivre', 3), ('shopee', 4), ('tiktokshop', 5)
  )
  select c.ch,
         coalesce(sum(r.amount) filter (where r.state = 'paid' and r.brl), 0)::numeric(14, 2),
         count(r.*) filter (where r.state = 'paid' and r.brl),
         coalesce(sum(r.amount) filter (where r.state = 'review' and r.brl), 0)::numeric(14, 2),
         count(r.*) filter (where r.state = 'review' and r.brl),
         count(r.*) filter (where not r.brl),
         max(r.at) filter (where r.state = 'paid' and r.brl)
  from channels c
  left join rows r on r.ch = c.ch
  group by c.ch, c.position
  order by c.position;
end;
$$;

comment on function public.sales_summary(uuid, text) is
  'Resumo de vendas do painel por canal (online, pdv, mercadolivre, shopee, tiktokshop) no período today, 7d ou month (horário de Brasília). Somente leitura; exige reports.view. Marketplaces seguem private.sales_channel_order_stock_state: pago soma, revisão aparece à parte, cancelado e não pago ficam fora. Só BRL entra na soma.';

revoke execute on function public.sales_summary(uuid, text) from public, anon;
grant execute on function public.sales_summary(uuid, text) to authenticated;

-- Filtro por loja e data dos marketplaces (orders já tem orders_tenant_created_idx).
create index if not exists sales_channel_orders_tenant_closed_idx
  on public.sales_channel_orders (tenant_id, (coalesce(external_closed_at, ordered_at)));

-- Sinais em tempo real para o painel: vendas e estoque.
--
-- Cada mudança relevante grava um registro novo (só loja, tópico e
-- instante; nenhum valor, item, saldo ou dado de cliente):
-- - sales: entra ou muda um pedido de marketplace, um pedido da loja
--   online ou uma venda de PDV;
-- - stock: muda o saldo de qualquer produto ou variação (inclusive a baixa
--   feita por venda em marketplace, que acontece na mesma transação).
-- É só inserção, de propósito: atualizar uma linha por loja faria compras
-- simultâneas disputarem a mesma trava no meio do checkout. O painel assina
-- os INSERTs pelo Supabase Realtime (postgres_changes, que respeita a RLS)
-- e recarrega a tela na hora; a consulta a cada 30 s fica de reserva. O
-- cron apaga sinais com mais de 15 minutos (prune_live_signals).
create table public.live_signals (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  topic text not null check (topic in ('sales', 'stock')),
  created_at timestamptz not null default now()
);

create index live_signals_created_idx on public.live_signals (created_at);

comment on table public.live_signals is
  'Sinal em tempo real de mudança nas vendas (topic=sales, reports.view) ou no estoque (topic=stock, products.view) da loja, sem valores nem dados de cliente. Só inserção, pelos triggers; lido via Realtime; apagado pelo cron depois de 15 minutos.';

alter table public.live_signals enable row level security;
revoke all on public.live_signals from anon, authenticated;
grant select on public.live_signals to authenticated;

create policy live_signals_select on public.live_signals
  for select to authenticated
  using (
    private.is_platform_admin()
    or (topic = 'sales' and private.has_permission(tenant_id, 'reports.view'))
    or (topic = 'stock' and private.has_permission(tenant_id, 'products.view'))
  );

-- TG_ARGV[0] é o tópico.
create function private.emit_live_signal()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.live_signals (tenant_id, topic) values (new.tenant_id, tg_argv[0]);
  return null;
end;
$$;

revoke all on function private.emit_live_signal() from public;

create trigger sales_channel_orders_live_signal_insert
  after insert on public.sales_channel_orders
  for each row execute function private.emit_live_signal('sales');

create trigger sales_channel_orders_live_signal_update
  after update on public.sales_channel_orders
  for each row
  when (old.external_status is distinct from new.external_status
        or old.paid_amount is distinct from new.paid_amount
        or old.total_amount is distinct from new.total_amount
        or old.currency is distinct from new.currency
        or old.external_closed_at is distinct from new.external_closed_at)
  execute function private.emit_live_signal('sales');

create trigger orders_live_signal_insert
  after insert on public.orders
  for each row execute function private.emit_live_signal('sales');

create trigger orders_live_signal_update
  after update on public.orders
  for each row
  when (old.status is distinct from new.status or old.total is distinct from new.total)
  execute function private.emit_live_signal('sales');

create trigger pos_sales_live_signal
  after insert on public.pos_sales
  for each row execute function private.emit_live_signal('sales');

create trigger product_inventory_live_signal_insert
  after insert on public.product_inventory
  for each row execute function private.emit_live_signal('stock');

create trigger product_inventory_live_signal_update
  after update on public.product_inventory
  for each row
  when (old.stock_quantity is distinct from new.stock_quantity)
  execute function private.emit_live_signal('stock');

create function public.prune_live_signals()
returns integer
language sql
security definer
set search_path = ''
as $$
  with gone as (
    delete from public.live_signals where created_at < now() - interval '15 minutes' returning 1
  )
  select count(*)::integer from gone;
$$;

revoke execute on function public.prune_live_signals() from public, anon, authenticated;
grant execute on function public.prune_live_signals() to service_role;

-- No Supabase a publicação existe; num Postgres puro (testes de integração)
-- ela pode não existir, e então não há o que publicar.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.live_signals;
  end if;
end;
$$;
