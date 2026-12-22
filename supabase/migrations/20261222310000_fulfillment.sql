-- Expedição, entrega parcial e retirada na loja (JON-191).
--
-- Fila por pedido/canal (site e marketplaces), separação por variação com
-- leitura de código (código de barras ou SKU), conferência por volume,
-- etiqueta com transportadora e rastreio, despacho, retirada na loja com
-- código e entrega parcial (cada volume tem o seu estado).
--
-- Estoque: o checkout do site e a importação de marketplace JÁ baixam o
-- estoque (disponível e físico) quando o pedido nasce — é a reserva do
-- pedido (`order_items.stock_reserved`, `sales_channel_stock_movements`).
-- A expedição CONSOME essa reserva: não baixa de novo. O que muda é que um
-- pedido com volume despachado ou retirado não pode mais ser cancelado
-- (o cancelamento devolveria ao estoque o que já saiu da loja).
--
-- Idempotência: toda confirmação (leitura, fechar, despachar, retirar,
-- entregar) aceita uma chave; repetir devolve 'duplicate' sem efeito.

insert into public.permissions (key, group_name, description) values
  ('fulfillment.operate', 'fulfillment', 'Separar, conferir, etiquetar, despachar e entregar pedidos');

with role_permission_pairs (role_key, permission_key) as (
  values ('OWNER', 'fulfillment.operate'), ('ADMIN', 'fulfillment.operate'), ('MANAGER', 'fulfillment.operate'), ('OPERATOR', 'fulfillment.operate')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.fulfillments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  source_type text not null check (source_type in ('site_order', 'channel_order')),
  source_id uuid not null,
  source_ref text not null,
  channel text not null,
  customer_name text,
  status text not null default 'open' check (status in ('open', 'partial', 'completed', 'cancelled')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fulfillments_source unique (source_type, source_id)
);
create index fulfillments_tenant_status on public.fulfillments (tenant_id, status);

create table public.fulfillment_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  fulfillment_id uuid not null references public.fulfillments (id) on delete cascade,
  product_id uuid not null,
  variant_id uuid,
  label text not null,
  sku text,
  barcode text,
  quantity integer not null check (quantity > 0),
  constraint fulfillment_lines_item unique nulls not distinct (fulfillment_id, product_id, variant_id)
);

create table public.fulfillment_packages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  fulfillment_id uuid not null references public.fulfillments (id) on delete cascade,
  number integer not null check (number >= 1),
  method text not null check (method in ('shipping', 'pickup')),
  status text not null default 'picking' check (status in ('picking', 'packed', 'shipped', 'ready_for_pickup', 'delivered', 'cancelled')),
  carrier text check (carrier is null or char_length(carrier) between 2 and 60),
  tracking_code text check (tracking_code is null or tracking_code ~ '^[A-Za-z0-9-]{4,40}$'),
  label_generated_at timestamptz,
  pickup_code text check (pickup_code is null or pickup_code ~ '^[0-9]{6}$'),
  picked_up_by text,
  packed_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fulfillment_packages_number unique (fulfillment_id, number),
  constraint fulfillment_packages_method_status check (
    (method = 'shipping' and status <> 'ready_for_pickup') or (method = 'pickup' and status <> 'shipped')),
  constraint fulfillment_packages_shipped_tracking check (status <> 'shipped' or tracking_code is not null)
);

create table public.fulfillment_package_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  package_id uuid not null references public.fulfillment_packages (id) on delete cascade,
  line_id uuid not null references public.fulfillment_lines (id) on delete cascade,
  quantity integer not null check (quantity > 0),
  constraint fulfillment_package_items_line unique (package_id, line_id)
);

create table public.fulfillment_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  fulfillment_id uuid not null references public.fulfillments (id) on delete cascade,
  package_id uuid references public.fulfillment_packages (id) on delete cascade,
  kind text not null check (kind in ('opened', 'package_created', 'scan_ok', 'scan_error', 'item_removed', 'packed', 'label', 'shipped', 'ready_for_pickup', 'picked_up', 'delivered', 'cancelled')),
  code text,
  detail jsonb,
  idempotency_key text,
  result jsonb,
  actor_id uuid references auth.users (id) on delete set null,
  actor_name text,
  created_at timestamptz not null default now()
);
create unique index fulfillment_events_key on public.fulfillment_events (tenant_id, idempotency_key) where idempotency_key is not null;
create index fulfillment_events_fulfillment on public.fulfillment_events (fulfillment_id, created_at);

do $$
declare
  t text;
begin
  foreach t in array array['fulfillments', 'fulfillment_packages'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function private.set_updated_at()', t);
  end loop;
  foreach t in array array['fulfillments', 'fulfillment_lines', 'fulfillment_packages', 'fulfillment_package_items', 'fulfillment_events'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'fulfillment.operate') or private.has_permission(tenant_id, 'orders.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Auxiliares
-- ---------------------------------------------------------------------

create function private.fulfillment_require(p_tenant_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, 'fulfillment.operate') then
    raise exception 'insufficient permission for fulfillment' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.fulfillment_require(uuid) from public;

create function private.fulfillment_event(p_fulfillment uuid, p_package uuid, p_kind text, p_code text, p_detail jsonb, p_key text, p_result jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.fulfillment_events (tenant_id, fulfillment_id, package_id, kind, code, detail, idempotency_key, result, actor_id, actor_name)
  select f.tenant_id, f.id, p_package, p_kind, left(p_code, 120), p_detail, p_key, p_result, auth.uid(), private.pos_current_user_name()
  from public.fulfillments f where f.id = p_fulfillment;
$$;
revoke all on function private.fulfillment_event(uuid, uuid, text, text, jsonb, text, jsonb) from public;

-- Para o histórico do pedido (audit_logs, resource 'order').
create function private.fulfillment_order_audit(p_fulfillment uuid, p_action text, p_detail jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f record;
begin
  select * into v_f from public.fulfillments where id = p_fulfillment;
  if v_f.source_type = 'site_order' then
    perform private.log_audit(v_f.tenant_id, p_action, 'order', v_f.source_id::text, null, p_detail);
  else
    perform private.log_audit(v_f.tenant_id, p_action, 'sales_channel_order', v_f.source_id::text, null, p_detail);
  end if;
end;
$$;
revoke all on function private.fulfillment_order_audit(uuid, text, jsonb) from public;

create function private.fulfillment_state_json(p_fulfillment uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', f.id, 'status', f.status, 'source_type', f.source_type, 'source_ref', f.source_ref, 'channel', f.channel,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'label', l.label, 'sku', l.sku, 'quantity', l.quantity,
        'allocated', coalesce((select sum(pi.quantity) from public.fulfillment_package_items pi join public.fulfillment_packages p on p.id = pi.package_id
                                where pi.line_id = l.id and p.status <> 'cancelled'), 0)) order by l.label)
      from public.fulfillment_lines l where l.fulfillment_id = f.id), '[]'::jsonb),
    'packages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'number', p.number, 'method', p.method, 'status', p.status, 'carrier', p.carrier, 'tracking_code', p.tracking_code,
        'items', coalesce((select jsonb_agg(jsonb_build_object('line_id', pi.line_id, 'quantity', pi.quantity)) from public.fulfillment_package_items pi where pi.package_id = p.id), '[]'::jsonb))
        order by p.number)
      from public.fulfillment_packages p where p.fulfillment_id = f.id), '[]'::jsonb))
  from public.fulfillments f where f.id = p_fulfillment
$$;
revoke all on function private.fulfillment_state_json(uuid) from public;

-- Trava a expedição e devolve a linha (garante tenant).
create function private.fulfillment_lock(p_tenant_id uuid, p_fulfillment uuid)
returns public.fulfillments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f public.fulfillments;
begin
  select * into v_f from public.fulfillments where id = p_fulfillment and tenant_id = p_tenant_id for update;
  if v_f.id is null then
    raise exception 'fulfillment not found for this store' using errcode = 'P0002';
  end if;
  return v_f;
end;
$$;
revoke all on function private.fulfillment_lock(uuid, uuid) from public;

-- Resposta já dada para esta chave (idempotência).
create function private.fulfillment_replay(p_tenant_id uuid, p_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select e.result || jsonb_build_object('status_code', 'duplicate')
  from public.fulfillment_events e where e.tenant_id = p_tenant_id and e.idempotency_key = p_key
$$;
revoke all on function private.fulfillment_replay(uuid, text) from public;

-- Recalcula a expedição e leva o pedido do site junto:
-- PAID → PREPARING ao abrir; → SHIPPED quando tudo saiu (despachado ou
-- retirado); → DELIVERED quando todos os volumes foram entregues.
create function private.fulfillment_refresh(p_fulfillment uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f record;
  v_total integer;
  v_out integer;
  v_delivered integer;
  v_open_packages integer;
  v_order_status text;
begin
  select * into v_f from public.fulfillments where id = p_fulfillment;
  if v_f.status = 'cancelled' then
    return;
  end if;
  select coalesce(sum(quantity), 0) into v_total from public.fulfillment_lines where fulfillment_id = p_fulfillment;
  select coalesce(sum(pi.quantity) filter (where p.status in ('shipped', 'delivered')), 0),
         coalesce(sum(pi.quantity) filter (where p.status = 'delivered'), 0)
    into v_out, v_delivered
    from public.fulfillment_package_items pi join public.fulfillment_packages p on p.id = pi.package_id
   where p.fulfillment_id = p_fulfillment;
  select count(*) into v_open_packages from public.fulfillment_packages where fulfillment_id = p_fulfillment and status not in ('shipped', 'delivered', 'cancelled');
  update public.fulfillments
     set status = case when v_out >= v_total and v_open_packages = 0 then 'completed' when v_out > 0 then 'partial' else 'open' end
   where id = p_fulfillment;

  if v_f.source_type <> 'site_order' then
    return;
  end if;
  select status into v_order_status from public.orders where id = v_f.source_id for update;
  if v_order_status = 'PAID' then
    update public.orders set status = 'PREPARING', internal_note = 'Expedição iniciada' where id = v_f.source_id;
    v_order_status := 'PREPARING';
  end if;
  if v_order_status = 'PREPARING' and v_out >= v_total and v_open_packages = 0 then
    update public.orders set status = 'SHIPPED', internal_note = 'Todos os volumes saíram' where id = v_f.source_id;
    v_order_status := 'SHIPPED';
  end if;
  if v_order_status = 'SHIPPED' and v_delivered >= v_total then
    update public.orders set status = 'DELIVERED', internal_note = 'Todos os volumes entregues' where id = v_f.source_id;
  end if;
end;
$$;
revoke all on function private.fulfillment_refresh(uuid) from public;

-- Volume que saiu da loja trava o cancelamento do pedido (o cancelamento
-- devolveria ao estoque o que já foi entregue ao cliente ou à transportadora).
create function private.fulfillment_guard_order_cancel()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'CANCELLED' and old.status <> 'CANCELLED' then
    if exists (select 1 from public.fulfillments f join public.fulfillment_packages p on p.fulfillment_id = f.id
                where f.source_type = 'site_order' and f.source_id = new.id and p.status in ('shipped', 'delivered')) then
      raise exception 'order has packages that already left the store' using errcode = 'P0001';
    end if;
    update public.fulfillment_packages p set status = 'cancelled'
      from public.fulfillments f
     where f.id = p.fulfillment_id and f.source_type = 'site_order' and f.source_id = new.id and p.status not in ('cancelled');
    update public.fulfillments set status = 'cancelled' where source_type = 'site_order' and source_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function private.fulfillment_guard_order_cancel() from public;
create trigger fulfillment_guard_order_cancel before update of status on public.orders
  for each row execute function private.fulfillment_guard_order_cancel();

-- ---------------------------------------------------------------------
-- Fila e abertura
-- ---------------------------------------------------------------------

-- Pedidos a expedir: site (pago ou em preparo) e marketplaces (pago ou em
-- preparo, com baixa aplicada), com o andamento da expedição.
create function public.fulfillment_queue(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.fulfillment_require(p_tenant_id);
  return coalesce((
    select jsonb_agg(q order by q->>'ordered_at')
    from (
      select jsonb_build_object(
        'source_type', 'site_order', 'source_id', o.id, 'reference', o.order_number, 'channel', 'Site',
        'customer', o.customer_name, 'ordered_at', o.created_at, 'order_status', o.status,
        'items', (select coalesce(sum(i.quantity), 0) from public.order_items i where i.order_id = o.id),
        'fulfillment_id', f.id, 'fulfillment_status', f.status) as q
      from public.orders o
      left join public.fulfillments f on f.source_type = 'site_order' and f.source_id = o.id
      where o.tenant_id = p_tenant_id and o.status in ('PAID', 'PREPARING', 'SHIPPED')
        and coalesce(f.status, 'open') in ('open', 'partial')
      union all
      select jsonb_build_object(
        'source_type', 'channel_order', 'source_id', c.id, 'reference', c.external_order_id,
        'channel', case c.channel when 'mercadolivre' then 'Mercado Livre' when 'shopee' then 'Shopee' else 'TikTok Shop' end,
        'customer', null, 'ordered_at', c.ordered_at, 'order_status', c.vexo_status,
        'items', c.item_count, 'fulfillment_id', f.id, 'fulfillment_status', f.status)
      from public.sales_channel_orders c
      left join public.fulfillments f on f.source_type = 'channel_order' and f.source_id = c.id
      where c.tenant_id = p_tenant_id and c.vexo_status in ('PAID', 'PREPARING')
        and exists (select 1 from public.sales_channel_stock_movements m where m.order_id = c.id)
        and coalesce(f.status, 'open') in ('open', 'partial')
    ) s(q)), '[]'::jsonb);
end;
$$;
revoke execute on function public.fulfillment_queue(uuid) from public, anon;
grant execute on function public.fulfillment_queue(uuid) to authenticated;

-- Abre (ou devolve) a expedição do pedido, com as linhas por variação.
create function public.fulfillment_open(p_tenant_id uuid, p_source_type text, p_source_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_ref text;
  v_channel text;
  v_customer text;
  v_status text;
begin
  perform private.fulfillment_require(p_tenant_id);
  perform pg_advisory_xact_lock(hashtextextended('fulfillment_open:' || coalesce(p_source_id::text, ''), 0));
  select id into v_id from public.fulfillments where source_type = p_source_type and source_id = p_source_id and tenant_id = p_tenant_id;
  if v_id is not null then
    return jsonb_build_object('status_code', 'duplicate', 'fulfillment_id', v_id);
  end if;

  if p_source_type = 'site_order' then
    select o.order_number, o.customer_name, o.status into v_ref, v_customer, v_status
      from public.orders o where o.id = p_source_id and o.tenant_id = p_tenant_id for update;
    if v_ref is null then
      raise exception 'order not found for this store' using errcode = 'P0002';
    end if;
    if v_status not in ('PAID', 'PREPARING') then
      raise exception 'order is not ready for fulfillment' using errcode = 'P0001';
    end if;
    v_channel := 'Site';
    insert into public.fulfillments (tenant_id, source_type, source_id, source_ref, channel, customer_name, created_by)
    values (p_tenant_id, p_source_type, p_source_id, v_ref, v_channel, v_customer, auth.uid()) returning id into v_id;
    insert into public.fulfillment_lines (tenant_id, fulfillment_id, product_id, variant_id, label, sku, barcode, quantity)
    select p_tenant_id, v_id, i.product_id, i.variant_id,
           min(i.product_name || coalesce(' · ' || i.variant_label, '')),
           coalesce(max(v.sku), max(i.variant_sku), max(p.sku)), coalesce(max(v.barcode), max(p.barcode)), sum(i.quantity)
      from public.order_items i
      left join public.product_variants v on v.id = i.variant_id
      left join public.products p on p.id = i.product_id
     where i.order_id = p_source_id and i.product_id is not null
     group by i.product_id, i.variant_id;
  elsif p_source_type = 'channel_order' then
    select c.external_order_id, case c.channel when 'mercadolivre' then 'Mercado Livre' when 'shopee' then 'Shopee' else 'TikTok Shop' end, c.vexo_status
      into v_ref, v_channel, v_status
      from public.sales_channel_orders c where c.id = p_source_id and c.tenant_id = p_tenant_id for update;
    if v_ref is null then
      raise exception 'order not found for this store' using errcode = 'P0002';
    end if;
    if v_status not in ('PAID', 'PREPARING') then
      raise exception 'order is not ready for fulfillment' using errcode = 'P0001';
    end if;
    insert into public.fulfillments (tenant_id, source_type, source_id, source_ref, channel, created_by)
    values (p_tenant_id, p_source_type, p_source_id, v_ref, v_channel, auth.uid()) returning id into v_id;
    -- Líquido das baixas (venda − estorno) por variação.
    insert into public.fulfillment_lines (tenant_id, fulfillment_id, product_id, variant_id, label, sku, barcode, quantity)
    select p_tenant_id, v_id, m.product_id, m.variant_id, min(m.product_name || coalesce(' · ' || m.variant_label, '')),
           coalesce(max(v.sku), max(p.sku)), coalesce(max(v.barcode), max(p.barcode)),
           sum(case when m.kind = 'sale' then m.quantity else -m.quantity end)
      from public.sales_channel_stock_movements m
      left join public.product_variants v on v.id = m.variant_id
      left join public.products p on p.id = m.product_id
     where m.order_id = p_source_id
     group by m.product_id, m.variant_id
    having sum(case when m.kind = 'sale' then m.quantity else -m.quantity end) > 0;
  else
    raise exception 'invalid fulfillment source' using errcode = '22023';
  end if;
  if not exists (select 1 from public.fulfillment_lines where fulfillment_id = v_id) then
    raise exception 'order has no items to fulfill' using errcode = 'P0001';
  end if;
  perform private.fulfillment_event(v_id, null, 'opened', null, null, null, null);
  perform private.fulfillment_order_audit(v_id, 'FULFILLMENT_OPENED', jsonb_build_object('fulfillment_id', v_id));
  perform private.fulfillment_refresh(v_id);
  return jsonb_build_object('status_code', 'applied', 'fulfillment_id', v_id);
end;
$$;
revoke execute on function public.fulfillment_open(uuid, text, uuid) from public, anon;
grant execute on function public.fulfillment_open(uuid, text, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Volumes: criar, ler código, tirar item, fechar
-- ---------------------------------------------------------------------

create function public.fulfillment_new_package(p_tenant_id uuid, p_fulfillment_id uuid, p_method text, p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f public.fulfillments;
  v_prev jsonb;
  v_id uuid;
  v_number integer;
  v_result jsonb;
begin
  perform private.fulfillment_require(p_tenant_id);
  if p_method not in ('shipping', 'pickup') or p_key is null or char_length(p_key) not between 8 and 120 then
    raise exception 'invalid package' using errcode = '22023';
  end if;
  v_f := private.fulfillment_lock(p_tenant_id, p_fulfillment_id);
  v_prev := private.fulfillment_replay(p_tenant_id, p_key);
  if v_prev is not null then
    return v_prev;
  end if;
  if v_f.status in ('completed', 'cancelled') then
    raise exception 'fulfillment is closed' using errcode = 'P0001';
  end if;
  if p_method = 'pickup' and v_f.source_type <> 'site_order' then
    raise exception 'pickup is only available for site orders' using errcode = 'P0001';
  end if;
  select coalesce(max(number), 0) + 1 into v_number from public.fulfillment_packages where fulfillment_id = p_fulfillment_id;
  insert into public.fulfillment_packages (tenant_id, fulfillment_id, number, method)
  values (p_tenant_id, p_fulfillment_id, v_number, p_method) returning id into v_id;
  v_result := jsonb_build_object('status_code', 'applied', 'package_id', v_id, 'number', v_number);
  perform private.fulfillment_event(p_fulfillment_id, v_id, 'package_created', null, jsonb_build_object('method', p_method), p_key, v_result);
  return v_result;
end;
$$;
revoke execute on function public.fulfillment_new_package(uuid, uuid, text, text) from public, anon;
grant execute on function public.fulfillment_new_package(uuid, uuid, text, text) to authenticated;

-- Leitura de código no volume. Erro de leitura NÃO é exceção: é registrado
-- e devolvido ({status_code: 'error', reason}) para o atendente ver.
create function public.fulfillment_scan(p_tenant_id uuid, p_package_id uuid, p_code text, p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pkg record;
  v_prev jsonb;
  v_code text := trim(coalesce(p_code, ''));
  v_line record;
  v_allocated integer;
  v_result jsonb;
begin
  perform private.fulfillment_require(p_tenant_id);
  if p_key is null or char_length(p_key) not between 8 and 120 or v_code = '' or char_length(v_code) > 120 then
    raise exception 'invalid scan' using errcode = '22023';
  end if;
  select * into v_pkg from public.fulfillment_packages where id = p_package_id and tenant_id = p_tenant_id;
  if v_pkg.id is null then
    raise exception 'package not found for this store' using errcode = 'P0002';
  end if;
  perform private.fulfillment_lock(p_tenant_id, v_pkg.fulfillment_id);
  v_prev := private.fulfillment_replay(p_tenant_id, p_key);
  if v_prev is not null then
    return v_prev;
  end if;
  select * into v_pkg from public.fulfillment_packages where id = p_package_id;
  if v_pkg.status <> 'picking' then
    v_result := jsonb_build_object('status_code', 'error', 'reason', 'package_closed', 'code', v_code);
    perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'scan_error', v_code, v_result, p_key, v_result);
    return v_result;
  end if;

  select l.* into v_line from public.fulfillment_lines l
   where l.fulfillment_id = v_pkg.fulfillment_id and (l.barcode = v_code or lower(l.sku) = lower(v_code))
   order by l.label limit 1;
  if v_line.id is null then
    v_result := jsonb_build_object('status_code', 'error', 'reason', 'not_in_order', 'code', v_code);
    perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'scan_error', v_code, v_result, p_key, v_result);
    return v_result;
  end if;
  select coalesce(sum(pi.quantity), 0) into v_allocated
    from public.fulfillment_package_items pi join public.fulfillment_packages p on p.id = pi.package_id
   where pi.line_id = v_line.id and p.status <> 'cancelled';
  if v_allocated >= v_line.quantity then
    v_result := jsonb_build_object('status_code', 'error', 'reason', 'already_complete', 'code', v_code, 'label', v_line.label, 'quantity', v_line.quantity);
    perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'scan_error', v_code, v_result, p_key, v_result);
    return v_result;
  end if;
  insert into public.fulfillment_package_items (tenant_id, package_id, line_id, quantity) values (p_tenant_id, p_package_id, v_line.id, 1)
  on conflict (package_id, line_id) do update set quantity = public.fulfillment_package_items.quantity + 1;
  v_result := jsonb_build_object('status_code', 'applied', 'line_id', v_line.id, 'label', v_line.label,
                                 'allocated', v_allocated + 1, 'quantity', v_line.quantity);
  perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'scan_ok', v_code, jsonb_build_object('label', v_line.label), p_key, v_result);
  return v_result;
end;
$$;
revoke execute on function public.fulfillment_scan(uuid, uuid, text, text) from public, anon;
grant execute on function public.fulfillment_scan(uuid, uuid, text, text) to authenticated;

-- Tira uma unidade de um volume ainda aberto (leitura feita por engano).
create function public.fulfillment_remove_item(p_tenant_id uuid, p_package_id uuid, p_line_id uuid, p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pkg record;
  v_prev jsonb;
  v_result jsonb;
begin
  perform private.fulfillment_require(p_tenant_id);
  select * into v_pkg from public.fulfillment_packages where id = p_package_id and tenant_id = p_tenant_id;
  if v_pkg.id is null then
    raise exception 'package not found for this store' using errcode = 'P0002';
  end if;
  perform private.fulfillment_lock(p_tenant_id, v_pkg.fulfillment_id);
  v_prev := private.fulfillment_replay(p_tenant_id, p_key);
  if v_prev is not null then
    return v_prev;
  end if;
  if (select status from public.fulfillment_packages where id = p_package_id) <> 'picking' then
    raise exception 'package is already closed' using errcode = 'P0001';
  end if;
  update public.fulfillment_package_items set quantity = quantity - 1 where package_id = p_package_id and line_id = p_line_id and quantity > 1;
  if not found then
    delete from public.fulfillment_package_items where package_id = p_package_id and line_id = p_line_id;
    if not found then
      raise exception 'item is not in this package' using errcode = 'P0001';
    end if;
  end if;
  v_result := jsonb_build_object('status_code', 'applied');
  perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'item_removed', null, jsonb_build_object('line_id', p_line_id), p_key, v_result);
  return v_result;
end;
$$;
revoke execute on function public.fulfillment_remove_item(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.fulfillment_remove_item(uuid, uuid, uuid, text) to authenticated;

-- Fechar (conferido). Retirada já ganha o código para o cliente.
create function public.fulfillment_pack(p_tenant_id uuid, p_package_id uuid, p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pkg record;
  v_prev jsonb;
  v_result jsonb;
  v_code text;
begin
  perform private.fulfillment_require(p_tenant_id);
  select * into v_pkg from public.fulfillment_packages where id = p_package_id and tenant_id = p_tenant_id;
  if v_pkg.id is null then
    raise exception 'package not found for this store' using errcode = 'P0002';
  end if;
  perform private.fulfillment_lock(p_tenant_id, v_pkg.fulfillment_id);
  v_prev := private.fulfillment_replay(p_tenant_id, p_key);
  if v_prev is not null then
    return v_prev;
  end if;
  select * into v_pkg from public.fulfillment_packages where id = p_package_id;
  if v_pkg.status <> 'picking' then
    raise exception 'package is already closed' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.fulfillment_package_items where package_id = p_package_id) then
    raise exception 'package is empty' using errcode = 'P0001';
  end if;
  if v_pkg.method = 'pickup' then
    v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
    update public.fulfillment_packages set status = 'ready_for_pickup', packed_at = now(), pickup_code = v_code where id = p_package_id;
  else
    update public.fulfillment_packages set status = 'packed', packed_at = now() where id = p_package_id;
  end if;
  v_result := jsonb_build_object('status_code', 'applied', 'status', case when v_pkg.method = 'pickup' then 'ready_for_pickup' else 'packed' end);
  perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, case when v_pkg.method = 'pickup' then 'ready_for_pickup' else 'packed' end, null, null, p_key, v_result);
  perform private.fulfillment_order_audit(v_pkg.fulfillment_id, case when v_pkg.method = 'pickup' then 'FULFILLMENT_READY_FOR_PICKUP' else 'FULFILLMENT_PACKED' end,
    jsonb_build_object('package', v_pkg.number));
  return v_result;
end;
$$;
revoke execute on function public.fulfillment_pack(uuid, uuid, text) from public, anon;
grant execute on function public.fulfillment_pack(uuid, uuid, text) to authenticated;

-- Etiqueta: transportadora e rastreio (sem integração com transportadora
-- nesta etapa; o código vem da etiqueta comprada/gerada fora).
create function public.fulfillment_label(p_tenant_id uuid, p_package_id uuid, p_carrier text, p_tracking text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pkg record;
begin
  perform private.fulfillment_require(p_tenant_id);
  select * into v_pkg from public.fulfillment_packages where id = p_package_id and tenant_id = p_tenant_id;
  if v_pkg.id is null then
    raise exception 'package not found for this store' using errcode = 'P0002';
  end if;
  perform private.fulfillment_lock(p_tenant_id, v_pkg.fulfillment_id);
  select * into v_pkg from public.fulfillment_packages where id = p_package_id;
  if v_pkg.method <> 'shipping' or v_pkg.status <> 'packed' then
    raise exception 'label needs a packed shipping package' using errcode = 'P0001';
  end if;
  if char_length(trim(coalesce(p_carrier, ''))) < 2 or trim(coalesce(p_tracking, '')) !~ '^[A-Za-z0-9-]{4,40}$' then
    raise exception 'invalid carrier or tracking code' using errcode = '22023';
  end if;
  update public.fulfillment_packages
     set carrier = left(trim(p_carrier), 60), tracking_code = upper(trim(p_tracking)), label_generated_at = now()
   where id = p_package_id;
  perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'label', upper(trim(p_tracking)), jsonb_build_object('carrier', trim(p_carrier)), null, null);
  return jsonb_build_object('status_code', 'applied');
end;
$$;
revoke execute on function public.fulfillment_label(uuid, uuid, text, text) from public, anon;
grant execute on function public.fulfillment_label(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Saída: despachar, retirar, confirmar entrega (idempotentes)
-- ---------------------------------------------------------------------

create function private.fulfillment_transition(p_tenant_id uuid, p_package_id uuid, p_key text, p_action text, p_pickup_code text, p_person text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pkg record;
  v_prev jsonb;
  v_result jsonb;
begin
  perform private.fulfillment_require(p_tenant_id);
  if p_key is null or char_length(p_key) not between 8 and 120 then
    raise exception 'invalid key' using errcode = '22023';
  end if;
  select * into v_pkg from public.fulfillment_packages where id = p_package_id and tenant_id = p_tenant_id;
  if v_pkg.id is null then
    raise exception 'package not found for this store' using errcode = 'P0002';
  end if;
  perform private.fulfillment_lock(p_tenant_id, v_pkg.fulfillment_id);
  v_prev := private.fulfillment_replay(p_tenant_id, p_key);
  if v_prev is not null then
    return v_prev;
  end if;
  select * into v_pkg from public.fulfillment_packages where id = p_package_id;

  if p_action = 'ship' then
    if v_pkg.status = 'shipped' or v_pkg.status = 'delivered' then
      return jsonb_build_object('status_code', 'duplicate', 'status', v_pkg.status);
    end if;
    if v_pkg.method <> 'shipping' or v_pkg.status <> 'packed' or v_pkg.tracking_code is null then
      raise exception 'shipping needs a packed package with tracking code' using errcode = 'P0001';
    end if;
    update public.fulfillment_packages set status = 'shipped', shipped_at = now() where id = p_package_id;
    v_result := jsonb_build_object('status_code', 'applied', 'status', 'shipped');
    perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'shipped', v_pkg.tracking_code, jsonb_build_object('carrier', v_pkg.carrier), p_key, v_result);
    perform private.fulfillment_order_audit(v_pkg.fulfillment_id, 'FULFILLMENT_SHIPPED',
      jsonb_build_object('package', v_pkg.number, 'carrier', v_pkg.carrier, 'tracking_code', v_pkg.tracking_code));
  elsif p_action = 'pickup' then
    if v_pkg.status = 'delivered' then
      return jsonb_build_object('status_code', 'duplicate', 'status', v_pkg.status);
    end if;
    if v_pkg.method <> 'pickup' or v_pkg.status <> 'ready_for_pickup' then
      raise exception 'package is not ready for pickup' using errcode = 'P0001';
    end if;
    if coalesce(trim(p_pickup_code), '') <> v_pkg.pickup_code then
      v_result := jsonb_build_object('status_code', 'error', 'reason', 'wrong_pickup_code');
      perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'scan_error', null, v_result, p_key, v_result);
      return v_result;
    end if;
    if char_length(trim(coalesce(p_person, ''))) < 2 then
      raise exception 'inform who picked up the package' using errcode = '22023';
    end if;
    update public.fulfillment_packages set status = 'delivered', delivered_at = now(), picked_up_by = left(trim(p_person), 120) where id = p_package_id;
    v_result := jsonb_build_object('status_code', 'applied', 'status', 'delivered');
    perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'picked_up', null, jsonb_build_object('person', trim(p_person)), p_key, v_result);
    perform private.fulfillment_order_audit(v_pkg.fulfillment_id, 'FULFILLMENT_PICKED_UP', jsonb_build_object('package', v_pkg.number, 'person', trim(p_person)));
  elsif p_action = 'deliver' then
    if v_pkg.status = 'delivered' then
      return jsonb_build_object('status_code', 'duplicate', 'status', v_pkg.status);
    end if;
    if v_pkg.status <> 'shipped' then
      raise exception 'only shipped packages can be marked delivered' using errcode = 'P0001';
    end if;
    update public.fulfillment_packages set status = 'delivered', delivered_at = now() where id = p_package_id;
    v_result := jsonb_build_object('status_code', 'applied', 'status', 'delivered');
    perform private.fulfillment_event(v_pkg.fulfillment_id, p_package_id, 'delivered', v_pkg.tracking_code, null, p_key, v_result);
    perform private.fulfillment_order_audit(v_pkg.fulfillment_id, 'FULFILLMENT_DELIVERED', jsonb_build_object('package', v_pkg.number));
  else
    raise exception 'invalid action' using errcode = '22023';
  end if;
  perform private.fulfillment_refresh(v_pkg.fulfillment_id);
  return v_result;
end;
$$;
revoke all on function private.fulfillment_transition(uuid, uuid, text, text, text, text) from public;

create function public.fulfillment_ship(p_tenant_id uuid, p_package_id uuid, p_key text)
returns jsonb language sql security definer set search_path = ''
as $$ select private.fulfillment_transition(p_tenant_id, p_package_id, p_key, 'ship', null, null) $$;
create function public.fulfillment_pickup(p_tenant_id uuid, p_package_id uuid, p_key text, p_pickup_code text, p_person text)
returns jsonb language sql security definer set search_path = ''
as $$ select private.fulfillment_transition(p_tenant_id, p_package_id, p_key, 'pickup', p_pickup_code, p_person) $$;
create function public.fulfillment_mark_delivered(p_tenant_id uuid, p_package_id uuid, p_key text)
returns jsonb language sql security definer set search_path = ''
as $$ select private.fulfillment_transition(p_tenant_id, p_package_id, p_key, 'deliver', null, null) $$;

revoke execute on function public.fulfillment_ship(uuid, uuid, text) from public, anon;
grant execute on function public.fulfillment_ship(uuid, uuid, text) to authenticated;
revoke execute on function public.fulfillment_pickup(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.fulfillment_pickup(uuid, uuid, text, text, text) to authenticated;
revoke execute on function public.fulfillment_mark_delivered(uuid, uuid, text) from public, anon;
grant execute on function public.fulfillment_mark_delivered(uuid, uuid, text) to authenticated;
