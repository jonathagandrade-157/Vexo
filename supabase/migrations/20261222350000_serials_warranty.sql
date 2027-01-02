-- Extensão eletrônicos (JON-196): número de série por unidade e garantia.
--
-- Opt-in por produto (product_serial_settings): só os produtos marcados
-- passam a ter unidade rastreada; o resto do varejo segue igual.
--   - entrada: o número de série é registrado contra o estoque físico
--     (nunca mais séries em estoque do que unidades físicas);
--   - venda: o PDV vende e vincula as séries na mesma transação
--     (pos_finalize_sale_serial); a mesma unidade nunca é vendida duas vezes
--     (linha travada); vendas do site e as feitas sem série ficam na lista
--     de pendências e recebem a série depois (serial_assign_sale);
--   - garantia: prazo do produto contado da venda; atendimento GAR-######
--     com diagnóstico e resolução (reparo, troca da unidade ou recusa).
--     A troca baixa uma unidade nova do estoque, herda o prazo da original
--     e marca a original como defeituosa.
--
-- Datas de garantia na data de Brasília (private.finance_today()), não em
-- current_date (UTC no servidor): das 21h à meia-noite a garantia nascia com
-- um dia a mais e o "em garantia" virava um dia antes.

insert into public.permissions (key, group_name, description) values
  ('serials.manage', 'serials', 'Configurar produtos com número de série e registrar séries'),
  ('warranty.operate', 'serials', 'Abrir e resolver atendimentos de garantia');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'serials.manage'), ('OWNER', 'warranty.operate'),
    ('ADMIN', 'serials.manage'), ('ADMIN', 'warranty.operate'),
    ('MANAGER', 'serials.manage'), ('MANAGER', 'warranty.operate'),
    ('OPERATOR', 'warranty.operate')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

alter table public.inventory_operations drop constraint inventory_operations_kind_check;
alter table public.inventory_operations add constraint inventory_operations_kind_check check (kind in (
  'reservation', 'release', 'consume', 'loss', 'damage', 'transfer', 'count_review', 'warranty_replacement'));
alter table public.inventory_movements drop constraint inventory_movements_reason_check;
alter table public.inventory_movements add constraint inventory_movements_reason_check check (reason in (
  'purchase_receipt', 'purchase_return', 'external', 'reservation', 'reservation_release', 'reservation_consumed',
  'loss', 'damage', 'transfer_out', 'transfer_in', 'count_adjustment', 'opening_balance',
  'after_sales_exchange', 'after_sales_restock', 'warranty_replacement'));

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.product_serial_settings (
  product_id uuid primary key references public.products (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id),
  track_serial boolean not null default false,
  warranty_months integer not null default 0 check (warranty_months between 0 and 120),
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index product_serial_settings_tenant on public.product_serial_settings (tenant_id);

create table public.product_serials (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  product_id uuid not null references public.products (id),
  variant_id uuid references public.product_variants (id),
  serial text not null check (char_length(serial) between 3 and 80),
  serial_norm text not null,
  status text not null default 'in_stock' check (status in ('in_stock', 'sold', 'defective', 'returned_supplier')),
  purchase_order_id uuid references public.purchase_orders (id),
  received_ref text,
  source_type text check (source_type in ('pos_sale', 'site_order')),
  source_id uuid,
  source_item_id uuid,
  source_ref text,
  customer_id uuid references public.customers (id),
  customer_name text,
  sold_at timestamptz,
  warranty_until date,
  replaces_id uuid references public.product_serials (id),
  replaced_by_id uuid references public.product_serials (id),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, product_id, serial_norm)
);
create index product_serials_lookup on public.product_serials (tenant_id, serial_norm);
create index product_serials_item on public.product_serials (product_id, variant_id, status);
create index product_serials_source on public.product_serials (source_item_id) where source_item_id is not null;

create table public.serial_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  serial_id uuid not null references public.product_serials (id),
  kind text not null check (kind in ('received', 'sold', 'returned', 'warranty_opened', 'diagnosed', 'repaired',
                                     'replaced_out', 'replaced_in', 'rejected', 'returned_supplier')),
  reference text,
  note text,
  actor_id uuid,
  actor_name text,
  created_at timestamptz not null default now()
);
create index serial_events_serial on public.serial_events (serial_id, created_at);

create table public.serial_registrations (
  tenant_id uuid not null references public.tenants (id),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, idempotency_key)
);

create table public.warranty_claims (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  code text not null,
  serial_id uuid not null references public.product_serials (id),
  status text not null default 'open' check (status in ('open', 'in_service', 'resolved')),
  resolution text check (resolution in ('repaired', 'replaced', 'rejected')),
  complaint text not null check (char_length(complaint) between 3 and 1000),
  diagnosis text check (char_length(diagnosis) <= 2000),
  resolution_note text check (char_length(resolution_note) <= 2000),
  within_warranty boolean not null,
  replacement_serial_id uuid references public.product_serials (id),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  opened_by uuid,
  opened_by_name text,
  resolved_by uuid,
  resolved_by_name text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, code),
  unique (tenant_id, idempotency_key),
  check ((status = 'resolved') = (resolution is not null))
);
create unique index warranty_claims_one_open on public.warranty_claims (serial_id) where status <> 'resolved';
create index warranty_claims_tenant on public.warranty_claims (tenant_id, created_at desc);

create trigger set_updated_at before update on public.product_serial_settings for each row execute function private.set_updated_at();
create trigger set_updated_at before update on public.product_serials for each row execute function private.set_updated_at();
create trigger set_updated_at before update on public.warranty_claims for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.product_serial_settings for each row execute function private.prevent_tenant_id_change();
create trigger prevent_tenant_id_change before update on public.product_serials for each row execute function private.prevent_tenant_id_change();
create trigger prevent_tenant_id_change before update on public.warranty_claims for each row execute function private.prevent_tenant_id_change();

-- Leitura: quem vende, atende garantia ou administra séries. Escrita só pelas funções.
alter table public.product_serial_settings enable row level security;
alter table public.product_serials enable row level security;
alter table public.serial_events enable row level security;
alter table public.serial_registrations enable row level security;
alter table public.warranty_claims enable row level security;

create function private.serial_can_view(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_permission(p_tenant_id, 'serials.manage')
      or private.has_permission(p_tenant_id, 'warranty.operate')
      or private.has_permission(p_tenant_id, 'pos.operate');
$$;
revoke all on function private.serial_can_view(uuid) from public;
grant execute on function private.serial_can_view(uuid) to authenticated;

create policy "staff can select serial settings" on public.product_serial_settings for select to authenticated using (private.serial_can_view(tenant_id));
create policy "staff can select serials" on public.product_serials for select to authenticated using (private.serial_can_view(tenant_id));
create policy "staff can select serial events" on public.serial_events for select to authenticated using (private.serial_can_view(tenant_id));
create policy "staff can select warranty claims" on public.warranty_claims for select to authenticated using (private.serial_can_view(tenant_id));

revoke all on public.product_serial_settings, public.product_serials, public.serial_events, public.serial_registrations, public.warranty_claims from anon, authenticated;
grant select on public.product_serial_settings, public.product_serials, public.serial_events, public.warranty_claims to authenticated;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------

create function private.serial_norm(p_serial text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(regexp_replace(trim(coalesce(p_serial, '')), '\s+', '', 'g'));
$$;
revoke all on function private.serial_norm(text) from public;

create function private.serial_require(p_tenant_id uuid, p_permissions text[])
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not exists (select 1 from unnest(p_permissions) k where private.has_permission(p_tenant_id, k)) then
    raise exception 'insufficient permission for serial numbers' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.serial_require(uuid, text[]) from public;

create function private.serial_event(p_tenant_id uuid, p_serial_id uuid, p_kind text, p_reference text, p_note text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.serial_events (tenant_id, serial_id, kind, reference, note, actor_id, actor_name)
  values (p_tenant_id, p_serial_id, p_kind, p_reference, nullif(trim(coalesce(p_note, '')), ''), auth.uid(), private.user_display_name(auth.uid()));
$$;
revoke all on function private.serial_event(uuid, uuid, text, text, text) from public;

create function private.serial_tracked(p_product_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select track_serial from public.product_serial_settings where product_id = p_product_id), false);
$$;
revoke all on function private.serial_tracked(uuid) from public;

-- Unidades físicas do item (soma dos depósitos).
create function private.serial_physical(p_tenant_id uuid, p_product_id uuid, p_variant_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(sum(b.quantity), 0)::integer
  from public.product_inventory i
  join public.stock_location_balances b on b.inventory_id = i.id
  where i.tenant_id = p_tenant_id and i.product_id = p_product_id and i.variant_id is not distinct from p_variant_id;
$$;
revoke all on function private.serial_physical(uuid, uuid, uuid) from public;

create function private.serial_json(p_serial public.product_serials)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_serial.id, 'serial', p_serial.serial, 'status', p_serial.status,
    'product_id', p_serial.product_id, 'variant_id', p_serial.variant_id,
    'label', p.name || coalesce(' · ' || private.sales_channel_variant_label(p_serial.variant_id), ''),
    'received_ref', p_serial.received_ref, 'source_type', p_serial.source_type, 'source_id', p_serial.source_id,
    'source_ref', p_serial.source_ref, 'customer_name', p_serial.customer_name, 'sold_at', p_serial.sold_at,
    'warranty_until', p_serial.warranty_until,
    'in_warranty', p_serial.warranty_until is not null and p_serial.warranty_until >= private.finance_today(),
    'replaces', (select serial from public.product_serials where id = p_serial.replaces_id),
    'replaced_by', (select serial from public.product_serials where id = p_serial.replaced_by_id))
  from public.products p where p.id = p_serial.product_id;
$$;
revoke all on function private.serial_json(public.product_serials) from public;

-- ---------------------------------------------------------------------
-- Configuração e entrada
-- ---------------------------------------------------------------------

create function public.serial_configure_product(p_tenant_id uuid, p_product_id uuid, p_track boolean, p_warranty_months integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
begin
  perform private.serial_require(p_tenant_id, array['serials.manage']);
  if not exists (select 1 from public.products where id = p_product_id and tenant_id = p_tenant_id) then
    raise exception 'product not found for this store' using errcode = 'P0002';
  end if;
  if p_warranty_months is null or p_warranty_months < 0 or p_warranty_months > 120 then
    raise exception 'invalid warranty' using errcode = '22023';
  end if;
  if not coalesce(p_track, false) and exists (select 1 from public.product_serials where product_id = p_product_id and status in ('in_stock', 'sold')) then
    raise exception 'product already has serial numbers' using errcode = 'P0001';
  end if;
  select to_jsonb(s) into v_before from public.product_serial_settings s where product_id = p_product_id;
  insert into public.product_serial_settings (product_id, tenant_id, track_serial, warranty_months, updated_by)
  values (p_product_id, p_tenant_id, coalesce(p_track, false), p_warranty_months, auth.uid())
  on conflict (product_id) do update set track_serial = excluded.track_serial, warranty_months = excluded.warranty_months, updated_by = excluded.updated_by;
  perform private.log_audit(p_tenant_id, 'SERIAL_SETTINGS_SAVED', 'product_serial_settings', p_product_id::text, v_before,
                            jsonb_build_object('track_serial', coalesce(p_track, false), 'warranty_months', p_warranty_months));
  return jsonb_build_object('track_serial', coalesce(p_track, false), 'warranty_months', p_warranty_months);
end;
$$;

-- Registra séries de unidades que já estão no estoque físico (após a compra).
create function public.serial_register(
  p_tenant_id uuid, p_idempotency_key text, p_product_id uuid, p_variant_id uuid, p_serials text[], p_purchase_order_id uuid, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_previous jsonb;
  v_norms text[];
  v_raw text;
  v_in_stock integer;
  v_physical integer;
  v_ref text;
  v_id uuid;
  v_result jsonb;
  v_dup text;
begin
  perform private.serial_require(p_tenant_id, array['serials.manage']);
  perform pg_advisory_xact_lock(hashtextextended('serial_register:' || p_tenant_id::text || ':' || coalesce(p_idempotency_key, ''), 0));
  select result into v_previous from public.serial_registrations where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key;
  if v_previous is not null then
    return v_previous || jsonb_build_object('status_code', 'duplicate');
  end if;
  if not private.serial_tracked(p_product_id) or not exists (select 1 from public.products where id = p_product_id and tenant_id = p_tenant_id) then
    raise exception 'product does not track serial numbers' using errcode = 'P0001';
  end if;
  if (p_variant_id is null) <> not exists (select 1 from public.product_variants where product_id = p_product_id)
     or (p_variant_id is not null and not exists (select 1 from public.product_variants where id = p_variant_id and product_id = p_product_id)) then
    raise exception 'variant does not belong to product' using errcode = '22023';
  end if;
  if coalesce(array_length(p_serials, 1), 0) = 0 or array_length(p_serials, 1) > 500 then
    raise exception 'invalid serial list' using errcode = '22023';
  end if;
  select array_agg(private.serial_norm(s)) into v_norms from unnest(p_serials) s;
  if exists (select 1 from unnest(v_norms) s where char_length(s) < 3 or char_length(s) > 80) then
    raise exception 'invalid serial number' using errcode = '22023';
  end if;
  if (select count(distinct s) from unnest(v_norms) s) <> array_length(v_norms, 1) then
    raise exception 'repeated serial number in the list' using errcode = '22023';
  end if;
  select s.serial into v_dup from public.product_serials s where s.tenant_id = p_tenant_id and s.product_id = p_product_id and s.serial_norm = any(v_norms) limit 1;
  if v_dup is not null then
    raise exception 'serial number already registered: %', v_dup using errcode = 'P0001';
  end if;
  -- Trava o item para que duas entradas ao mesmo tempo não passem do físico.
  -- Itens anteriores ao controle por depósito ganham o saldo de abertura aqui
  -- (mesma regra do primeiro movimento), senão o físico apareceria como zero.
  perform private.inventory_ensure_balances(i.id, i.stock_quantity)
     from (select id, stock_quantity from public.product_inventory
            where tenant_id = p_tenant_id and product_id = p_product_id and variant_id is not distinct from p_variant_id
            for update) i;
  select count(*) into v_in_stock from public.product_serials where tenant_id = p_tenant_id and product_id = p_product_id and variant_id is not distinct from p_variant_id and status = 'in_stock';
  v_physical := private.serial_physical(p_tenant_id, p_product_id, p_variant_id);
  if v_in_stock + array_length(v_norms, 1) > v_physical then
    raise exception 'more serial numbers than units in stock' using errcode = 'P0001',
      detail = format('physical=%s registered=%s', v_physical, v_in_stock);
  end if;
  if p_purchase_order_id is not null then
    select 'Pedido de compra #' || number into v_ref from public.purchase_orders where id = p_purchase_order_id and tenant_id = p_tenant_id;
    if v_ref is null then
      raise exception 'purchase order not found for this store' using errcode = 'P0002';
    end if;
  end if;
  foreach v_raw in array p_serials loop
    insert into public.product_serials (tenant_id, product_id, variant_id, serial, serial_norm, purchase_order_id, received_ref, created_by)
    values (p_tenant_id, p_product_id, p_variant_id, trim(v_raw), private.serial_norm(v_raw), p_purchase_order_id, v_ref, auth.uid())
    returning id into v_id;
    perform private.serial_event(p_tenant_id, v_id, 'received', v_ref, p_note);
  end loop;
  v_result := jsonb_build_object('status_code', 'applied', 'registered', array_length(v_norms, 1), 'in_stock', v_in_stock + array_length(v_norms, 1), 'physical', v_physical);
  insert into public.serial_registrations (tenant_id, idempotency_key, result) values (p_tenant_id, p_idempotency_key, v_result - 'status_code');
  perform private.log_audit(p_tenant_id, 'SERIALS_REGISTERED', 'products', p_product_id::text, null, v_result);
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------
-- Venda
-- ---------------------------------------------------------------------

-- p_items: [{item_id, serials: [text]}]. Item de venda do PDV ou do site.
create function private.serial_assign(p_tenant_id uuid, p_source_type text, p_source_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref text;
  v_customer uuid;
  v_customer_name text;
  v_item jsonb;
  v_line record;
  v_raw text;
  v_serial public.product_serials;
  v_assigned integer := 0;
  v_duplicate integer := 0;
  v_count integer;
  v_months integer;
begin
  if p_source_type = 'pos_sale' then
    select s.sale_number, s.customer_id, c.name into v_ref, v_customer, v_customer_name
      from public.pos_sales s left join public.customers c on c.id = s.customer_id
     where s.id = p_source_id and s.tenant_id = p_tenant_id;
  elsif p_source_type = 'site_order' then
    select o.order_number, null, o.customer_name into v_ref, v_customer, v_customer_name
      from public.orders o where o.id = p_source_id and o.tenant_id = p_tenant_id and o.payment_status = 'APPROVED';
  else
    raise exception 'invalid sale type' using errcode = '22023';
  end if;
  if v_ref is null then
    raise exception 'sale not found for this store' using errcode = 'P0002';
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    if p_source_type = 'pos_sale' then
      select i.id, i.product_id, i.variant_id, i.quantity into v_line from public.pos_sale_items i
       where i.id = (v_item ->> 'item_id')::uuid and i.sale_id = p_source_id;
    else
      select i.id, i.product_id, i.variant_id, i.quantity into v_line from public.order_items i
       where i.id = (v_item ->> 'item_id')::uuid and i.order_id = p_source_id;
    end if;
    if v_line.id is null then
      raise exception 'sale item not found' using errcode = 'P0002';
    end if;
    if not private.serial_tracked(v_line.product_id) then
      raise exception 'product does not track serial numbers' using errcode = 'P0001';
    end if;
    select warranty_months into v_months from public.product_serial_settings where product_id = v_line.product_id;
    for v_raw in select jsonb_array_elements_text(coalesce(v_item -> 'serials', '[]'::jsonb)) loop
      select * into v_serial from public.product_serials
       where tenant_id = p_tenant_id and product_id = v_line.product_id and serial_norm = private.serial_norm(v_raw)
       for update;
      if v_serial.id is null then
        raise exception 'serial number not found: %', trim(v_raw) using errcode = 'P0001';
      end if;
      if v_serial.source_item_id = v_line.id then
        v_duplicate := v_duplicate + 1; -- reenvio: já é desta linha
        continue;
      end if;
      if v_serial.status <> 'in_stock' then
        raise exception 'serial number not available: %', v_serial.serial using errcode = 'P0001';
      end if;
      if v_serial.variant_id is distinct from v_line.variant_id then
        raise exception 'serial number belongs to another variation: %', v_serial.serial using errcode = 'P0001';
      end if;
      select count(*) into v_count from public.product_serials where source_item_id = v_line.id;
      if v_count >= v_line.quantity then
        raise exception 'more serial numbers than units sold' using errcode = 'P0001';
      end if;
      update public.product_serials
         set status = 'sold', source_type = p_source_type, source_id = p_source_id, source_item_id = v_line.id, source_ref = v_ref,
             customer_id = v_customer, customer_name = v_customer_name, sold_at = now(),
             warranty_until = case when coalesce(v_months, 0) > 0 then (private.finance_today() + make_interval(months => v_months))::date end
       where id = v_serial.id;
      perform private.serial_event(p_tenant_id, v_serial.id, 'sold', v_ref, null);
      v_assigned := v_assigned + 1;
    end loop;
  end loop;
  return jsonb_build_object('assigned', v_assigned, 'duplicate', v_duplicate);
end;
$$;
revoke all on function private.serial_assign(uuid, text, uuid, jsonb) from public;

create function public.serial_assign_sale(p_tenant_id uuid, p_source_type text, p_source_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  perform private.serial_require(p_tenant_id, array['serials.manage', 'pos.operate']);
  v_result := private.serial_assign(p_tenant_id, p_source_type, p_source_id, p_items);
  perform private.log_audit(p_tenant_id, 'SERIALS_ASSIGNED', p_source_type, p_source_id::text, null, v_result);
  return v_result;
end;
$$;

-- Venda no PDV com as séries na mesma transação: série inválida desfaz a venda.
-- p_serials: [{product_id, variant_id, serials: [text]}]; todo item rastreado precisa de uma série por unidade.
create function public.pos_finalize_sale_serial(
  p_tenant_id uuid, p_cash_session_id uuid, p_idempotency_key uuid, p_items jsonb, p_payment_method text,
  p_received_amount numeric, p_expected_total numeric, p_customer_id uuid, p_salesperson_id uuid, p_pickup_branch_id uuid,
  p_serials jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale jsonb;
  v_item jsonb;
  v_given integer;
  v_lines jsonb := '[]'::jsonb;
  v_line record;
begin
  for v_item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    if private.serial_tracked((v_item ->> 'product_id')::uuid) then
      select coalesce(sum(jsonb_array_length(coalesce(s -> 'serials', '[]'::jsonb))), 0) into v_given
        from jsonb_array_elements(coalesce(p_serials, '[]'::jsonb)) s
       where (s ->> 'product_id')::uuid = (v_item ->> 'product_id')::uuid
         and (s ->> 'variant_id')::uuid is not distinct from (v_item ->> 'variant_id')::uuid;
      if v_given <> (v_item ->> 'quantity')::integer then
        raise exception 'serial numbers required' using errcode = 'P0001';
      end if;
    end if;
  end loop;

  v_sale := public.pos_finalize_sale_ext(p_tenant_id, p_cash_session_id, p_idempotency_key, p_items, p_payment_method,
                                         p_received_amount, p_expected_total, p_customer_id, p_salesperson_id, p_pickup_branch_id);
  for v_line in
    select i.id, i.product_id, i.variant_id from public.pos_sale_items i where i.sale_id = (v_sale ->> 'saleId')::uuid
  loop
    v_lines := v_lines || coalesce((
      select jsonb_agg(jsonb_build_object('item_id', v_line.id, 'serials', s -> 'serials'))
        from jsonb_array_elements(coalesce(p_serials, '[]'::jsonb)) s
       where (s ->> 'product_id')::uuid = v_line.product_id and (s ->> 'variant_id')::uuid is not distinct from v_line.variant_id), '[]'::jsonb);
  end loop;
  if jsonb_array_length(v_lines) > 0 then
    v_sale := v_sale || jsonb_build_object('serials', private.serial_assign(p_tenant_id, 'pos_sale', (v_sale ->> 'saleId')::uuid, v_lines));
  end if;
  return v_sale;
end;
$$;

-- Itens rastreados vendidos sem série (site, ou PDV fora do fluxo com série).
create function public.serial_pending_sales(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.serial_require(p_tenant_id, array['serials.manage', 'pos.operate']);
  return coalesce((
    select jsonb_agg(x order by x ->> 'sold_at' desc)
    from (
      select jsonb_build_object('source_type', 'pos_sale', 'source_id', s.id, 'reference', s.sale_number, 'item_id', i.id,
               'product_id', i.product_id, 'variant_id', i.variant_id,
               'label', i.product_name || coalesce(' · ' || i.variant_label, ''), 'quantity', i.quantity,
               'assigned', (select count(*) from public.product_serials ps where ps.source_item_id = i.id), 'sold_at', s.created_at) as x
      from public.pos_sale_items i
      join public.pos_sales s on s.id = i.sale_id
      join public.product_serial_settings st on st.product_id = i.product_id and st.track_serial
      where s.tenant_id = p_tenant_id and s.created_at > now() - interval '180 days'
        and (select count(*) from public.product_serials ps where ps.source_item_id = i.id) < i.quantity
      union all
      select jsonb_build_object('source_type', 'site_order', 'source_id', o.id, 'reference', o.order_number, 'item_id', i.id,
               'product_id', i.product_id, 'variant_id', i.variant_id,
               'label', i.product_name || coalesce(' · ' || i.variant_label, ''), 'quantity', i.quantity,
               'assigned', (select count(*) from public.product_serials ps where ps.source_item_id = i.id), 'sold_at', o.created_at)
      from public.order_items i
      join public.orders o on o.id = i.order_id
      join public.product_serial_settings st on st.product_id = i.product_id and st.track_serial
      where o.tenant_id = p_tenant_id and o.payment_status = 'APPROVED' and o.created_at > now() - interval '180 days'
        and (select count(*) from public.product_serials ps where ps.source_item_id = i.id) < i.quantity
    ) q
  ), '[]'::jsonb);
end;
$$;

-- Unidade devolvida pelo pós-venda: volta a ficar disponível para venda.
create function public.serial_restock(p_tenant_id uuid, p_serial_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_serial public.product_serials;
begin
  perform private.serial_require(p_tenant_id, array['serials.manage']);
  select * into v_serial from public.product_serials where id = p_serial_id and tenant_id = p_tenant_id for update;
  if v_serial.id is null then
    raise exception 'serial number not found' using errcode = 'P0002';
  end if;
  if v_serial.status <> 'sold' then
    raise exception 'serial number is not sold' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.warranty_claims where serial_id = p_serial_id and status <> 'resolved') then
    raise exception 'serial number has an open warranty claim' using errcode = 'P0001';
  end if;
  perform 1 from public.product_inventory where tenant_id = p_tenant_id and product_id = v_serial.product_id and variant_id is not distinct from v_serial.variant_id for update;
  if (select count(*) from public.product_serials where tenant_id = p_tenant_id and product_id = v_serial.product_id and variant_id is not distinct from v_serial.variant_id and status = 'in_stock')
     >= private.serial_physical(p_tenant_id, v_serial.product_id, v_serial.variant_id) then
    raise exception 'return the unit to stock first (after-sales)' using errcode = 'P0001';
  end if;
  update public.product_serials
     set status = 'in_stock', source_type = null, source_id = null, source_item_id = null, source_ref = null,
         customer_id = null, customer_name = null, sold_at = null, warranty_until = null
   where id = p_serial_id;
  perform private.serial_event(p_tenant_id, p_serial_id, 'returned', v_serial.source_ref, p_note);
  perform private.log_audit(p_tenant_id, 'SERIAL_RESTOCKED', 'product_serials', p_serial_id::text, private.serial_json(v_serial), null);
  return jsonb_build_object('status', 'in_stock');
end;
$$;

-- Defeituosa devolvida ao fornecedor.
create function public.serial_return_supplier(p_tenant_id uuid, p_serial_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform private.serial_require(p_tenant_id, array['serials.manage']);
  select status into v_status from public.product_serials where id = p_serial_id and tenant_id = p_tenant_id for update;
  if v_status is null then
    raise exception 'serial number not found' using errcode = 'P0002';
  end if;
  if v_status = 'returned_supplier' then
    return jsonb_build_object('status', v_status, 'status_code', 'duplicate');
  end if;
  if v_status <> 'defective' then
    raise exception 'only defective units go back to the supplier' using errcode = 'P0001';
  end if;
  update public.product_serials set status = 'returned_supplier' where id = p_serial_id;
  perform private.serial_event(p_tenant_id, p_serial_id, 'returned_supplier', null, p_note);
  perform private.log_audit(p_tenant_id, 'SERIAL_RETURNED_SUPPLIER', 'product_serials', p_serial_id::text, null, null);
  return jsonb_build_object('status', 'returned_supplier', 'status_code', 'applied');
end;
$$;

-- Consulta por número de série: unidade, venda, cliente, prazo, histórico e atendimentos.
create function public.serial_lookup(p_tenant_id uuid, p_serial text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.serial_require(p_tenant_id, array['serials.manage', 'warranty.operate', 'pos.operate']);
  if char_length(private.serial_norm(p_serial)) < 3 then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(private.serial_json(s) || jsonb_build_object(
      'events', (select coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'reference', e.reference, 'note', e.note, 'actor', e.actor_name, 'at', e.created_at) order by e.created_at, e.id), '[]'::jsonb)
                   from public.serial_events e where e.serial_id = s.id),
      'claims', (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'code', w.code, 'status', w.status, 'resolution', w.resolution, 'within_warranty', w.within_warranty, 'created_at', w.created_at) order by w.created_at desc), '[]'::jsonb)
                   from public.warranty_claims w where w.serial_id = s.id)) order by s.created_at)
    from public.product_serials s
    where s.tenant_id = p_tenant_id and s.serial_norm = private.serial_norm(p_serial)
  ), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------
-- Garantia
-- ---------------------------------------------------------------------

create function public.warranty_open(p_tenant_id uuid, p_idempotency_key text, p_serial_id uuid, p_complaint text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing public.warranty_claims;
  v_serial public.product_serials;
  v_number integer;
  v_claim public.warranty_claims;
begin
  perform private.serial_require(p_tenant_id, array['warranty.operate']);
  select * into v_existing from public.warranty_claims where tenant_id = p_tenant_id and idempotency_key = p_idempotency_key;
  if v_existing.id is not null then
    return jsonb_build_object('claim_id', v_existing.id, 'code', v_existing.code, 'within_warranty', v_existing.within_warranty, 'status_code', 'duplicate');
  end if;
  select * into v_serial from public.product_serials where id = p_serial_id and tenant_id = p_tenant_id for update;
  if v_serial.id is null then
    raise exception 'serial number not found' using errcode = 'P0002';
  end if;
  if v_serial.status <> 'sold' then
    raise exception 'only sold units have warranty' using errcode = 'P0001';
  end if;
  if char_length(trim(coalesce(p_complaint, ''))) < 3 then
    raise exception 'describe the problem' using errcode = '22023';
  end if;
  if exists (select 1 from public.warranty_claims where serial_id = p_serial_id and status <> 'resolved') then
    raise exception 'serial number has an open warranty claim' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('warranty_claim:' || p_tenant_id::text, 0));
  v_number := coalesce((select max(substring(code from 5)::integer) from public.warranty_claims where tenant_id = p_tenant_id), 0) + 1;
  insert into public.warranty_claims (tenant_id, code, serial_id, complaint, within_warranty, idempotency_key, opened_by, opened_by_name)
  values (p_tenant_id, 'GAR-' || lpad(v_number::text, 6, '0'), p_serial_id, trim(p_complaint),
          v_serial.warranty_until is not null and v_serial.warranty_until >= private.finance_today(), p_idempotency_key, auth.uid(), private.user_display_name(auth.uid()))
  returning * into v_claim;
  perform private.serial_event(p_tenant_id, p_serial_id, 'warranty_opened', v_claim.code, v_claim.complaint);
  perform private.log_audit(p_tenant_id, 'WARRANTY_OPENED', 'warranty_claims', v_claim.id::text, null, jsonb_build_object('code', v_claim.code, 'within_warranty', v_claim.within_warranty));
  return jsonb_build_object('claim_id', v_claim.id, 'code', v_claim.code, 'within_warranty', v_claim.within_warranty, 'status_code', 'applied');
end;
$$;

create function public.warranty_diagnose(p_tenant_id uuid, p_claim_id uuid, p_diagnosis text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim public.warranty_claims;
begin
  perform private.serial_require(p_tenant_id, array['warranty.operate']);
  select * into v_claim from public.warranty_claims where id = p_claim_id and tenant_id = p_tenant_id for update;
  if v_claim.id is null then
    raise exception 'warranty claim not found' using errcode = 'P0002';
  end if;
  if v_claim.status = 'resolved' then
    raise exception 'warranty claim already resolved' using errcode = 'P0001';
  end if;
  if char_length(trim(coalesce(p_diagnosis, ''))) < 3 then
    raise exception 'describe the diagnosis' using errcode = '22023';
  end if;
  update public.warranty_claims set status = 'in_service', diagnosis = trim(p_diagnosis) where id = p_claim_id;
  perform private.serial_event(p_tenant_id, v_claim.serial_id, 'diagnosed', v_claim.code, trim(p_diagnosis));
  return jsonb_build_object('status', 'in_service');
end;
$$;

create function public.warranty_resolve(p_tenant_id uuid, p_claim_id uuid, p_resolution text, p_replacement_serial text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim public.warranty_claims;
  v_old public.product_serials;
  v_new public.product_serials;
  v_inv uuid;
  v_available integer;
  v_op uuid;
begin
  perform private.serial_require(p_tenant_id, array['warranty.operate']);
  select * into v_claim from public.warranty_claims where id = p_claim_id and tenant_id = p_tenant_id for update;
  if v_claim.id is null then
    raise exception 'warranty claim not found' using errcode = 'P0002';
  end if;
  if v_claim.status = 'resolved' then
    return jsonb_build_object('status', 'resolved', 'resolution', v_claim.resolution, 'status_code', 'duplicate',
                              'replacement', (select serial from public.product_serials where id = v_claim.replacement_serial_id));
  end if;
  if p_resolution not in ('repaired', 'replaced', 'rejected') then
    raise exception 'invalid resolution' using errcode = '22023';
  end if;
  if p_resolution = 'rejected' and char_length(trim(coalesce(p_note, ''))) < 3 then
    raise exception 'explain why the warranty was rejected' using errcode = '22023';
  end if;
  select * into v_old from public.product_serials where id = v_claim.serial_id for update;

  if p_resolution = 'replaced' then
    if not v_claim.within_warranty then
      raise exception 'out of warranty' using errcode = 'P0001';
    end if;
    select * into v_new from public.product_serials
     where tenant_id = p_tenant_id and product_id = v_old.product_id and serial_norm = private.serial_norm(p_replacement_serial)
     for update;
    if v_new.id is null then
      raise exception 'replacement serial number not found' using errcode = 'P0001';
    end if;
    if v_new.status <> 'in_stock' or v_new.variant_id is distinct from v_old.variant_id then
      raise exception 'replacement serial number not available' using errcode = 'P0001';
    end if;
    select id, stock_quantity into v_inv, v_available from public.product_inventory
     where tenant_id = p_tenant_id and product_id = v_old.product_id and variant_id is not distinct from v_old.variant_id for update;
    if coalesce(v_available, 0) < 1 then
      raise exception 'no unit available for replacement' using errcode = 'P0001';
    end if;
    insert into public.inventory_operations (tenant_id, kind, idempotency_key, note, created_by, created_by_name)
    values (p_tenant_id, 'warranty_replacement', 'warranty:' || v_claim.id::text, 'Troca em garantia ' || v_claim.code, auth.uid(), private.user_display_name(auth.uid()))
    returning id into v_op;
    perform set_config('vexo.inventory_internal', 'on', true);
    update public.product_inventory set stock_quantity = stock_quantity - 1 where id = v_inv;
    perform set_config('vexo.inventory_internal', 'off', true);
    perform private.inventory_apply_physical(v_inv, -1, null, -1, 'warranty_replacement', v_op, 'Troca em garantia ' || v_claim.code, true);
    -- A unidade nova herda a venda e o prazo da original.
    update public.product_serials
       set status = 'sold', source_type = v_old.source_type, source_id = v_old.source_id, source_item_id = null, source_ref = v_old.source_ref,
           customer_id = v_old.customer_id, customer_name = v_old.customer_name, sold_at = now(), warranty_until = v_old.warranty_until,
           replaces_id = v_old.id
     where id = v_new.id;
    update public.product_serials set status = 'defective', replaced_by_id = v_new.id where id = v_old.id;
    perform private.serial_event(p_tenant_id, v_old.id, 'replaced_out', v_claim.code, 'Substituída por ' || v_new.serial);
    perform private.serial_event(p_tenant_id, v_new.id, 'replaced_in', v_claim.code, 'Substitui ' || v_old.serial);
  else
    perform private.serial_event(p_tenant_id, v_old.id, p_resolution, v_claim.code, p_note);
  end if;

  update public.warranty_claims
     set status = 'resolved', resolution = p_resolution, resolution_note = nullif(trim(coalesce(p_note, '')), ''),
         replacement_serial_id = v_new.id, resolved_at = now(), resolved_by = auth.uid(), resolved_by_name = private.user_display_name(auth.uid())
   where id = p_claim_id;
  perform private.log_audit(p_tenant_id, 'WARRANTY_RESOLVED', 'warranty_claims', p_claim_id::text, null,
                            jsonb_build_object('resolution', p_resolution, 'replacement', v_new.serial));
  return jsonb_build_object('status', 'resolved', 'resolution', p_resolution, 'status_code', 'applied', 'replacement', v_new.serial);
end;
$$;

revoke all on function public.serial_configure_product(uuid, uuid, boolean, integer) from public, anon;
revoke all on function public.serial_register(uuid, text, uuid, uuid, text[], uuid, text) from public, anon;
revoke all on function public.serial_assign_sale(uuid, text, uuid, jsonb) from public, anon;
revoke all on function public.pos_finalize_sale_serial(uuid, uuid, uuid, jsonb, text, numeric, numeric, uuid, uuid, uuid, jsonb) from public, anon;
revoke all on function public.serial_pending_sales(uuid) from public, anon;
revoke all on function public.serial_restock(uuid, uuid, text) from public, anon;
revoke all on function public.serial_return_supplier(uuid, uuid, text) from public, anon;
revoke all on function public.serial_lookup(uuid, text) from public, anon;
revoke all on function public.warranty_open(uuid, text, uuid, text) from public, anon;
revoke all on function public.warranty_diagnose(uuid, uuid, text) from public, anon;
revoke all on function public.warranty_resolve(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.serial_configure_product(uuid, uuid, boolean, integer) to authenticated;
grant execute on function public.serial_register(uuid, text, uuid, uuid, text[], uuid, text) to authenticated;
grant execute on function public.serial_assign_sale(uuid, text, uuid, jsonb) to authenticated;
grant execute on function public.pos_finalize_sale_serial(uuid, uuid, uuid, jsonb, text, numeric, numeric, uuid, uuid, uuid, jsonb) to authenticated;
grant execute on function public.serial_pending_sales(uuid) to authenticated;
grant execute on function public.serial_restock(uuid, uuid, text) to authenticated;
grant execute on function public.serial_return_supplier(uuid, uuid, text) to authenticated;
grant execute on function public.serial_lookup(uuid, text) to authenticated;
grant execute on function public.warranty_open(uuid, text, uuid, text) to authenticated;
grant execute on function public.warranty_diagnose(uuid, uuid, text) to authenticated;
grant execute on function public.warranty_resolve(uuid, uuid, text, text, text) to authenticated;
