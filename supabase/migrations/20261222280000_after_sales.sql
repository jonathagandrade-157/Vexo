-- Trocas, devoluções parciais e atendimento pós-venda (JON-188).
--
-- Um atendimento (protocolo AT-000001 por loja) parte de uma venda do
-- balcão e separa três etapas independentes:
--   1. financeiro  — diferença calculada no servidor: o cliente paga
--      (cobrança), recebe de volta (reembolso em dinheiro/Pix/cartão) ou
--      fica com vale (crédito). Uma única liquidação por atendimento.
--   2. recebimento — as peças devolvidas chegam fisicamente (pode ser
--      parcial, em mais de uma vez).
--   3. inspeção    — cada peça recebida é classificada apta (volta ao
--      estoque, no depósito escolhido) ou avariada (não volta à venda).
-- Na troca, as peças novas saem do estoque na abertura (o cliente leva).
-- Tudo idempotente por chave; histórico em after_sales_events, com
-- operador, motivo e caixa. Dinheiro mexe na gaveta (pos_cash_movements).

insert into public.permissions (key, group_name, description) values
  ('after_sales.operate', 'after_sales', 'Abrir atendimentos, trocar, receber e inspecionar peças, emitir vale'),
  ('after_sales.refund', 'after_sales', 'Devolver dinheiro ao cliente (dinheiro, Pix ou cartão)');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'after_sales.operate'), ('OWNER', 'after_sales.refund'),
    ('ADMIN', 'after_sales.operate'), ('ADMIN', 'after_sales.refund'),
    ('MANAGER', 'after_sales.operate'), ('MANAGER', 'after_sales.refund'),
    ('OPERATOR', 'after_sales.operate')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.after_sales_cases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  protocol text not null,
  kind text not null check (kind in ('exchange', 'return')),
  status text not null default 'open' check (status in ('open', 'resolved', 'cancelled')),
  pos_sale_id uuid not null references public.pos_sales (id),
  reason text not null check (char_length(trim(reason)) between 1 and 300),
  customer_name text check (customer_name is null or char_length(customer_name) <= 200),
  returned_total numeric(12, 2) not null check (returned_total >= 0),
  new_items_total numeric(12, 2) not null default 0 check (new_items_total >= 0),
  -- > 0: cliente paga; < 0: loja devolve ou dá vale; 0: troca sem diferença.
  difference numeric(12, 2) not null,
  settlement_status text not null default 'pending' check (settlement_status in ('pending', 'settled', 'not_needed')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  opened_by uuid references auth.users (id) on delete set null,
  opened_by_name text,
  cash_session_id uuid references public.pos_cash_sessions (id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint after_sales_cases_protocol unique (tenant_id, protocol),
  constraint after_sales_cases_key unique (tenant_id, idempotency_key),
  constraint after_sales_cases_difference check (difference = new_items_total - returned_total)
);
create index after_sales_cases_tenant on public.after_sales_cases (tenant_id, created_at desc);
create index after_sales_cases_sale on public.after_sales_cases (pos_sale_id);

-- Peças que o cliente devolve.
create table public.after_sales_case_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  case_id uuid not null references public.after_sales_cases (id) on delete cascade,
  pos_sale_item_id uuid not null references public.pos_sale_items (id),
  product_id uuid references public.products (id) on delete set null,
  variant_id uuid references public.product_variants (id) on delete set null,
  label text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  received_quantity integer not null default 0,
  apt_quantity integer not null default 0,
  damaged_quantity integer not null default 0,
  restock_location_id uuid references public.stock_locations (id),
  inspection_note text check (inspection_note is null or char_length(inspection_note) <= 500),
  constraint after_sales_case_items_flow check (
    received_quantity between 0 and quantity
    and apt_quantity >= 0 and damaged_quantity >= 0
    and apt_quantity + damaged_quantity <= received_quantity),
  constraint after_sales_case_items_line unique (case_id, pos_sale_item_id)
);

-- Peças que o cliente leva na troca.
create table public.after_sales_exchange_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  case_id uuid not null references public.after_sales_cases (id) on delete cascade,
  product_id uuid references public.products (id) on delete set null,
  variant_id uuid references public.product_variants (id) on delete set null,
  label text not null,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  stock_tracked boolean not null
);

create table public.store_credits (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  code text not null,
  case_id uuid not null unique references public.after_sales_cases (id),
  customer_name text,
  amount numeric(12, 2) not null check (amount > 0),
  balance numeric(12, 2) not null check (balance >= 0 and balance <= amount),
  created_at timestamptz not null default now(),
  constraint store_credits_code unique (tenant_id, code)
);

create table public.after_sales_settlements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  case_id uuid not null unique references public.after_sales_cases (id),
  kind text not null check (kind in ('charge', 'refund', 'store_credit')),
  method text not null check (method in ('cash', 'pix', 'card', 'store_credit')),
  amount numeric(12, 2) not null check (amount > 0),
  cash_session_id uuid references public.pos_cash_sessions (id),
  store_credit_id uuid references public.store_credits (id),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  constraint after_sales_settlements_key unique (tenant_id, idempotency_key),
  constraint after_sales_settlements_shape check (
    (kind = 'store_credit' and method = 'store_credit' and store_credit_id is not null)
    or (kind in ('charge', 'refund') and method in ('cash', 'pix', 'card')))
);

create table public.after_sales_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  case_id uuid not null references public.after_sales_cases (id) on delete cascade,
  kind text not null,
  idempotency_key text,
  detail jsonb not null default '{}'::jsonb,
  actor_id uuid references auth.users (id) on delete set null,
  actor_name text,
  cash_session_id uuid references public.pos_cash_sessions (id),
  created_at timestamptz not null default now()
);
create index after_sales_events_case on public.after_sales_events (case_id, created_at);
create unique index after_sales_events_key on public.after_sales_events (tenant_id, idempotency_key) where idempotency_key is not null;

do $$
declare
  t text;
begin
  create trigger set_updated_at before update on public.after_sales_cases for each row execute function private.set_updated_at();
  foreach t in array array['after_sales_cases', 'after_sales_case_items', 'after_sales_exchange_items', 'store_credits', 'after_sales_settlements', 'after_sales_events'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff with after_sales.operate can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'after_sales.operate') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;

-- Gaveta: devolução (negativa) e cobrança de diferença (positiva).
alter table public.pos_cash_movements drop constraint pos_cash_movements_kind_check;
alter table public.pos_cash_movements drop constraint pos_cash_movements_kind_shape;
alter table public.pos_cash_movements
  add column after_sales_case_id uuid unique references public.after_sales_cases (id),
  add constraint pos_cash_movements_kind_check check (kind in ('opening', 'sale', 'after_sales')),
  add constraint pos_cash_movements_kind_shape check (
    (kind = 'opening' and sale_id is null and after_sales_case_id is null and amount >= 0)
    or (kind = 'sale' and sale_id is not null and after_sales_case_id is null and amount > 0)
    or (kind = 'after_sales' and sale_id is null and after_sales_case_id is not null and amount <> 0));

create or replace function private.pos_session_totals(p_cash_session_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'openingAmount', coalesce((select sum(m.amount) from public.pos_cash_movements m where m.cash_session_id = p_cash_session_id and m.kind = 'opening'), 0),
    'cashSalesTotal', coalesce((select sum(m.amount) from public.pos_cash_movements m where m.cash_session_id = p_cash_session_id and m.kind = 'sale'), 0),
    'afterSalesCashTotal', coalesce((select sum(m.amount) from public.pos_cash_movements m where m.cash_session_id = p_cash_session_id and m.kind = 'after_sales'), 0),
    'expectedCash', coalesce((select sum(m.amount) from public.pos_cash_movements m where m.cash_session_id = p_cash_session_id), 0),
    'pixTotal', coalesce((select sum(pp.amount) from public.pos_sale_payments pp join public.pos_sales s on s.id = pp.sale_id where s.cash_session_id = p_cash_session_id and pp.method = 'pix'), 0),
    'cardTotal', coalesce((select sum(pp.amount) from public.pos_sale_payments pp join public.pos_sales s on s.id = pp.sale_id where s.cash_session_id = p_cash_session_id and pp.method = 'card'), 0),
    'salesTotal', coalesce((select sum(s.total) from public.pos_sales s where s.cash_session_id = p_cash_session_id), 0),
    'saleCount', (select count(*) from public.pos_sales s where s.cash_session_id = p_cash_session_id),
    'afterSalesCount', (select count(*) from public.after_sales_settlements st where st.cash_session_id = p_cash_session_id)
  );
$$;

-- Movimentos de estoque do pós-venda.
alter table public.inventory_movements drop constraint inventory_movements_reason_check;
alter table public.inventory_movements add constraint inventory_movements_reason_check check (reason in (
  'purchase_receipt', 'purchase_return', 'external', 'reservation', 'reservation_release', 'reservation_consumed',
  'loss', 'damage', 'transfer_out', 'transfer_in', 'count_adjustment', 'opening_balance',
  'after_sales_exchange', 'after_sales_restock'));

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------

create function private.after_sales_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, p_permission) then
    raise exception 'insufficient permission for after-sales' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.after_sales_require(uuid, text) from public;

create function private.after_sales_event(p_case_id uuid, p_kind text, p_key text, p_detail jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  select tenant_id into v_tenant from public.after_sales_cases where id = p_case_id;
  insert into public.after_sales_events (tenant_id, case_id, kind, idempotency_key, detail, actor_id, actor_name, cash_session_id)
  values (v_tenant, p_case_id, p_kind, p_key, coalesce(p_detail, '{}'::jsonb), auth.uid(), private.pos_current_user_name(),
          (select id from public.pos_cash_sessions where tenant_id = v_tenant and status = 'open'));
  perform private.log_audit(v_tenant, 'AFTER_SALES_' || upper(p_kind), 'after_sales_cases', p_case_id::text, null, coalesce(p_detail, '{}'::jsonb));
end;
$$;
revoke all on function private.after_sales_event(uuid, text, text, jsonb) from public;

create function private.after_sales_refresh(p_case_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.after_sales_cases c
     set status = 'resolved', resolved_at = now()
   where c.id = p_case_id and c.status = 'open'
     and c.settlement_status in ('settled', 'not_needed')
     and not exists (
       select 1 from public.after_sales_case_items i
       where i.case_id = c.id and i.apt_quantity + i.damaged_quantity < i.quantity);
end;
$$;
revoke all on function private.after_sales_refresh(uuid) from public;

create function private.after_sales_case_json(p_case_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'case_id', c.id, 'protocol', c.protocol, 'kind', c.kind, 'status', c.status,
    'returned_total', c.returned_total, 'new_items_total', c.new_items_total, 'difference', c.difference,
    'settlement_status', c.settlement_status)
  from public.after_sales_cases c where c.id = p_case_id;
$$;
revoke all on function private.after_sales_case_json(uuid) from public;

-- ---------------------------------------------------------------------
-- Localizar a venda
-- ---------------------------------------------------------------------

-- Número da venda (completo ou final) → itens com quanto ainda pode voltar.
create function public.after_sales_find_sale(p_tenant_id uuid, p_query text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := trim(coalesce(p_query, ''));
  v_sale record;
begin
  perform private.after_sales_require(p_tenant_id, 'after_sales.operate');
  if char_length(v_q) < 3 then
    return null;
  end if;
  select s.* into v_sale from public.pos_sales s
   where s.tenant_id = p_tenant_id and (s.sale_number = v_q or s.sale_number ilike '%' || v_q)
   order by s.created_at desc limit 1;
  if v_sale.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'sale_id', v_sale.id, 'sale_number', v_sale.sale_number, 'created_at', v_sale.created_at,
    'total', v_sale.total, 'operator_name', v_sale.operator_name,
    'payment_method', (select method from public.pos_sale_payments where sale_id = v_sale.id),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'sale_item_id', i.id, 'product_id', i.product_id, 'variant_id', i.variant_id,
        'label', i.product_name || coalesce(' · ' || i.variant_label, ''), 'sku', i.sku,
        'quantity', i.quantity, 'unit_price', i.unit_price,
        'returnable', i.quantity - coalesce((
          select sum(ci.quantity) from public.after_sales_case_items ci join public.after_sales_cases c on c.id = ci.case_id
          where ci.pos_sale_item_id = i.id and c.status <> 'cancelled'), 0)
      ) order by i.position)
      from public.pos_sale_items i where i.sale_id = v_sale.id), '[]'::jsonb),
    'cases', coalesce((
      select jsonb_agg(jsonb_build_object('case_id', c.id, 'protocol', c.protocol, 'status', c.status) order by c.created_at)
      from public.after_sales_cases c where c.pos_sale_id = v_sale.id), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.after_sales_find_sale(uuid, text) from public, anon;
grant execute on function public.after_sales_find_sale(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- Abrir atendimento (troca ou devolução)
-- ---------------------------------------------------------------------

-- p_items: [{sale_item_id, quantity}] devolvidas.
-- p_new_items: [{product_id, variant_id, quantity}] levadas na troca.
create function public.after_sales_open_case(
  p_tenant_id uuid, p_key text, p_sale_id uuid, p_kind text, p_reason text, p_customer_name text,
  p_items jsonb, p_new_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing uuid;
  v_sale record;
  v_case uuid;
  v_number integer;
  v_line record;
  v_returned numeric(12, 2) := 0;
  v_new numeric(12, 2) := 0;
  v_price numeric(12, 2);
  v_label text;
  v_tracked boolean;
  v_new_items jsonb := coalesce(p_new_items, '[]'::jsonb);
begin
  perform private.after_sales_require(p_tenant_id, 'after_sales.operate');
  if p_key is null or char_length(p_key) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('after_sales:' || p_tenant_id::text, 0));
  select id into v_existing from public.after_sales_cases where tenant_id = p_tenant_id and idempotency_key = p_key;
  if v_existing is not null then
    return private.after_sales_case_json(v_existing) || jsonb_build_object('status_code', 'duplicate');
  end if;

  if p_kind not in ('exchange', 'return') or nullif(trim(coalesce(p_reason, '')), '') is null
     or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'invalid after-sales request' using errcode = '22023';
  end if;
  if p_kind = 'exchange' and (jsonb_typeof(v_new_items) <> 'array' or jsonb_array_length(v_new_items) = 0) then
    raise exception 'an exchange needs the new items' using errcode = '22023';
  end if;
  if p_kind = 'return' and jsonb_array_length(v_new_items) > 0 then
    raise exception 'a return does not take new items' using errcode = '22023';
  end if;

  select * into v_sale from public.pos_sales where id = p_sale_id and tenant_id = p_tenant_id for update;
  if v_sale.id is null then
    raise exception 'sale not found for this store' using errcode = 'P0002';
  end if;

  v_number := coalesce((select max(substring(protocol from 4)::integer) from public.after_sales_cases where tenant_id = p_tenant_id), 0) + 1;
  insert into public.after_sales_cases (tenant_id, protocol, kind, pos_sale_id, reason, customer_name, returned_total, new_items_total, difference,
                                        idempotency_key, opened_by, opened_by_name, cash_session_id)
  values (p_tenant_id, 'AT-' || lpad(v_number::text, 6, '0'), p_kind, v_sale.id, trim(p_reason), nullif(trim(coalesce(p_customer_name, '')), ''),
          0, 0, 0, p_key, auth.uid(), private.pos_current_user_name(),
          (select id from public.pos_cash_sessions where tenant_id = p_tenant_id and status = 'open'))
  returning id into v_case;

  -- Peças devolvidas: só da própria venda, até o que ainda não voltou.
  for v_line in
    select i.*, (e->>'quantity')::integer as qty,
           i.quantity - coalesce((
             select sum(ci.quantity) from public.after_sales_case_items ci join public.after_sales_cases c on c.id = ci.case_id
             where ci.pos_sale_item_id = i.id and c.status <> 'cancelled' and c.id <> v_case), 0) as returnable
    from jsonb_array_elements(p_items) e
    left join public.pos_sale_items i on i.id = (e->>'sale_item_id')::uuid and i.sale_id = v_sale.id
  loop
    if v_line.id is null then
      raise exception 'item does not belong to this sale' using errcode = 'P0002';
    end if;
    if v_line.qty is null or v_line.qty < 1 or v_line.qty > v_line.returnable then
      raise exception 'quantity above what can still be returned' using errcode = 'P0001';
    end if;
    insert into public.after_sales_case_items (tenant_id, case_id, pos_sale_item_id, product_id, variant_id, label, quantity, unit_price)
    values (p_tenant_id, v_case, v_line.id, v_line.product_id, v_line.variant_id,
            v_line.product_name || coalesce(' · ' || v_line.variant_label, ''), v_line.qty, v_line.unit_price);
    v_returned := v_returned + v_line.unit_price * v_line.qty;
  end loop;

  -- Peças novas: preço atual do catálogo (mesma regra do PDV) e baixa já.
  for v_line in
    select (e->>'product_id')::uuid as product_id, nullif(e->>'variant_id', '')::uuid as variant_id, (e->>'quantity')::integer as qty,
           p.id as product_row, p.name, p.status, coalesce(p.promotional_price, p.price) as product_price,
           v.id as variant_row, v.product_id as variant_product, v.is_active, coalesce(v.promotional_price, v.price) as variant_price
    from jsonb_array_elements(v_new_items) e
    left join public.products p on p.id = (e->>'product_id')::uuid and p.tenant_id = p_tenant_id
    left join public.product_variants v on v.id = nullif(e->>'variant_id', '')::uuid and v.tenant_id = p_tenant_id
    order by coalesce(nullif(e->>'variant_id', '')::uuid, (e->>'product_id')::uuid)
  loop
    if v_line.product_row is null or v_line.status <> 'active' or v_line.qty is null or v_line.qty < 1 then
      raise exception 'product is not available for this store' using errcode = 'P0001';
    end if;
    if v_line.variant_id is not null then
      if v_line.variant_row is null or v_line.variant_product <> v_line.product_id or not v_line.is_active then
        raise exception 'the selected option is no longer available' using errcode = 'P0001';
      end if;
      v_price := v_line.variant_price;
      v_label := v_line.name || coalesce(' · ' || private.sales_channel_variant_label(v_line.variant_id), '');
    else
      if exists (select 1 from public.product_variants pv where pv.product_id = v_line.product_id) then
        raise exception 'this product requires selecting a variant' using errcode = 'P0001';
      end if;
      v_price := v_line.product_price;
      v_label := v_line.name;
    end if;
    v_tracked := false;
    if exists (select 1 from public.product_inventory where tenant_id = p_tenant_id and product_id = v_line.product_id and variant_id is not distinct from v_line.variant_id) then
      perform set_config('vexo.inventory_reason', 'after_sales_exchange', true);
      update public.product_inventory set stock_quantity = stock_quantity - v_line.qty, updated_at = now()
       where tenant_id = p_tenant_id and product_id = v_line.product_id and variant_id is not distinct from v_line.variant_id
         and stock_quantity >= v_line.qty;
      perform set_config('vexo.inventory_reason', '', true);
      if not found then
        raise exception 'insufficient stock for product %', v_line.name using errcode = 'P0001';
      end if;
      v_tracked := true;
    end if;
    insert into public.after_sales_exchange_items (tenant_id, case_id, product_id, variant_id, label, quantity, unit_price, stock_tracked)
    values (p_tenant_id, v_case, v_line.product_id, v_line.variant_id, v_label, v_line.qty, v_price, v_tracked);
    v_new := v_new + v_price * v_line.qty;
  end loop;

  update public.after_sales_cases
     set returned_total = v_returned, new_items_total = v_new, difference = v_new - v_returned,
         settlement_status = case when v_new - v_returned = 0 then 'not_needed' else 'pending' end
   where id = v_case;
  perform private.after_sales_event(v_case, 'opened', null, jsonb_build_object(
    'kind', p_kind, 'sale_number', v_sale.sale_number, 'reason', trim(p_reason),
    'returned_total', v_returned, 'new_items_total', v_new, 'difference', v_new - v_returned));
  return private.after_sales_case_json(v_case) || jsonb_build_object('status_code', 'applied');
end;
$$;
revoke execute on function public.after_sales_open_case(uuid, text, uuid, text, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.after_sales_open_case(uuid, text, uuid, text, text, text, jsonb, jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- Financeiro: uma liquidação por atendimento
-- ---------------------------------------------------------------------

-- Diferença > 0: p_method cash/pix/card (cliente paga).
-- Diferença < 0: p_method store_credit (vale) ou cash/pix/card (reembolso,
-- exige after_sales.refund). Dinheiro exige caixa aberto com saldo.
create function public.after_sales_settle(p_tenant_id uuid, p_case_id uuid, p_key text, p_method text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case record;
  v_prev record;
  v_kind text;
  v_amount numeric(12, 2);
  v_session uuid;
  v_credit uuid;
  v_code text;
  v_settlement uuid;
begin
  perform private.after_sales_require(p_tenant_id, 'after_sales.operate');
  if p_key is null or char_length(p_key) not between 8 and 120 or p_method not in ('cash', 'pix', 'card', 'store_credit') then
    raise exception 'invalid settlement' using errcode = '22023';
  end if;
  select * into v_case from public.after_sales_cases where id = p_case_id and tenant_id = p_tenant_id for update;
  if v_case.id is null then
    raise exception 'case not found for this store' using errcode = 'P0002';
  end if;

  select * into v_prev from public.after_sales_settlements where tenant_id = p_tenant_id and idempotency_key = p_key;
  if v_prev.id is not null then
    if v_prev.case_id <> p_case_id then
      raise exception 'idempotency key already used for another case' using errcode = '23505';
    end if;
    return private.after_sales_case_json(p_case_id) || jsonb_build_object('status_code', 'duplicate', 'amount', v_prev.amount,
      'store_credit_code', (select code from public.store_credits where id = v_prev.store_credit_id));
  end if;
  if v_case.status <> 'open' then
    raise exception 'case is not open' using errcode = 'P0001';
  end if;
  if v_case.settlement_status <> 'pending' then
    raise exception 'case already settled' using errcode = 'P0001';
  end if;

  v_amount := abs(v_case.difference);
  if v_case.difference > 0 then
    if p_method = 'store_credit' then
      raise exception 'the customer pays the difference with cash, pix or card' using errcode = '22023';
    end if;
    v_kind := 'charge';
  elsif p_method = 'store_credit' then
    v_kind := 'store_credit';
  else
    v_kind := 'refund';
    if not private.has_permission(p_tenant_id, 'after_sales.refund') then
      raise exception 'insufficient permission to refund' using errcode = '42501';
    end if;
  end if;

  select id into v_session from public.pos_cash_sessions where tenant_id = p_tenant_id and status = 'open' for update;
  if p_method = 'cash' then
    if v_session is null then
      raise exception 'open the cash register first' using errcode = 'P0001';
    end if;
    if v_kind = 'refund' and ((private.pos_session_totals(v_session)->>'expectedCash')::numeric) < v_amount then
      raise exception 'not enough cash in the drawer' using errcode = 'P0001';
    end if;
  end if;

  if v_kind = 'store_credit' then
    loop
      v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
      exit when not exists (select 1 from public.store_credits where tenant_id = p_tenant_id and code = v_code);
    end loop;
    insert into public.store_credits (tenant_id, code, case_id, customer_name, amount, balance)
    values (p_tenant_id, v_code, p_case_id, v_case.customer_name, v_amount, v_amount)
    returning id into v_credit;
  end if;

  insert into public.after_sales_settlements (tenant_id, case_id, kind, method, amount, cash_session_id, store_credit_id, idempotency_key, created_by, created_by_name)
  values (p_tenant_id, p_case_id, v_kind, p_method, v_amount, v_session, v_credit, p_key, auth.uid(), private.pos_current_user_name())
  returning id into v_settlement;

  if p_method = 'cash' then
    insert into public.pos_cash_movements (tenant_id, cash_session_id, kind, amount, after_sales_case_id, created_by)
    values (p_tenant_id, v_session, 'after_sales', case when v_kind = 'refund' then -v_amount else v_amount end, p_case_id, auth.uid());
  end if;

  update public.after_sales_cases set settlement_status = 'settled' where id = p_case_id;
  perform private.after_sales_event(p_case_id, 'settled', null, jsonb_build_object('kind', v_kind, 'method', p_method, 'amount', v_amount, 'store_credit_code', v_code));
  perform private.after_sales_refresh(p_case_id);
  return private.after_sales_case_json(p_case_id) || jsonb_build_object('status_code', 'applied', 'amount', v_amount, 'store_credit_code', v_code);
end;
$$;
revoke execute on function public.after_sales_settle(uuid, uuid, text, text) from public, anon;
grant execute on function public.after_sales_settle(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Recebimento físico e inspeção
-- ---------------------------------------------------------------------

-- p_items: [{case_item_id, quantity}]
create function public.after_sales_receive(p_tenant_id uuid, p_case_id uuid, p_key text, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case record;
  v_line record;
  v_total integer := 0;
begin
  perform private.after_sales_require(p_tenant_id, 'after_sales.operate');
  select * into v_case from public.after_sales_cases where id = p_case_id and tenant_id = p_tenant_id for update;
  if v_case.id is null then
    raise exception 'case not found for this store' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.after_sales_events where tenant_id = p_tenant_id and idempotency_key = p_key) then
    return private.after_sales_case_json(p_case_id) || jsonb_build_object('status_code', 'duplicate');
  end if;
  if v_case.status <> 'open' then
    raise exception 'case is not open' using errcode = 'P0001';
  end if;
  if p_key is null or char_length(p_key) not between 8 and 120 or jsonb_typeof(p_items) <> 'array' then
    raise exception 'invalid receipt' using errcode = '22023';
  end if;
  for v_line in
    select i.*, (e->>'quantity')::integer as qty
    from jsonb_array_elements(p_items) e
    left join public.after_sales_case_items i on i.id = (e->>'case_item_id')::uuid and i.case_id = p_case_id
  loop
    if v_line.id is null then
      raise exception 'item does not belong to this case' using errcode = 'P0002';
    end if;
    continue when coalesce(v_line.qty, 0) = 0;
    if v_line.qty < 0 or v_line.qty > v_line.quantity - v_line.received_quantity then
      raise exception 'quantity above what is still expected' using errcode = 'P0001';
    end if;
    update public.after_sales_case_items set received_quantity = received_quantity + v_line.qty where id = v_line.id;
    v_total := v_total + v_line.qty;
  end loop;
  if v_total = 0 then
    raise exception 'nothing to receive' using errcode = '22023';
  end if;
  perform private.after_sales_event(p_case_id, 'received', p_key, jsonb_build_object('items', p_items, 'quantity', v_total));
  return private.after_sales_case_json(p_case_id) || jsonb_build_object('status_code', 'applied');
end;
$$;
revoke execute on function public.after_sales_receive(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.after_sales_receive(uuid, uuid, text, jsonb) to authenticated;

-- p_items: [{case_item_id, apt, damaged, note}]. Aptas voltam ao estoque no
-- depósito p_location_id (padrão se nulo); avariadas não voltam à venda.
create function public.after_sales_inspect(p_tenant_id uuid, p_case_id uuid, p_key text, p_location_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case record;
  v_line record;
  v_location uuid;
  v_inv uuid;
  v_qty integer;
  v_restocked integer := 0;
  v_damaged integer := 0;
begin
  perform private.after_sales_require(p_tenant_id, 'after_sales.operate');
  select * into v_case from public.after_sales_cases where id = p_case_id and tenant_id = p_tenant_id for update;
  if v_case.id is null then
    raise exception 'case not found for this store' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.after_sales_events where tenant_id = p_tenant_id and idempotency_key = p_key) then
    return private.after_sales_case_json(p_case_id) || jsonb_build_object('status_code', 'duplicate');
  end if;
  if v_case.status <> 'open' then
    raise exception 'case is not open' using errcode = 'P0001';
  end if;
  if p_key is null or char_length(p_key) not between 8 and 120 or jsonb_typeof(p_items) <> 'array' then
    raise exception 'invalid inspection' using errcode = '22023';
  end if;
  v_location := coalesce(p_location_id, private.inventory_default_location(p_tenant_id));
  if not exists (select 1 from public.stock_locations where id = v_location and tenant_id = p_tenant_id and is_active) then
    raise exception 'location not found for this store' using errcode = 'P0002';
  end if;

  for v_line in
    select i.*, coalesce((e->>'apt')::integer, 0) as apt, coalesce((e->>'damaged')::integer, 0) as dmg, nullif(trim(e->>'note'), '') as note
    from jsonb_array_elements(p_items) e
    left join public.after_sales_case_items i on i.id = (e->>'case_item_id')::uuid and i.case_id = p_case_id
    order by coalesce(i.variant_id, i.product_id)
  loop
    if v_line.id is null then
      raise exception 'item does not belong to this case' using errcode = 'P0002';
    end if;
    continue when v_line.apt = 0 and v_line.dmg = 0;
    if v_line.apt < 0 or v_line.dmg < 0 or v_line.apt + v_line.dmg > v_line.received_quantity - v_line.apt_quantity - v_line.damaged_quantity then
      raise exception 'inspect only items already received' using errcode = 'P0001';
    end if;
    if v_line.dmg > 0 and v_line.note is null then
      raise exception 'describe the damage' using errcode = '22023';
    end if;
    update public.after_sales_case_items
       set apt_quantity = apt_quantity + v_line.apt, damaged_quantity = damaged_quantity + v_line.dmg,
           restock_location_id = case when v_line.apt > 0 then v_location else restock_location_id end,
           inspection_note = coalesce(v_line.note, inspection_note)
     where id = v_line.id;

    -- Só as aptas voltam, e só se o item tem controle de estoque.
    if v_line.apt > 0 then
      select id into v_inv from public.product_inventory
       where tenant_id = p_tenant_id and product_id = v_line.product_id and variant_id is not distinct from v_line.variant_id
       for update;
      if v_inv is not null then
        perform private.inventory_ensure_balances(v_inv, (select stock_quantity from public.product_inventory where id = v_inv));
        perform set_config('vexo.inventory_internal', 'on', true);
        update public.product_inventory set stock_quantity = stock_quantity + v_line.apt, updated_at = now() where id = v_inv;
        perform set_config('vexo.inventory_internal', 'off', true);
        perform private.inventory_apply_physical(v_inv, v_line.apt, v_location, v_line.apt, 'after_sales_restock', null,
          v_case.protocol || ' · ' || v_case.reason, true);
        v_restocked := v_restocked + v_line.apt;
      end if;
    end if;
    v_damaged := v_damaged + v_line.dmg;
  end loop;
  if v_restocked = 0 and v_damaged = 0 and not exists (
    select 1 from jsonb_array_elements(p_items) e where coalesce((e->>'apt')::integer, 0) > 0) then
    raise exception 'nothing to inspect' using errcode = '22023';
  end if;
  perform private.after_sales_event(p_case_id, 'inspected', p_key, jsonb_build_object(
    'items', p_items, 'restocked', v_restocked, 'damaged', v_damaged,
    'location', (select name from public.stock_locations where id = v_location)));
  perform private.after_sales_refresh(p_case_id);
  return private.after_sales_case_json(p_case_id) || jsonb_build_object('status_code', 'applied', 'restocked', v_restocked, 'damaged', v_damaged);
end;
$$;
revoke execute on function public.after_sales_inspect(uuid, uuid, text, uuid, jsonb) from public, anon;
grant execute on function public.after_sales_inspect(uuid, uuid, text, uuid, jsonb) to authenticated;
