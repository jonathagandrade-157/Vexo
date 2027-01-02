-- JON-193: rentabilidade e margem de contribuição por produto, canal e pedido.
--
-- Princípios:
-- * Custo e taxas são os VIGENTES NA VENDA: a margem é fotografada quando a
--   venda se confirma (pedido do site aprovado, venda do PDV, pedido de
--   marketplace pago). Mudar custo médio ou taxa depois não reescreve o
--   passado.
-- * Custo ausente é explícito: a linha fica sem custo (nunca zero) e a
--   margem do pedido é marcada incompleta até alguém informar o custo.
-- * Nenhuma taxa é contada duas vezes: a margem prevista desconta as taxas
--   da regra do canal; a margem realizada parte do valor recebido e só
--   desconta as taxas que NÃO foram retidas no repasse.
-- * Devolução parcial (pós-venda do PDV) reduz receita, devolve o custo do
--   que voltou apto ao estoque e estorna a comissão proporcional quando a
--   regra diz que o canal devolve a comissão.

insert into public.permissions (key, group_name, description) values
  ('margin.view', 'margin', 'Ver margem, custo e rentabilidade por produto, canal e pedido'),
  ('margin.manage', 'margin', 'Configurar taxas por canal, informar custo ausente e calcular vendas anteriores');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'margin.view'), ('OWNER', 'margin.manage'),
    ('ADMIN', 'margin.view'), ('ADMIN', 'margin.manage'),
    ('MANAGER', 'margin.view')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

-- Regra de taxas por canal, versionada: nunca é alterada, cada mudança é
-- uma nova linha com valid_from. A venda usa a última com valid_from <= data da venda.
create table public.margin_fee_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  channel text not null check (channel in ('site', 'pos', 'mercadolivre', 'shopee', 'tiktokshop')),
  commission_bps integer not null check (commission_bps between 0 and 10000),
  fixed_fee_cents bigint not null default 0 check (fixed_fee_cents between 0 and 100000000),
  shipping_cost_cents bigint not null default 0 check (shipping_cost_cents between 0 and 100000000),
  -- true: comissão, taxa fixa e frete são descontados do repasse (marketplace).
  withheld_in_payout boolean not null,
  commission_refunded_on_return boolean not null default true,
  valid_from timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index margin_fee_rules_lookup on public.margin_fee_rules (tenant_id, channel, valid_from desc);

create table public.sale_margins (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  source_type text not null check (source_type in ('site_order', 'pos_sale', 'channel_order')),
  source_id uuid not null,
  channel text not null check (channel in ('site', 'pos', 'mercadolivre', 'shopee', 'tiktokshop')),
  reference text not null,
  sold_at timestamptz not null,
  status text not null default 'active' check (status in ('active', 'cancelled', 'refunded')),
  items_cents bigint not null check (items_cents >= 0),
  discount_cents bigint not null default 0 check (discount_cents >= 0),
  shipping_charged_cents bigint not null default 0 check (shipping_charged_cents >= 0),
  fee_rule_id uuid references public.margin_fee_rules (id),
  commission_bps integer not null default 0,
  commission_cents bigint not null default 0 check (commission_cents >= 0),
  fixed_fee_cents bigint not null default 0 check (fixed_fee_cents >= 0),
  shipping_cost_cents bigint not null default 0 check (shipping_cost_cents >= 0),
  withheld_in_payout boolean not null default false,
  commission_refunded_on_return boolean not null default true,
  -- Calculada depois da venda (vendas anteriores à funcionalidade): custo e
  -- taxa são os de hoje, não os da venda. A tela avisa.
  captured_late boolean not null default false,
  captured_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sale_margins_source unique (source_type, source_id)
);
create index sale_margins_period on public.sale_margins (tenant_id, sold_at desc);

create table public.sale_margin_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  margin_id uuid not null references public.sale_margins (id) on delete cascade,
  position integer not null,
  -- 'sale': item da venda; 'exchange': item levado numa troca do pós-venda.
  origin text not null default 'sale' check (origin in ('sale', 'exchange')),
  product_id uuid references public.products (id) on delete set null,
  variant_id uuid references public.product_variants (id) on delete set null,
  label text not null,
  sku text,
  quantity integer not null check (quantity > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  unit_cost_cents bigint check (unit_cost_cents is null or unit_cost_cents >= 0),
  cost_source text check (cost_source is null or cost_source in ('average', 'manual')),
  cost_informed_by uuid references auth.users (id) on delete set null,
  returned_quantity integer not null default 0,
  restocked_quantity integer not null default 0,
  pos_sale_item_id uuid,
  constraint sale_margin_lines_returns check (returned_quantity between 0 and quantity and restocked_quantity between 0 and returned_quantity),
  constraint sale_margin_lines_cost check ((unit_cost_cents is null) = (cost_source is null)),
  constraint sale_margin_lines_position unique (margin_id, position)
);
create index sale_margin_lines_margin on public.sale_margin_lines (margin_id);
create index sale_margin_lines_missing on public.sale_margin_lines (tenant_id) where unit_cost_cents is null;

-- Registro dos casos de pós-venda já aplicados à margem (idempotência).
create table public.sale_margin_returns (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  margin_id uuid not null references public.sale_margins (id) on delete cascade,
  after_sales_case_id uuid not null unique references public.after_sales_cases (id),
  protocol text not null,
  kind text not null,
  returned_cents bigint not null,
  restocked_cost_cents bigint not null,
  lost_cost_cents bigint not null,
  new_items_cents bigint not null,
  store_credit_cents bigint not null default 0,
  applied_at timestamptz not null default now()
);

do $$
declare
  t text;
begin
  foreach t in array array['margin_fee_rules', 'sale_margins', 'sale_margin_lines', 'sale_margin_returns'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'margin.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;
create trigger set_updated_at before update on public.sale_margins for each row execute function private.set_updated_at();

-- ---------------------------------------------------------------------
-- Captura (fotografia na venda)
-- ---------------------------------------------------------------------

create function private.margin_unit_cost(p_product uuid, p_variant uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select i.average_cost_cents from public.product_inventory i
   where i.product_id = p_product and i.variant_id is not distinct from p_variant
   limit 1;
$$;
revoke all on function private.margin_unit_cost(uuid, uuid) from public;

create function private.margin_rule(p_tenant uuid, p_channel text, p_at timestamptz)
returns public.margin_fee_rules
language sql
stable
security definer
set search_path = ''
as $$
  select r.* from public.margin_fee_rules r
   where r.tenant_id = p_tenant and r.channel = p_channel and r.valid_from <= p_at
   order by r.valid_from desc, r.created_at desc
   limit 1;
$$;
revoke all on function private.margin_rule(uuid, text, timestamptz) from public;

-- Comissão sobre os itens (sem frete) depois do desconto e das devoluções.
create function private.margin_commission(p_bps integer, p_base bigint)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select round(greatest(p_base, 0)::numeric * p_bps / 10000)::bigint;
$$;

-- Idempotente: a segunda chamada não muda nada, exceto completar as linhas
-- de um pedido de marketplace cujos itens chegaram depois do cabeçalho.
create function private.margin_capture(p_source_type text, p_source_id uuid, p_late boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_channel text;
  v_ref text;
  v_sold timestamptz;
  v_discount bigint := 0;
  v_shipping bigint := 0;
  v_fallback bigint := 0;
  v_items jsonb;
  v_items_cents bigint;
  v_rule public.margin_fee_rules;
  v_margin uuid;
  v_has_lines boolean;
  v_at timestamptz;
begin
  if p_source_type = 'site_order' then
    select o.tenant_id, 'site', o.order_number, o.created_at, round(coalesce(o.discount_total, 0) * 100)::bigint, round(coalesce(o.shipping_total, 0) * 100)::bigint
      into v_tenant, v_channel, v_ref, v_sold, v_discount, v_shipping
      from public.orders o where o.id = p_source_id and o.payment_status = 'APPROVED';
    select coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'variant_id', i.variant_id,
             'label', i.product_name || coalesce(' · ' || nullif(i.variant_label, ''), ''), 'sku', i.variant_sku,
             'quantity', i.quantity, 'unit_price_cents', round(i.unit_price * 100)::bigint) order by i.created_at, i.id), '[]'::jsonb)
      into v_items from public.order_items i where i.order_id = p_source_id;
  elsif p_source_type = 'pos_sale' then
    select s.tenant_id, 'pos', s.sale_number, s.created_at, greatest(round((s.subtotal - s.total) * 100)::bigint, 0)
      into v_tenant, v_channel, v_ref, v_sold, v_discount
      from public.pos_sales s where s.id = p_source_id;
    select coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'variant_id', i.variant_id,
             'label', i.product_name || coalesce(' · ' || nullif(i.variant_label, ''), ''), 'sku', i.sku,
             'quantity', i.quantity, 'unit_price_cents', round(i.unit_price * 100)::bigint, 'pos_sale_item_id', i.id) order by i.position), '[]'::jsonb)
      into v_items from public.pos_sale_items i where i.sale_id = p_source_id;
  elsif p_source_type = 'channel_order' then
    select o.tenant_id, o.channel, o.external_order_id, o.ordered_at, round(coalesce(o.paid_amount, o.total_amount, 0) * 100)::bigint
      into v_tenant, v_channel, v_ref, v_sold, v_fallback
      from public.sales_channel_orders o
     where o.id = p_source_id and o.vexo_status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED');
    -- Item do anúncio → produto pelo vínculo confirmado do anúncio.
    select coalesce(jsonb_agg(jsonb_build_object('product_id', l.product_id, 'variant_id', l.variant_id,
             'label', i.title || coalesce(' · ' || nullif(i.variation_label, ''), ''), 'sku', i.seller_sku,
             'quantity', i.quantity, 'unit_price_cents', round(i.unit_price * 100)::bigint) order by i.position), '[]'::jsonb)
      into v_items
      from public.sales_channel_order_items i
      join public.sales_channel_orders o on o.id = i.order_id
      left join public.sales_channel_listing_links l
        on l.tenant_id = o.tenant_id and l.channel = o.channel and l.external_account_id = o.external_account_id
       and l.external_item_id = i.external_item_id and l.external_variation_id = coalesce(i.external_variation_id, '')
     where i.order_id = p_source_id and i.quantity > 0;
  else
    raise exception 'invalid source type' using errcode = '22023';
  end if;
  if v_tenant is null then
    return null;
  end if;

  -- Já fotografada: só refaz as linhas de um pedido (site ou marketplace)
  -- cujos itens chegaram depois do cabeçalho (sem devolução nem custo informado).
  select id, (select count(*) from public.sale_margin_lines l where l.margin_id = m.id) = jsonb_array_length(v_items)
              or p_source_type = 'pos_sale'
              or exists (select 1 from public.sale_margin_lines l where l.margin_id = m.id and (l.cost_source = 'manual' or l.returned_quantity > 0))
    into v_margin, v_has_lines
    from public.sale_margins m where m.source_type = p_source_type and m.source_id = p_source_id;
  if v_margin is not null and (v_has_lines or jsonb_array_length(v_items) = 0) then
    return v_margin;
  end if;
  if v_margin is not null then
    delete from public.sale_margin_lines where margin_id = v_margin;
  end if;

  v_items_cents := coalesce((select sum((e ->> 'quantity')::bigint * (e ->> 'unit_price_cents')::bigint) from jsonb_array_elements(v_items) e), 0);
  if jsonb_array_length(v_items) = 0 then
    v_items_cents := v_fallback;
  end if;
  v_at := case when p_late then now() else v_sold end;
  v_rule := private.margin_rule(v_tenant, v_channel, greatest(v_at, v_sold));

  if v_margin is null then
    insert into public.sale_margins (tenant_id, source_type, source_id, channel, reference, sold_at, items_cents, discount_cents, shipping_charged_cents,
      fee_rule_id, commission_bps, commission_cents, fixed_fee_cents, shipping_cost_cents, withheld_in_payout, commission_refunded_on_return, captured_late)
    values (v_tenant, p_source_type, p_source_id, v_channel, v_ref, v_sold, v_items_cents, least(v_discount, v_items_cents), v_shipping,
      v_rule.id, coalesce(v_rule.commission_bps, 0), private.margin_commission(coalesce(v_rule.commission_bps, 0), v_items_cents - least(v_discount, v_items_cents)),
      coalesce(v_rule.fixed_fee_cents, 0), coalesce(v_rule.shipping_cost_cents, 0), coalesce(v_rule.withheld_in_payout, false),
      coalesce(v_rule.commission_refunded_on_return, true), p_late)
    on conflict (source_type, source_id) do nothing
    returning id into v_margin;
    if v_margin is null then
      return (select id from public.sale_margins where source_type = p_source_type and source_id = p_source_id);
    end if;
  else
    -- Itens do marketplace chegaram depois: recalcula a base com o que é real.
    update public.sale_margins m
       set items_cents = v_items_cents,
           commission_cents = private.margin_commission(m.commission_bps, v_items_cents - m.discount_cents)
     where m.id = v_margin;
  end if;

  insert into public.sale_margin_lines (tenant_id, margin_id, position, product_id, variant_id, label, sku, quantity, unit_price_cents, unit_cost_cents, cost_source, pos_sale_item_id)
  select v_tenant, v_margin, e.ord::int, (e.item ->> 'product_id')::uuid, (e.item ->> 'variant_id')::uuid, left(e.item ->> 'label', 300), e.item ->> 'sku',
         (e.item ->> 'quantity')::int, (e.item ->> 'unit_price_cents')::bigint,
         c.cost, case when c.cost is null then null else 'average' end, (e.item ->> 'pos_sale_item_id')::uuid
    from jsonb_array_elements(v_items) with ordinality e(item, ord)
    cross join lateral (select case when e.item ->> 'product_id' is null then null
                                    else private.margin_unit_cost((e.item ->> 'product_id')::uuid, (e.item ->> 'variant_id')::uuid) end as cost) c;
  return v_margin;
end;
$$;
revoke all on function private.margin_capture(text, uuid, boolean) from public;

-- Gatilhos ADIADOS para o fim da transação: a venda e seus itens são
-- gravados na mesma transação, em comandos separados.
create function private.margin_on_site_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := coalesce(to_jsonb(new) ->> 'order_id', to_jsonb(new) ->> 'id')::uuid;
  v_status text;
begin
  select payment_status into v_status from public.orders where id = v_id;
  if v_status = 'APPROVED' then
    perform private.margin_capture('site_order', v_id, false);
  elsif v_status = 'REFUNDED' then
    update public.sale_margins set status = 'refunded' where source_type = 'site_order' and source_id = v_id and status <> 'refunded';
  elsif v_status in ('CANCELLED', 'REJECTED') then
    update public.sale_margins set status = 'cancelled' where source_type = 'site_order' and source_id = v_id and status = 'active';
  end if;
  return null;
end;
$$;
revoke all on function private.margin_on_site_order() from public;
create constraint trigger margin_on_site_order after insert or update of payment_status on public.orders
  deferrable initially deferred for each row execute function private.margin_on_site_order();
create constraint trigger margin_on_site_order_items after insert on public.order_items
  deferrable initially deferred for each row execute function private.margin_on_site_order();

create function private.margin_on_pos_sale()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.margin_capture('pos_sale', new.id, false);
  return null;
end;
$$;
revoke all on function private.margin_on_pos_sale() from public;
create constraint trigger margin_on_pos_sale after insert on public.pos_sales
  deferrable initially deferred for each row execute function private.margin_on_pos_sale();

create function private.margin_on_channel_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Mesma função para o pedido e seus itens: lê a coluna certa sem citar campo inexistente.
  v_id uuid := coalesce(to_jsonb(new) ->> 'order_id', to_jsonb(new) ->> 'id')::uuid;
  v_status text;
begin
  select vexo_status into v_status from public.sales_channel_orders where id = v_id;
  if v_status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED') then
    perform private.margin_capture('channel_order', v_id, false);
  elsif v_status = 'CANCELLED' then
    update public.sale_margins set status = 'cancelled' where source_type = 'channel_order' and source_id = v_id and status = 'active';
  end if;
  return null;
end;
$$;
revoke all on function private.margin_on_channel_order() from public;
create constraint trigger margin_on_channel_order after insert or update of vexo_status on public.sales_channel_orders
  deferrable initially deferred for each row execute function private.margin_on_channel_order();
create constraint trigger margin_on_channel_order_items after insert on public.sales_channel_order_items
  deferrable initially deferred for each row execute function private.margin_on_channel_order();

-- Pós-venda resolvido: devolve receita, recupera o custo do que voltou apto,
-- registra a perda do avariado e soma os itens levados na troca (custo de hoje,
-- que é o vigente na troca).
create function private.margin_apply_after_sales(p_case_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case record;
  v_margin uuid;
  v_returned bigint := 0;
  v_restocked bigint := 0;
  v_lost bigint := 0;
  v_new bigint := 0;
  v_credit bigint := 0;
  v_pos integer;
  r record;
begin
  select * into v_case from public.after_sales_cases where id = p_case_id and status = 'resolved';
  if v_case.id is null or exists (select 1 from public.sale_margin_returns where after_sales_case_id = p_case_id) then
    return;
  end if;
  v_margin := private.margin_capture('pos_sale', v_case.pos_sale_id, true);
  if v_margin is null then
    return;
  end if;
  for r in
    select ci.received_quantity, ci.apt_quantity, l.id as line_id, l.unit_price_cents, l.unit_cost_cents
      from public.after_sales_case_items ci
      join public.sale_margin_lines l on l.margin_id = v_margin and l.pos_sale_item_id = ci.pos_sale_item_id
     where ci.case_id = p_case_id and ci.received_quantity > 0
  loop
    update public.sale_margin_lines
       set returned_quantity = returned_quantity + r.received_quantity,
           restocked_quantity = restocked_quantity + r.apt_quantity
     where id = r.line_id;
    v_returned := v_returned + r.received_quantity * r.unit_price_cents;
    v_restocked := v_restocked + r.apt_quantity * coalesce(r.unit_cost_cents, 0);
    v_lost := v_lost + (r.received_quantity - r.apt_quantity) * coalesce(r.unit_cost_cents, 0);
  end loop;
  select coalesce(max(position), 0) into v_pos from public.sale_margin_lines where margin_id = v_margin;
  for r in select * from public.after_sales_exchange_items where case_id = p_case_id order by id loop
    v_pos := v_pos + 1;
    insert into public.sale_margin_lines (tenant_id, margin_id, position, origin, product_id, variant_id, label, quantity, unit_price_cents, unit_cost_cents, cost_source)
    select v_case.tenant_id, v_margin, v_pos, 'exchange', r.product_id, r.variant_id, r.label, r.quantity, round(r.unit_price * 100)::bigint, c, case when c is null then null else 'average' end
      from (select case when r.product_id is null then null else private.margin_unit_cost(r.product_id, r.variant_id) end as c) x;
    v_new := v_new + r.quantity * round(r.unit_price * 100)::bigint;
  end loop;
  select coalesce(sum(round(s.amount * 100)), 0)::bigint into v_credit
    from public.after_sales_settlements s where s.case_id = p_case_id and s.kind = 'store_credit';
  insert into public.sale_margin_returns (tenant_id, margin_id, after_sales_case_id, protocol, kind, returned_cents, restocked_cost_cents, lost_cost_cents, new_items_cents, store_credit_cents)
  values (v_case.tenant_id, v_margin, p_case_id, v_case.protocol, v_case.kind, v_returned, v_restocked, v_lost, v_new, v_credit);
  update public.sale_margins m set updated_at = now() where m.id = v_margin;
end;
$$;
revoke all on function private.margin_apply_after_sales(uuid) from public;

create function private.margin_on_after_sales()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'resolved' then
    perform private.margin_apply_after_sales(new.id);
  end if;
  return null;
end;
$$;
revoke all on function private.margin_on_after_sales() from public;
create constraint trigger margin_on_after_sales after update of status on public.after_sales_cases
  deferrable initially deferred for each row execute function private.margin_on_after_sales();

-- ---------------------------------------------------------------------
-- Cálculo
-- ---------------------------------------------------------------------

-- Uma linha por venda com todos os componentes da margem. As devoluções
-- já estão nas linhas (returned/restocked); a comissão é estornada na
-- proporção quando a regra manda.
create function private.margin_rows(p_tenant uuid, p_from timestamptz, p_to timestamptz, p_channel text)
returns table (
  margin_id uuid, source_type text, source_id uuid, channel text, reference text, sold_at timestamptz, status text, captured_late boolean,
  has_rule boolean, withheld boolean,
  gross_cents bigint, discount_cents bigint, shipping_charged_cents bigint, returned_cents bigint, net_revenue_cents bigint,
  cost_cents bigint, missing_cost_lines integer, commission_cents bigint, fixed_fee_cents bigint, shipping_cost_cents bigint,
  contribution_cents bigint, store_credit_cents bigint, expected_payout_cents bigint, received_cents bigint, open_cents bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with base as (
    select m.*,
           coalesce(sum(l.quantity::bigint * l.unit_price_cents), 0)::bigint as gross,
           coalesce(sum(l.returned_quantity::bigint * l.unit_price_cents), 0)::bigint as returned,
           coalesce(sum((l.quantity - l.restocked_quantity)::bigint * l.unit_cost_cents) filter (where l.unit_cost_cents is not null), 0)::bigint as cost,
           count(*) filter (where l.unit_cost_cents is null and l.quantity > l.restocked_quantity)::int as missing,
           count(l.id) as lines
      from public.sale_margins m
      left join public.sale_margin_lines l on l.margin_id = m.id
     where m.tenant_id = p_tenant and m.sold_at >= p_from and m.sold_at < p_to
       and (p_channel is null or m.channel = p_channel)
     group by m.id
  ), calc as (
    select b.*,
           -- Pedido de marketplace sem itens: a base é o valor pago.
           case when b.lines = 0 then b.items_cents else b.gross end as gross_eff,
           coalesce((select sum(r.store_credit_cents) from public.sale_margin_returns r where r.margin_id = b.id), 0)::bigint as credit
      from base b
  ), money as (
    select c.*,
           c.gross_eff - c.discount_cents - c.returned + c.shipping_charged_cents as net_rev,
           case when c.commission_refunded_on_return and c.returned > 0
                then private.margin_commission(c.commission_bps, c.gross_eff - c.discount_cents - c.returned)
                else c.commission_cents end as commission
      from calc c
  ), received as (
    select mo.id,
           coalesce(sum(case when t.direction = 'receivable' then t.paid_cents else -t.paid_cents end), 0)::bigint as received,
           coalesce(sum(case when t.status in ('open', 'partial') and t.direction = 'receivable' then t.amount_cents - t.paid_cents - t.adjusted_cents else 0 end), 0)::bigint as open,
           count(t.id) as titles
      from money mo
      left join public.finance_titles t on t.tenant_id = mo.tenant_id and t.status <> 'cancelled'
        and ((t.source_type = mo.source_type and t.source_id = mo.source_id)
          or (mo.source_type = 'pos_sale' and t.source_type = 'after_sales'
              and t.source_id in (select ac.id from public.after_sales_cases ac where ac.pos_sale_id = mo.source_id)))
     group by mo.id
  )
  select mo.id, mo.source_type, mo.source_id, mo.channel, mo.reference, mo.sold_at, mo.status, mo.captured_late,
         mo.fee_rule_id is not null, mo.withheld_in_payout,
         mo.gross_eff, mo.discount_cents, mo.shipping_charged_cents, mo.returned, mo.net_rev,
         mo.cost, mo.missing, mo.commission, mo.fixed_fee_cents, mo.shipping_cost_cents,
         mo.net_rev - mo.cost - mo.commission - mo.fixed_fee_cents - mo.shipping_cost_cents,
         mo.credit,
         mo.net_rev + mo.credit - case when mo.withheld_in_payout then mo.commission + mo.fixed_fee_cents + mo.shipping_cost_cents else 0 end,
         case when r.titles = 0 then null else r.received end,
         r.open
    from money mo join received r on r.id = mo.id;
$$;
revoke all on function private.margin_rows(uuid, timestamptz, timestamptz, text) from public;

create function private.margin_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, p_permission) then
    raise exception 'insufficient permission for margin' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.margin_require(uuid, text) from public;

-- Relatório do período: resumo, canais, produtos, pedidos e custos ausentes.
-- Vendas canceladas/estornadas aparecem na lista de pedidos, fora dos totais.
create function public.margin_report(p_tenant_id uuid, p_from date, p_to date, p_channel text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_from timestamptz;
  v_to timestamptz;
begin
  perform private.margin_require(p_tenant_id, 'margin.view');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'invalid period' using errcode = '22023';
  end if;
  if p_channel is not null and p_channel not in ('site', 'pos', 'mercadolivre', 'shopee', 'tiktokshop') then
    raise exception 'invalid channel' using errcode = '22023';
  end if;
  v_from := p_from::timestamp at time zone 'America/Sao_Paulo';
  v_to := (p_to + 1)::timestamp at time zone 'America/Sao_Paulo';
  return (
    with r as (select * from private.margin_rows(p_tenant_id, v_from, v_to, p_channel)),
    act as (select * from r where r.status = 'active'),
    sums as (
      select count(*)::int as orders,
             coalesce(sum(net_revenue_cents), 0)::bigint as net_revenue,
             coalesce(sum(cost_cents), 0)::bigint as cost,
             coalesce(sum(commission_cents + fixed_fee_cents), 0)::bigint as fees,
             coalesce(sum(shipping_cost_cents), 0)::bigint as shipping,
             coalesce(sum(returned_cents), 0)::bigint as returned,
             coalesce(sum(contribution_cents), 0)::bigint as contribution,
             coalesce(sum(expected_payout_cents), 0)::bigint as expected,
             coalesce(sum(received_cents), 0)::bigint as received,
             coalesce(sum(expected_payout_cents) filter (where received_cents is not null), 0)::bigint as expected_with_receipt,
             coalesce(sum(open_cents), 0)::bigint as open,
             count(*) filter (where missing_cost_lines > 0)::int as incomplete,
             count(*) filter (where not has_rule)::int as without_rule,
             count(*) filter (where captured_late)::int as late
        from act
    ),
    lines as (
      -- Rateio por produto: desconto, taxas e frete proporcionais à receita de itens do pedido.
      select l.product_id, l.variant_id, min(l.label) as label, min(l.sku) as sku,
             sum(l.quantity - l.returned_quantity)::int as quantity,
             sum((l.quantity - l.returned_quantity)::bigint * l.unit_price_cents)::bigint as revenue,
             sum((l.quantity - l.restocked_quantity)::bigint * coalesce(l.unit_cost_cents, 0))::bigint as cost,
             count(*) filter (where l.unit_cost_cents is null and l.quantity > l.restocked_quantity)::int as missing,
             round(sum(case when a.gross_cents - a.returned_cents > 0
                    then ((l.quantity - l.returned_quantity)::numeric * l.unit_price_cents) / (a.gross_cents - a.returned_cents)
                         * (a.discount_cents - a.shipping_charged_cents + a.commission_cents + a.fixed_fee_cents + a.shipping_cost_cents)
                    else 0 end))::bigint as allocated
        from act a join public.sale_margin_lines l on l.margin_id = a.margin_id
       group by l.product_id, l.variant_id
    )
    select jsonb_build_object(
      'summary', (select to_jsonb(s) from sums s),
      'by_channel', coalesce((select jsonb_agg(c order by c.contribution desc) from (
         select a.channel, count(*)::int as orders, sum(a.net_revenue_cents)::bigint as net_revenue, sum(a.cost_cents)::bigint as cost,
                sum(a.commission_cents + a.fixed_fee_cents)::bigint as fees, sum(a.shipping_cost_cents)::bigint as shipping,
                sum(a.contribution_cents)::bigint as contribution, sum(a.expected_payout_cents)::bigint as expected,
                sum(a.received_cents)::bigint as received, count(*) filter (where a.missing_cost_lines > 0)::int as incomplete
           from act a group by a.channel) c), '[]'::jsonb),
      'by_product', coalesce((select jsonb_agg(p order by p.contribution desc) from (
         select x.product_id, x.variant_id, x.label, x.sku, x.quantity, x.revenue, x.cost, x.allocated as fees_and_discounts,
                x.revenue - x.cost - x.allocated as contribution, x.missing
           from lines x) p), '[]'::jsonb),
      'orders', coalesce((select jsonb_agg(o order by o.sold_at desc) from (select * from r order by r.sold_at desc limit 200) o), '[]'::jsonb),
      'missing_costs', coalesce((select jsonb_agg(mc order by mc.sold_at desc) from (
         select l.id as line_id, a.reference, a.channel, a.sold_at, l.label, l.sku, l.quantity, l.product_id, l.variant_id
           from act a join public.sale_margin_lines l on l.margin_id = a.margin_id
          where l.unit_cost_cents is null and l.quantity > l.restocked_quantity
          order by a.sold_at desc limit 100) mc), '[]'::jsonb)
    )
  );
end;
$$;
revoke execute on function public.margin_report(uuid, date, date, text) from public, anon;
grant execute on function public.margin_report(uuid, date, date, text) to authenticated;

-- Detalhe de uma venda: componentes, linhas e devoluções aplicadas.
create function public.margin_order(p_tenant_id uuid, p_margin_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_m public.sale_margins;
begin
  perform private.margin_require(p_tenant_id, 'margin.view');
  select * into v_m from public.sale_margins where id = p_margin_id and tenant_id = p_tenant_id;
  if v_m.id is null then
    raise exception 'margin not found' using errcode = 'P0002';
  end if;
  return (
    select to_jsonb(r) || jsonb_build_object(
      'lines', (select jsonb_agg(to_jsonb(l) - 'tenant_id' - 'cost_informed_by' order by l.position) from public.sale_margin_lines l where l.margin_id = v_m.id),
      'returns', coalesce((select jsonb_agg(to_jsonb(x) - 'tenant_id' order by x.applied_at) from public.sale_margin_returns x where x.margin_id = v_m.id), '[]'::jsonb),
      'rule', (select to_jsonb(fr) - 'tenant_id' - 'created_by' from public.margin_fee_rules fr where fr.id = v_m.fee_rule_id))
      from private.margin_rows(p_tenant_id, v_m.sold_at, v_m.sold_at + interval '1 microsecond', null) r
     where r.margin_id = v_m.id
  );
end;
$$;
revoke execute on function public.margin_order(uuid, uuid) from public, anon;
grant execute on function public.margin_order(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Gestão
-- ---------------------------------------------------------------------

-- Nova versão da regra do canal; vale para vendas a partir de agora.
create function public.margin_save_fee_rule(
  p_tenant_id uuid, p_channel text, p_commission_bps integer, p_fixed_fee_cents bigint, p_shipping_cost_cents bigint,
  p_withheld boolean, p_refund_on_return boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.margin_require(p_tenant_id, 'margin.manage');
  if p_channel is null or p_channel not in ('site', 'pos', 'mercadolivre', 'shopee', 'tiktokshop')
     or p_commission_bps is null or p_commission_bps not between 0 and 10000
     or coalesce(p_fixed_fee_cents, -1) not between 0 and 100000000
     or coalesce(p_shipping_cost_cents, -1) not between 0 and 100000000
     or p_withheld is null or p_refund_on_return is null then
    raise exception 'invalid fee rule' using errcode = '22023';
  end if;
  insert into public.margin_fee_rules (tenant_id, channel, commission_bps, fixed_fee_cents, shipping_cost_cents, withheld_in_payout,
    commission_refunded_on_return, created_by, created_by_name)
  values (p_tenant_id, p_channel, p_commission_bps, p_fixed_fee_cents, p_shipping_cost_cents, p_withheld, p_refund_on_return,
    auth.uid(), private.pos_current_user_name())
  returning id into v_id;
  perform private.log_audit(p_tenant_id, 'MARGIN_FEE_RULE_SAVED', 'margin_fee_rules', v_id::text, null,
    jsonb_build_object('channel', p_channel, 'commission_bps', p_commission_bps, 'fixed_fee_cents', p_fixed_fee_cents,
      'shipping_cost_cents', p_shipping_cost_cents, 'withheld', p_withheld, 'refund_on_return', p_refund_on_return));
  return jsonb_build_object('status', 'saved', 'rule_id', v_id);
end;
$$;
revoke execute on function public.margin_save_fee_rule(uuid, text, integer, bigint, bigint, boolean, boolean) from public, anon;
grant execute on function public.margin_save_fee_rule(uuid, text, integer, bigint, bigint, boolean, boolean) to authenticated;

-- Informa o custo de uma linha sem custo. Só preenche o que falta: custo
-- já fotografado na venda não é reescrito.
create function public.margin_set_missing_cost(p_tenant_id uuid, p_line_id uuid, p_unit_cost_cents bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line public.sale_margin_lines;
begin
  perform private.margin_require(p_tenant_id, 'margin.manage');
  if p_unit_cost_cents is null or p_unit_cost_cents not between 0 and 100000000000 then
    raise exception 'invalid cost' using errcode = '22023';
  end if;
  select * into v_line from public.sale_margin_lines where id = p_line_id and tenant_id = p_tenant_id for update;
  if v_line.id is null then
    raise exception 'line not found' using errcode = 'P0002';
  end if;
  if v_line.unit_cost_cents is not null then
    return jsonb_build_object('status', 'already_set', 'unit_cost_cents', v_line.unit_cost_cents, 'cost_source', v_line.cost_source);
  end if;
  update public.sale_margin_lines set unit_cost_cents = p_unit_cost_cents, cost_source = 'manual', cost_informed_by = auth.uid() where id = p_line_id;
  perform private.log_audit(p_tenant_id, 'MARGIN_COST_INFORMED', 'sale_margin_lines', p_line_id::text, null,
    jsonb_build_object('unit_cost_cents', p_unit_cost_cents, 'label', v_line.label));
  return jsonb_build_object('status', 'saved');
end;
$$;
revoke execute on function public.margin_set_missing_cost(uuid, uuid, bigint) from public, anon;
grant execute on function public.margin_set_missing_cost(uuid, uuid, bigint) to authenticated;

-- Vendas confirmadas antes desta funcionalidade: calcula com custo e taxa de
-- hoje, marcadas como "calculadas depois".
create function public.margin_backfill(p_tenant_id uuid, p_from date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from timestamptz;
  v_count integer := 0;
  r record;
begin
  perform private.margin_require(p_tenant_id, 'margin.manage');
  if p_from is null or p_from < current_date - 400 then
    raise exception 'invalid period' using errcode = '22023';
  end if;
  v_from := p_from::timestamp at time zone 'America/Sao_Paulo';
  for r in
    select 'site_order' as t, o.id from public.orders o
     where o.tenant_id = p_tenant_id and o.payment_status = 'APPROVED' and o.created_at >= v_from
       and not exists (select 1 from public.sale_margins m where m.source_type = 'site_order' and m.source_id = o.id)
    union all
    select 'pos_sale', s.id from public.pos_sales s
     where s.tenant_id = p_tenant_id and s.created_at >= v_from
       and not exists (select 1 from public.sale_margins m where m.source_type = 'pos_sale' and m.source_id = s.id)
    union all
    select 'channel_order', o.id from public.sales_channel_orders o
     where o.tenant_id = p_tenant_id and o.vexo_status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED') and o.ordered_at >= v_from
       and not exists (select 1 from public.sale_margins m where m.source_type = 'channel_order' and m.source_id = o.id)
    limit 5000
  loop
    if private.margin_capture(r.t, r.id, true) is not null then
      v_count := v_count + 1;
    end if;
  end loop;
  -- Pós-venda já resolvido dessas vendas.
  for r in
    select c.id from public.after_sales_cases c
     where c.tenant_id = p_tenant_id and c.status = 'resolved'
       and not exists (select 1 from public.sale_margin_returns x where x.after_sales_case_id = c.id)
       and exists (select 1 from public.sale_margins m where m.source_type = 'pos_sale' and m.source_id = c.pos_sale_id)
  loop
    perform private.margin_apply_after_sales(r.id);
  end loop;
  perform private.log_audit(p_tenant_id, 'MARGIN_BACKFILL', 'sale_margins', null, null, jsonb_build_object('from', p_from, 'captured', v_count));
  return jsonb_build_object('status', 'applied', 'captured', v_count);
end;
$$;
revoke execute on function public.margin_backfill(uuid, date) from public, anon;
grant execute on function public.margin_backfill(uuid, date) to authenticated;
