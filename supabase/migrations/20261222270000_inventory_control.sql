-- Inventário, reservas, perdas e transferências (JON-187).
--
-- Três números por item (produto simples ou variação):
--   físico     = soma dos saldos por depósito (stock_location_balances);
--   reservado  = reservas ativas (stock_reservations);
--   disponível = físico − reservado = product_inventory.stock_quantity.
-- O disponível continua sendo o número que site, PDV e canais vendem e que
-- a fila de envio publica: nenhum fluxo de venda muda.
--
-- Mudanças externas no disponível (venda, cancelamento, compra, edição do
-- produto) passam pelo gatilho private.inventory_external_change: o mesmo
-- delta vai para o físico (entrada no depósito padrão; saída primeiro do
-- padrão e depois dos demais) e vira movimento "explicado". Operações deste
-- módulo marcam a transação (vexo.inventory_internal) e cuidam dos dois
-- lados sozinhas. Os depósitos nascem sob demanda: o primeiro toque num
-- item cria "Estoque central" com o saldo que ele já tinha.
--
-- Contagem: cada linha guarda o saldo do depósito no momento em que foi
-- contada; a aprovação aplica só a diferença (contado − saldo da contagem),
-- então uma venda feita entre a contagem e a aprovação não se perde.
-- Com o estoque controlado pelo ERP conectado (JON-185), as operações daqui
-- ficam bloqueadas: o ERP é a autoridade.

insert into public.permissions (key, group_name, description) values
  ('inventory.view', 'inventory', 'Ver físico, reservado, disponível, depósitos e movimentos'),
  ('inventory.count', 'inventory', 'Registrar contagens de estoque'),
  ('inventory.manage', 'inventory', 'Reservar, baixar perdas e avarias, transferir e aprovar contagens');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'inventory.view'), ('OWNER', 'inventory.count'), ('OWNER', 'inventory.manage'),
    ('ADMIN', 'inventory.view'), ('ADMIN', 'inventory.count'), ('ADMIN', 'inventory.manage'),
    ('MANAGER', 'inventory.view'), ('MANAGER', 'inventory.count'), ('MANAGER', 'inventory.manage'),
    ('OPERATOR', 'inventory.view'), ('OPERATOR', 'inventory.count')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.stock_locations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  name text not null check (char_length(trim(name)) between 1 and 80),
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index stock_locations_tenant_name on public.stock_locations (tenant_id, lower(name));
create unique index stock_locations_tenant_default on public.stock_locations (tenant_id) where is_default;

create table public.stock_location_balances (
  inventory_id uuid not null references public.product_inventory (id) on delete cascade,
  location_id uuid not null references public.stock_locations (id),
  tenant_id uuid not null references public.tenants (id),
  quantity integer not null check (quantity >= 0),
  updated_at timestamptz not null default now(),
  primary key (inventory_id, location_id)
);
create index stock_location_balances_location on public.stock_location_balances (location_id);
create index stock_location_balances_tenant on public.stock_location_balances (tenant_id);

-- Operações deste módulo, com chave idempotente por loja.
create table public.inventory_operations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  kind text not null check (kind in ('reservation', 'release', 'consume', 'loss', 'damage', 'transfer', 'count_review')),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  note text check (note is null or char_length(note) <= 500),
  result jsonb,
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  constraint inventory_operations_key unique (tenant_id, idempotency_key)
);

create table public.stock_reservations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  inventory_id uuid not null references public.product_inventory (id) on delete cascade,
  quantity integer not null check (quantity > 0),
  reason text not null check (char_length(trim(reason)) between 1 and 200),
  reference text check (reference is null or char_length(reference) <= 120),
  status text not null default 'active' check (status in ('active', 'released', 'consumed')),
  operation_id uuid not null references public.inventory_operations (id),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index stock_reservations_active on public.stock_reservations (inventory_id) where status = 'active';
create index stock_reservations_tenant on public.stock_reservations (tenant_id, created_at desc);

create table public.stock_counts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  location_id uuid not null references public.stock_locations (id),
  status text not null default 'open' check (status in ('open', 'submitted', 'approved', 'rejected')),
  note text check (note is null or char_length(note) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  reviewed_by uuid references auth.users (id) on delete set null,
  reviewed_by_name text,
  reviewed_at timestamptz
);
create index stock_counts_tenant on public.stock_counts (tenant_id, created_at desc);

create table public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  count_id uuid not null references public.stock_counts (id) on delete cascade,
  inventory_id uuid not null references public.product_inventory (id) on delete cascade,
  counted integer not null check (counted between 0 and 10000000),
  system_at_count integer not null,
  applied_delta integer,
  counted_by uuid references auth.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint stock_count_lines_unique unique (count_id, inventory_id)
);

-- Movimentos: físico por depósito e disponível, com explicação.
alter table public.inventory_movements drop constraint inventory_movements_reason_check;
alter table public.inventory_movements drop constraint inventory_movements_delta_check;
alter table public.inventory_movements
  add column available_delta integer not null default 0,
  add column location_id uuid references public.stock_locations (id),
  add column note text check (note is null or char_length(note) <= 500),
  alter column reference_type drop not null,
  alter column reference_id drop not null,
  add constraint inventory_movements_reason_check check (reason in (
    'purchase_receipt', 'purchase_return', 'external', 'reservation', 'reservation_release', 'reservation_consumed',
    'loss', 'damage', 'transfer_out', 'transfer_in', 'count_adjustment', 'opening_balance')),
  add constraint inventory_movements_some_change check (delta <> 0 or available_delta <> 0 or reason = 'opening_balance');
-- Compras (JON-186) já mexiam no disponível junto com o físico.
update public.inventory_movements set available_delta = delta where reason in ('purchase_receipt', 'purchase_return');

do $$
declare
  t text;
begin
  create trigger set_updated_at before update on public.stock_locations for each row execute function private.set_updated_at();
  foreach t in array array['stock_locations', 'stock_location_balances', 'inventory_operations', 'stock_reservations', 'stock_counts', 'stock_count_lines'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff with inventory.view can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'inventory.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;
-- O histórico geral também fica visível para quem vê o estoque.
create policy "tenant staff with inventory.view can select" on public.inventory_movements
  for select to authenticated using (private.has_permission(tenant_id, 'inventory.view'));

-- ---------------------------------------------------------------------
-- Núcleo
-- ---------------------------------------------------------------------

create function private.inventory_default_location(p_tenant_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select id into v_id from public.stock_locations where tenant_id = p_tenant_id and is_default;
  if v_id is null then
    insert into public.stock_locations (tenant_id, name, is_default)
    values (p_tenant_id, 'Estoque central', true)
    on conflict do nothing;
    select id into v_id from public.stock_locations where tenant_id = p_tenant_id and is_default;
  end if;
  return v_id;
end;
$$;
revoke all on function private.inventory_default_location(uuid) from public;

-- Primeiro toque no item: o físico nasce igual ao disponível + reservado.
create function private.inventory_ensure_balances(p_inventory_id uuid, p_seed integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
  v_product uuid;
  v_variant uuid;
  v_location uuid;
  v_seed integer;
begin
  if exists (select 1 from public.stock_location_balances where inventory_id = p_inventory_id) then
    return;
  end if;
  select tenant_id, product_id, variant_id into v_tenant, v_product, v_variant from public.product_inventory where id = p_inventory_id;
  v_location := private.inventory_default_location(v_tenant);
  v_seed := greatest(p_seed, 0)
    + coalesce((select sum(quantity) from public.stock_reservations where inventory_id = p_inventory_id and status = 'active'), 0)::integer;
  insert into public.stock_location_balances (inventory_id, location_id, tenant_id, quantity)
  values (p_inventory_id, v_location, v_tenant, v_seed)
  on conflict do nothing;
  insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, available_delta, balance_after, reason, location_id, note)
  values (v_tenant, p_inventory_id, v_product, v_variant, 0, 0, v_seed, 'opening_balance', v_location, 'Saldo de abertura do depósito');
end;
$$;
revoke all on function private.inventory_ensure_balances(uuid, integer) from public;

-- Aplica um delta de físico: entrada no depósito escolhido (ou padrão);
-- saída do escolhido, ou do padrão e depois dos demais (maior saldo antes).
create function private.inventory_apply_physical(
  p_inventory_id uuid, p_delta integer, p_location_id uuid, p_available_delta integer, p_reason text,
  p_operation_id uuid, p_note text, p_strict boolean, p_log boolean default true
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv record;
  v_left integer := abs(p_delta);
  v_take integer;
  v_row record;
  v_location uuid;
begin
  select id, tenant_id, product_id, variant_id into v_inv from public.product_inventory where id = p_inventory_id;
  if p_delta > 0 then
    v_location := coalesce(p_location_id, private.inventory_default_location(v_inv.tenant_id));
    insert into public.stock_location_balances (inventory_id, location_id, tenant_id, quantity)
    values (p_inventory_id, v_location, v_inv.tenant_id, p_delta)
    on conflict (inventory_id, location_id) do update set quantity = public.stock_location_balances.quantity + excluded.quantity, updated_at = now();
    if not p_log then
      return;
    end if;
    insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, available_delta, balance_after, reason, reference_type, reference_id, location_id, note, actor_id)
    select v_inv.tenant_id, p_inventory_id, v_inv.product_id, v_inv.variant_id, p_delta, p_available_delta, b.quantity, p_reason,
           case when p_operation_id is not null then 'inventory_operation' end, p_operation_id, v_location, p_note, auth.uid()
    from public.stock_location_balances b where b.inventory_id = p_inventory_id and b.location_id = v_location;
    return;
  end if;

  for v_row in
    select b.location_id, b.quantity
    from public.stock_location_balances b
    join public.stock_locations l on l.id = b.location_id
    where b.inventory_id = p_inventory_id
      and (p_location_id is null or b.location_id = p_location_id)
    order by (b.location_id = p_location_id) desc nulls last, l.is_default desc, b.quantity desc, l.name
    for update of b
  loop
    exit when v_left = 0;
    v_take := least(v_left, v_row.quantity);
    continue when v_take = 0;
    update public.stock_location_balances set quantity = quantity - v_take, updated_at = now()
     where inventory_id = p_inventory_id and location_id = v_row.location_id;
    if p_log then
    insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, available_delta, balance_after, reason, reference_type, reference_id, location_id, note, actor_id)
    values (v_inv.tenant_id, p_inventory_id, v_inv.product_id, v_inv.variant_id, -v_take,
            case when v_left = abs(p_delta) then p_available_delta else 0 end,
            v_row.quantity - v_take, p_reason, case when p_operation_id is not null then 'inventory_operation' end, p_operation_id, v_row.location_id, p_note, auth.uid());
    end if;
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 and p_strict then
    raise exception 'insufficient physical stock at this location' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function private.inventory_apply_physical(uuid, integer, uuid, integer, text, uuid, text, boolean, boolean) from public;

-- Mudança externa no disponível (venda, cancelamento, compra, edição).
create function private.inventory_external_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delta integer;
  v_reason text;
begin
  if coalesce(current_setting('vexo.inventory_internal', true), '') = 'on' then
    return null;
  end if;
  if tg_op = 'INSERT' then
    -- Item novo: o saldo inicial é o físico de abertura.
    perform private.inventory_ensure_balances(new.id, new.stock_quantity);
    return null;
  end if;
  v_delta := new.stock_quantity - old.stock_quantity;
  if v_delta = 0 then
    return null;
  end if;
  v_reason := coalesce(nullif(current_setting('vexo.inventory_reason', true), ''), 'external');
  perform private.inventory_ensure_balances(new.id, old.stock_quantity);
  -- Compras gravam o próprio movimento (com local): aqui só o saldo do depósito.
  perform private.inventory_apply_physical(new.id, v_delta, null, v_delta, v_reason, null, null, false, v_reason not like 'purchase_%');
  return null;
end;
$$;
revoke all on function private.inventory_external_change() from public;

create trigger inventory_external_change
  after insert or update of stock_quantity on public.product_inventory
  for each row execute function private.inventory_external_change();

-- Movimento de compra (JON-186) mexe no físico e no disponível juntos.
create function private.inventory_movement_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.reason in ('purchase_receipt', 'purchase_return') and new.available_delta = 0 then
    new.available_delta := new.delta;
  end if;
  return new;
end;
$$;
revoke all on function private.inventory_movement_defaults() from public;
create trigger inventory_movement_defaults
  before insert on public.inventory_movements
  for each row execute function private.inventory_movement_defaults();

create function private.inventory_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, p_permission) then
    raise exception 'insufficient permission for inventory' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
  if p_permission <> 'inventory.view' and private.erp_controls_stock(p_tenant_id) then
    raise exception 'erp_controls_stock' using errcode = 'P0001';
  end if;
end;
$$;
revoke all on function private.inventory_require(uuid, text) from public;

-- Trava e devolve a linha de estoque do item (criando o físico se preciso).
create function private.inventory_lock_item(p_tenant_id uuid, p_product_id uuid, p_variant_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_qty integer;
begin
  select id, stock_quantity into v_id, v_qty from public.product_inventory
   where tenant_id = p_tenant_id and product_id = p_product_id and variant_id is not distinct from p_variant_id
   for update;
  if v_id is null then
    raise exception 'item without stock control in this store' using errcode = 'P0002';
  end if;
  perform private.inventory_ensure_balances(v_id, v_qty);
  return v_id;
end;
$$;
revoke all on function private.inventory_lock_item(uuid, uuid, uuid) from public;

create function private.inventory_state_json(p_inventory_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'physical', coalesce((select sum(quantity) from public.stock_location_balances where inventory_id = p_inventory_id), 0),
    'reserved', coalesce((select sum(quantity) from public.stock_reservations where inventory_id = p_inventory_id and status = 'active'), 0),
    'available', (select stock_quantity from public.product_inventory where id = p_inventory_id),
    'locations', coalesce((
      select jsonb_agg(jsonb_build_object('location_id', l.id, 'name', l.name, 'quantity', b.quantity, 'is_default', l.is_default) order by l.is_default desc, l.name)
      from public.stock_location_balances b join public.stock_locations l on l.id = b.location_id
      where b.inventory_id = p_inventory_id), '[]'::jsonb)
  );
$$;
revoke all on function private.inventory_state_json(uuid) from public;

-- Abre a operação idempotente; devolve null se a chave já foi usada
-- (e o resultado gravado em p_previous).
create function private.inventory_begin(p_tenant_id uuid, p_kind text, p_key text, p_note text, out o_id uuid, out o_previous jsonb)
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('inventory_op:' || p_tenant_id::text || ':' || p_key, 0));
  select id, result into o_id, o_previous from public.inventory_operations where tenant_id = p_tenant_id and idempotency_key = p_key;
  if o_id is not null then
    if (select kind from public.inventory_operations where id = o_id) <> p_kind then
      raise exception 'idempotency key already used for another operation' using errcode = '23505';
    end if;
    o_id := null;
    return;
  end if;
  insert into public.inventory_operations (tenant_id, kind, idempotency_key, note, created_by, created_by_name)
  values (p_tenant_id, p_kind, p_key, nullif(trim(p_note), ''), auth.uid(), private.purchase_actor_name())
  returning id into o_id;
  o_previous := null;
end;
$$;
revoke all on function private.inventory_begin(uuid, text, text, text) from public;

create function private.inventory_finish(p_operation_id uuid, p_tenant_id uuid, p_action text, p_inventory_id uuid, p_extra jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  v_result := jsonb_build_object('status', 'applied', 'operation_id', p_operation_id) || coalesce(p_extra, '{}'::jsonb)
           || case when p_inventory_id is not null then jsonb_build_object('state', private.inventory_state_json(p_inventory_id)) else '{}'::jsonb end;
  update public.inventory_operations set result = v_result where id = p_operation_id;
  perform private.log_audit(p_tenant_id, p_action, 'inventory_operations', p_operation_id::text, null, v_result - 'state');
  return v_result;
end;
$$;
revoke all on function private.inventory_finish(uuid, uuid, text, uuid, jsonb) from public;

-- ---------------------------------------------------------------------
-- API do painel
-- ---------------------------------------------------------------------

create function public.inventory_save_location(p_tenant_id uuid, p_location_id uuid, p_name text, p_is_active boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.manage');
  perform private.inventory_default_location(p_tenant_id);
  if p_location_id is null then
    insert into public.stock_locations (tenant_id, name) values (p_tenant_id, trim(p_name)) returning id into v_id;
  else
    if coalesce(p_is_active, true) = false and exists (
      select 1 from public.stock_location_balances where location_id = p_location_id and quantity > 0
    ) then
      raise exception 'location still has stock' using errcode = 'P0001';
    end if;
    update public.stock_locations set name = trim(p_name), is_active = case when is_default then true else coalesce(p_is_active, is_active) end
     where id = p_location_id and tenant_id = p_tenant_id returning id into v_id;
    if v_id is null then
      raise exception 'location not found for this store' using errcode = 'P0002';
    end if;
  end if;
  perform private.log_audit(p_tenant_id, 'STOCK_LOCATION_SAVED', 'stock_locations', v_id::text, null, jsonb_build_object('name', trim(p_name)));
  return v_id;
end;
$$;
revoke execute on function public.inventory_save_location(uuid, uuid, text, boolean) from public, anon;
grant execute on function public.inventory_save_location(uuid, uuid, text, boolean) to authenticated;

create function public.inventory_item_state(p_tenant_id uuid, p_product_id uuid, p_variant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.view');
  select id into v_id from public.product_inventory
   where tenant_id = p_tenant_id and product_id = p_product_id and variant_id is not distinct from p_variant_id;
  if v_id is null then
    raise exception 'item without stock control in this store' using errcode = 'P0002';
  end if;
  -- Leitura também inicializa o físico (uma vez), para a tela já mostrar o depósito.
  if not exists (select 1 from public.stock_location_balances where inventory_id = v_id) then
    perform 1 from public.product_inventory where id = v_id for update;
    perform private.inventory_ensure_balances(v_id, (select stock_quantity from public.product_inventory where id = v_id));
  end if;
  return private.inventory_state_json(v_id) || jsonb_build_object(
    'reservations', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'quantity', r.quantity, 'reason', r.reason, 'reference', r.reference, 'created_at', r.created_at) order by r.created_at)
      from public.stock_reservations r where r.inventory_id = v_id and r.status = 'active'), '[]'::jsonb),
    'movements', coalesce((
      select jsonb_agg(m order by m.created_at desc) from (
        select mv.created_at, mv.reason, mv.delta, mv.available_delta, mv.balance_after, l.name as location, mv.note
        from public.inventory_movements mv left join public.stock_locations l on l.id = mv.location_id
        where mv.inventory_id = v_id order by mv.created_at desc limit 40) m), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.inventory_item_state(uuid, uuid, uuid) from public, anon;
grant execute on function public.inventory_item_state(uuid, uuid, uuid) to authenticated;

create function public.inventory_reserve(p_tenant_id uuid, p_key text, p_product_id uuid, p_variant_id uuid, p_quantity integer, p_reason text, p_reference text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op uuid;
  v_prev jsonb;
  v_inv uuid;
  v_res uuid;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.manage');
  select o_id, o_previous into v_op, v_prev from private.inventory_begin(p_tenant_id, 'reservation', p_key, p_reason);
  if v_op is null then
    return coalesce(v_prev, '{}'::jsonb) || jsonb_build_object('status', 'duplicate');
  end if;
  if p_quantity is null or p_quantity < 1 or nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'invalid reservation' using errcode = '22023';
  end if;
  v_inv := private.inventory_lock_item(p_tenant_id, p_product_id, p_variant_id);
  if (select stock_quantity from public.product_inventory where id = v_inv) < p_quantity then
    raise exception 'insufficient available stock' using errcode = 'P0001';
  end if;
  insert into public.stock_reservations (tenant_id, inventory_id, quantity, reason, reference, operation_id, created_by)
  values (p_tenant_id, v_inv, p_quantity, trim(p_reason), nullif(trim(p_reference), ''), v_op, auth.uid())
  returning id into v_res;
  perform set_config('vexo.inventory_internal', 'on', true);
  update public.product_inventory set stock_quantity = stock_quantity - p_quantity where id = v_inv;
  perform set_config('vexo.inventory_internal', 'off', true);
  insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, available_delta, balance_after, reason, reference_type, reference_id, note, actor_id)
  values (p_tenant_id, v_inv, p_product_id, p_variant_id, 0, -p_quantity, (select stock_quantity from public.product_inventory where id = v_inv),
          'reservation', 'inventory_operation', v_op, trim(p_reason), auth.uid());
  return private.inventory_finish(v_op, p_tenant_id, 'STOCK_RESERVED', v_inv, jsonb_build_object('reservation_id', v_res));
end;
$$;
revoke execute on function public.inventory_reserve(uuid, text, uuid, uuid, integer, text, text) from public, anon;
grant execute on function public.inventory_reserve(uuid, text, uuid, uuid, integer, text, text) to authenticated;

-- 'release' devolve ao disponível; 'consume' = a peça reservada saiu (sai do físico).
create function public.inventory_close_reservation(p_tenant_id uuid, p_key text, p_reservation_id uuid, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op uuid;
  v_prev jsonb;
  v_res record;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.manage');
  if p_action not in ('release', 'consume') then
    raise exception 'invalid action' using errcode = '22023';
  end if;
  select o_id, o_previous into v_op, v_prev from private.inventory_begin(p_tenant_id, p_action, p_key, null);
  if v_op is null then
    return coalesce(v_prev, '{}'::jsonb) || jsonb_build_object('status', 'duplicate');
  end if;
  select r.*, i.product_id, i.variant_id into v_res
    from public.stock_reservations r join public.product_inventory i on i.id = r.inventory_id
   where r.id = p_reservation_id and r.tenant_id = p_tenant_id;
  if v_res.id is null then
    raise exception 'reservation not found for this store' using errcode = 'P0002';
  end if;
  perform private.inventory_lock_item(p_tenant_id, v_res.product_id, v_res.variant_id);
  update public.stock_reservations set status = case when p_action = 'release' then 'released' else 'consumed' end, closed_at = now()
   where id = p_reservation_id and status = 'active';
  if not found then
    raise exception 'reservation is not active' using errcode = 'P0001';
  end if;
  if p_action = 'release' then
    perform set_config('vexo.inventory_internal', 'on', true);
    update public.product_inventory set stock_quantity = stock_quantity + v_res.quantity where id = v_res.inventory_id;
    perform set_config('vexo.inventory_internal', 'off', true);
    insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, available_delta, balance_after, reason, reference_type, reference_id, note, actor_id)
    values (p_tenant_id, v_res.inventory_id, v_res.product_id, v_res.variant_id, 0, v_res.quantity,
            (select stock_quantity from public.product_inventory where id = v_res.inventory_id), 'reservation_release', 'inventory_operation', v_op, v_res.reason, auth.uid());
  else
    perform private.inventory_apply_physical(v_res.inventory_id, -v_res.quantity, null, 0, 'reservation_consumed', v_op, v_res.reason, true);
  end if;
  return private.inventory_finish(v_op, p_tenant_id, case when p_action = 'release' then 'STOCK_RESERVATION_RELEASED' else 'STOCK_RESERVATION_CONSUMED' end,
    v_res.inventory_id, jsonb_build_object('reservation_id', p_reservation_id));
end;
$$;
revoke execute on function public.inventory_close_reservation(uuid, text, uuid, text) from public, anon;
grant execute on function public.inventory_close_reservation(uuid, text, uuid, text) to authenticated;

-- Perda ou avaria: sai do físico do depósito e do disponível.
create function public.inventory_write_off(p_tenant_id uuid, p_key text, p_product_id uuid, p_variant_id uuid, p_location_id uuid, p_quantity integer, p_kind text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op uuid;
  v_prev jsonb;
  v_inv uuid;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.manage');
  if p_kind not in ('loss', 'damage') or p_quantity is null or p_quantity < 1 or nullif(trim(coalesce(p_note, '')), '') is null then
    raise exception 'invalid write-off' using errcode = '22023';
  end if;
  select o_id, o_previous into v_op, v_prev from private.inventory_begin(p_tenant_id, p_kind, p_key, p_note);
  if v_op is null then
    return coalesce(v_prev, '{}'::jsonb) || jsonb_build_object('status', 'duplicate');
  end if;
  v_inv := private.inventory_lock_item(p_tenant_id, p_product_id, p_variant_id);
  if not exists (select 1 from public.stock_locations where id = p_location_id and tenant_id = p_tenant_id) then
    raise exception 'location not found for this store' using errcode = 'P0002';
  end if;
  if (select stock_quantity from public.product_inventory where id = v_inv) < p_quantity then
    raise exception 'units are reserved: release the reservation first' using errcode = 'P0001';
  end if;
  perform private.inventory_apply_physical(v_inv, -p_quantity, p_location_id, -p_quantity, p_kind, v_op, trim(p_note), true);
  perform set_config('vexo.inventory_internal', 'on', true);
  update public.product_inventory set stock_quantity = stock_quantity - p_quantity where id = v_inv;
  perform set_config('vexo.inventory_internal', 'off', true);
  return private.inventory_finish(v_op, p_tenant_id, case when p_kind = 'loss' then 'STOCK_LOSS_RECORDED' else 'STOCK_DAMAGE_RECORDED' end, v_inv, null);
end;
$$;
revoke execute on function public.inventory_write_off(uuid, text, uuid, uuid, uuid, integer, text, text) from public, anon;
grant execute on function public.inventory_write_off(uuid, text, uuid, uuid, uuid, integer, text, text) to authenticated;

-- Transferência: o físico muda de depósito; o total e o disponível não mudam.
create function public.inventory_transfer(p_tenant_id uuid, p_key text, p_product_id uuid, p_variant_id uuid, p_from uuid, p_to uuid, p_quantity integer, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op uuid;
  v_prev jsonb;
  v_inv uuid;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.manage');
  if p_quantity is null or p_quantity < 1 or p_from = p_to then
    raise exception 'invalid transfer' using errcode = '22023';
  end if;
  select o_id, o_previous into v_op, v_prev from private.inventory_begin(p_tenant_id, 'transfer', p_key, p_note);
  if v_op is null then
    return coalesce(v_prev, '{}'::jsonb) || jsonb_build_object('status', 'duplicate');
  end if;
  v_inv := private.inventory_lock_item(p_tenant_id, p_product_id, p_variant_id);
  if (select count(*) from public.stock_locations where id in (p_from, p_to) and tenant_id = p_tenant_id and is_active) <> 2 then
    raise exception 'location not found for this store' using errcode = 'P0002';
  end if;
  perform private.inventory_apply_physical(v_inv, -p_quantity, p_from, 0, 'transfer_out', v_op, nullif(trim(p_note), ''), true);
  perform private.inventory_apply_physical(v_inv, p_quantity, p_to, 0, 'transfer_in', v_op, nullif(trim(p_note), ''), true);
  return private.inventory_finish(v_op, p_tenant_id, 'STOCK_TRANSFERRED', v_inv,
    jsonb_build_object('from', p_from, 'to', p_to, 'quantity', p_quantity));
end;
$$;
revoke execute on function public.inventory_transfer(uuid, text, uuid, uuid, uuid, uuid, integer, text) from public, anon;
grant execute on function public.inventory_transfer(uuid, text, uuid, uuid, uuid, uuid, integer, text) to authenticated;

-- ---------------------------------------------------------------------
-- Contagem
-- ---------------------------------------------------------------------

create function public.inventory_count_start(p_tenant_id uuid, p_location_id uuid, p_note text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.count');
  if not exists (select 1 from public.stock_locations where id = p_location_id and tenant_id = p_tenant_id and is_active) then
    raise exception 'location not found for this store' using errcode = 'P0002';
  end if;
  insert into public.stock_counts (tenant_id, location_id, note, created_by, created_by_name)
  values (p_tenant_id, p_location_id, nullif(trim(p_note), ''), auth.uid(), private.purchase_actor_name())
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.inventory_count_start(uuid, uuid, text) from public, anon;
grant execute on function public.inventory_count_start(uuid, uuid, text) to authenticated;

-- Código lido no celular/leitor (código de barras ou SKU) → item.
create function public.inventory_lookup_code(p_tenant_id uuid, p_code text)
returns table (product_id uuid, variant_id uuid, label text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_code text := trim(coalesce(p_code, ''));
begin
  perform private.inventory_require(p_tenant_id, 'inventory.view');
  if v_code = '' then
    return;
  end if;
  return query
  select v.product_id, v.id, p.name || ' · ' || coalesce(private.sales_channel_variant_label(v.id), v.sku)
  from public.product_variants v join public.products p on p.id = v.product_id
  where v.tenant_id = p_tenant_id and (v.barcode = v_code or lower(v.sku) = lower(v_code))
  union all
  select p.id, null::uuid, p.name
  from public.products p
  where p.tenant_id = p_tenant_id and (p.barcode = v_code or lower(p.sku) = lower(v_code))
    and not exists (select 1 from public.product_variants pv where pv.product_id = p.id)
  limit 5;
end;
$$;
revoke execute on function public.inventory_lookup_code(uuid, text) from public, anon;
grant execute on function public.inventory_lookup_code(uuid, text) to authenticated;

-- p_mode 'set' (digitado) ou 'add' (cada leitura soma p_quantity).
create function public.inventory_count_record(p_tenant_id uuid, p_count_id uuid, p_product_id uuid, p_variant_id uuid, p_quantity integer, p_mode text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count record;
  v_inv uuid;
  v_line record;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.count');
  if p_mode not in ('set', 'add') or p_quantity is null or p_quantity < 0 then
    raise exception 'invalid count' using errcode = '22023';
  end if;
  select * into v_count from public.stock_counts where id = p_count_id and tenant_id = p_tenant_id for update;
  if v_count.id is null then
    raise exception 'count not found for this store' using errcode = 'P0002';
  end if;
  if v_count.status <> 'open' then
    raise exception 'count is not open' using errcode = 'P0001';
  end if;
  v_inv := private.inventory_lock_item(p_tenant_id, p_product_id, p_variant_id);
  insert into public.stock_count_lines (tenant_id, count_id, inventory_id, counted, system_at_count, counted_by)
  values (p_tenant_id, p_count_id, v_inv, p_quantity,
          coalesce((select quantity from public.stock_location_balances where inventory_id = v_inv and location_id = v_count.location_id), 0), auth.uid())
  on conflict (count_id, inventory_id) do update
    set counted = case when p_mode = 'add' then public.stock_count_lines.counted + excluded.counted else excluded.counted end,
        counted_by = excluded.counted_by, updated_at = now()
  returning * into v_line;
  return jsonb_build_object('line_id', v_line.id, 'counted', v_line.counted, 'system_at_count', v_line.system_at_count);
end;
$$;
revoke execute on function public.inventory_count_record(uuid, uuid, uuid, uuid, integer, text) from public, anon;
grant execute on function public.inventory_count_record(uuid, uuid, uuid, uuid, integer, text) to authenticated;

create function public.inventory_count_submit(p_tenant_id uuid, p_count_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.inventory_require(p_tenant_id, 'inventory.count');
  update public.stock_counts set status = 'submitted', submitted_at = now()
   where id = p_count_id and tenant_id = p_tenant_id and status = 'open';
  if not found then
    raise exception 'count is not open' using errcode = 'P0001';
  end if;
  return jsonb_build_object('divergences', (
    select count(*) from public.stock_count_lines where count_id = p_count_id and counted <> system_at_count));
end;
$$;
revoke execute on function public.inventory_count_submit(uuid, uuid) from public, anon;
grant execute on function public.inventory_count_submit(uuid, uuid) to authenticated;

-- Revisão: aprovar aplica (contado − saldo da contagem) em cada linha.
create function public.inventory_count_review(p_tenant_id uuid, p_key text, p_count_id uuid, p_approve boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op uuid;
  v_prev jsonb;
  v_count record;
  v_line record;
  v_delta integer;
  v_available integer;
  v_applied integer := 0;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.manage');
  select o_id, o_previous into v_op, v_prev from private.inventory_begin(p_tenant_id, 'count_review', p_key, null);
  if v_op is null then
    return coalesce(v_prev, '{}'::jsonb) || jsonb_build_object('status', 'duplicate');
  end if;
  select * into v_count from public.stock_counts where id = p_count_id and tenant_id = p_tenant_id for update;
  if v_count.id is null then
    raise exception 'count not found for this store' using errcode = 'P0002';
  end if;
  if v_count.status <> 'submitted' then
    raise exception 'count is not waiting for review' using errcode = 'P0001';
  end if;

  if p_approve then
    for v_line in
      select l.*, i.product_id, i.variant_id from public.stock_count_lines l join public.product_inventory i on i.id = l.inventory_id
      where l.count_id = p_count_id order by l.inventory_id
    loop
      perform 1 from public.product_inventory where id = v_line.inventory_id for update;
      v_delta := v_line.counted - v_line.system_at_count;
      if v_delta <> 0 then
        -- O disponível acompanha, sem ficar negativo (reservas não somem).
        select stock_quantity into v_available from public.product_inventory where id = v_line.inventory_id;
        perform private.inventory_apply_physical(v_line.inventory_id, v_delta, v_count.location_id, greatest(v_delta, -v_available),
          'count_adjustment', v_op, 'Contagem ' || to_char(v_count.created_at at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), false);
        perform set_config('vexo.inventory_internal', 'on', true);
        update public.product_inventory set stock_quantity = greatest(stock_quantity + v_delta, 0) where id = v_line.inventory_id;
        perform set_config('vexo.inventory_internal', 'off', true);
        v_applied := v_applied + 1;
      end if;
      update public.stock_count_lines set applied_delta = v_delta where id = v_line.id;
    end loop;
  end if;

  update public.stock_counts
     set status = case when p_approve then 'approved' else 'rejected' end, reviewed_by = auth.uid(),
         reviewed_by_name = private.purchase_actor_name(), reviewed_at = now()
   where id = p_count_id;
  return private.inventory_finish(v_op, p_tenant_id, case when p_approve then 'STOCK_COUNT_APPROVED' else 'STOCK_COUNT_REJECTED' end, null,
    jsonb_build_object('count_id', p_count_id, 'adjusted_items', v_applied));
end;
$$;
revoke execute on function public.inventory_count_review(uuid, text, uuid, boolean) from public, anon;
grant execute on function public.inventory_count_review(uuid, text, uuid, boolean) to authenticated;

-- Visão geral: físico, reservado e disponível por item (busca opcional).
create function public.inventory_overview(p_tenant_id uuid, p_query text)
returns table (product_id uuid, variant_id uuid, label text, sku text, physical integer, reserved integer, available integer)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_q text := nullif(trim(coalesce(p_query, '')), '');
begin
  perform private.inventory_require(p_tenant_id, 'inventory.view');
  return query
  select i.product_id, i.variant_id,
         p.name || coalesce(' · ' || private.sales_channel_variant_label(i.variant_id), ''),
         coalesce(v.sku, p.sku),
         coalesce((select sum(b.quantity) from public.stock_location_balances b where b.inventory_id = i.id), i.stock_quantity)::integer,
         coalesce((select sum(r.quantity) from public.stock_reservations r where r.inventory_id = i.id and r.status = 'active'), 0)::integer,
         i.stock_quantity
  from public.product_inventory i
  join public.products p on p.id = i.product_id
  left join public.product_variants v on v.id = i.variant_id
  where i.tenant_id = p_tenant_id
    and (v_q is null or p.name ilike '%' || v_q || '%' or coalesce(v.sku, p.sku, '') ilike '%' || v_q || '%')
  order by p.name, 3
  limit 100;
end;
$$;
revoke execute on function public.inventory_overview(uuid, text) from public, anon;
grant execute on function public.inventory_overview(uuid, text) to authenticated;
