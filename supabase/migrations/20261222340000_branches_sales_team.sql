-- JON-194: clientes, equipe comercial, múltiplos caixas e filiais.
--
-- * Filial = unidade de venda ligada a um depósito (stock_locations do
--   JON-187). Venda no balcão de uma filial tira o físico primeiro do
--   depósito dela. Toda loja ganha, sob demanda, a filial "Loja principal"
--   (depósito padrão) e o "Caixa 1".
-- * Caixa (pos_registers) pertence a uma filial; cada caixa tem no máximo
--   uma sessão aberta e fecha sozinho. O antigo "um caixa por loja" vira
--   "um caixa aberto por caixa físico".
-- * Acesso por filial: membro sem filiais atribuídas atua em todas; com
--   atribuição, só nas dele. Dono e admin (branches.manage) sempre em todas.
-- * Orçamento congela o preço; converter duas vezes devolve a mesma venda.
-- * Vendedor e comissão: a comissão nasce com a venda atribuída (taxa
--   vigente na venda) e é ajustada quando o pós-venda da venda é resolvido.
-- * Venda numa filial com retirada em outra: a venda baixa o disponível e
--   reserva o físico (físico = disponível + reservado continua valendo);
--   a transferência leva o físico para a filial de retirada; a retirada com
--   código consome a reserva no depósito dela.

insert into public.permissions (key, group_name, description) values
  ('branches.manage', 'branches', 'Cadastrar filiais e caixas e definir o acesso da equipe por filial'),
  ('branches.view', 'branches', 'Ver vendas, caixas e retiradas por filial'),
  ('quotes.operate', 'quotes', 'Criar orçamentos e convertê-los em venda'),
  ('commissions.view', 'commissions', 'Ver comissões de toda a equipe'),
  ('commissions.manage', 'commissions', 'Definir as taxas de comissão');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'branches.manage'), ('OWNER', 'branches.view'), ('OWNER', 'quotes.operate'), ('OWNER', 'commissions.view'), ('OWNER', 'commissions.manage'),
    ('ADMIN', 'branches.manage'), ('ADMIN', 'branches.view'), ('ADMIN', 'quotes.operate'), ('ADMIN', 'commissions.view'), ('ADMIN', 'commissions.manage'),
    ('MANAGER', 'branches.view'), ('MANAGER', 'quotes.operate'), ('MANAGER', 'commissions.view'),
    ('OPERATOR', 'quotes.operate')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.store_branches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  name text not null check (char_length(trim(name)) between 1 and 80),
  location_id uuid not null unique references public.stock_locations (id),
  is_default boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index store_branches_tenant_name on public.store_branches (tenant_id, lower(name));
create unique index store_branches_tenant_default on public.store_branches (tenant_id) where is_default;

create table public.pos_registers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  branch_id uuid not null references public.store_branches (id),
  name text not null check (char_length(trim(name)) between 1 and 60),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index pos_registers_branch_name on public.pos_registers (branch_id, lower(name));

-- Filiais em que o membro atua. Sem linhas = todas.
create table public.tenant_member_branches (
  tenant_id uuid not null references public.tenants (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  branch_id uuid not null references public.store_branches (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, branch_id)
);
create index tenant_member_branches_tenant on public.tenant_member_branches (tenant_id, user_id);

alter table public.pos_cash_sessions add column register_id uuid references public.pos_registers (id);
drop index public.pos_cash_sessions_one_open_per_tenant;
create unique index pos_cash_sessions_one_open_per_register on public.pos_cash_sessions (register_id) where status = 'open';

alter table public.customers
  add column document text check (document is null or document ~ '^[0-9]{11}$' or document ~ '^[0-9]{14}$'),
  add column notes text check (notes is null or char_length(notes) <= 1000),
  add column created_by uuid references auth.users (id) on delete set null;

alter table public.pos_sales
  add column branch_id uuid references public.store_branches (id),
  add column customer_id uuid references public.customers (id),
  add column salesperson_id uuid references auth.users (id) on delete set null,
  add column salesperson_name text;
create index pos_sales_branch on public.pos_sales (tenant_id, branch_id, created_at desc);
create index pos_sales_customer on public.pos_sales (customer_id) where customer_id is not null;

create table public.sales_quotes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  code text not null,
  branch_id uuid not null references public.store_branches (id),
  customer_id uuid references public.customers (id),
  customer_name text,
  salesperson_id uuid references auth.users (id) on delete set null,
  salesperson_name text,
  status text not null default 'open' check (status in ('open', 'converted', 'cancelled')),
  valid_until date not null,
  total numeric(12, 2) not null check (total > 0),
  note text check (note is null or char_length(note) <= 500),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 120),
  converted_sale_id uuid references public.pos_sales (id),
  converted_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_quotes_code unique (tenant_id, code),
  constraint sales_quotes_key unique (tenant_id, idempotency_key),
  constraint sales_quotes_converted check ((status = 'converted') = (converted_sale_id is not null))
);
create index sales_quotes_tenant on public.sales_quotes (tenant_id, created_at desc);
create index sales_quotes_customer on public.sales_quotes (customer_id) where customer_id is not null;

create table public.sales_quote_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  quote_id uuid not null references public.sales_quotes (id) on delete cascade,
  position integer not null,
  product_id uuid not null references public.products (id),
  variant_id uuid references public.product_variants (id),
  label text not null,
  quantity integer not null check (quantity between 1 and 999),
  unit_price numeric(12, 2) not null check (unit_price >= 0),
  constraint sales_quote_items_position unique (quote_id, position)
);

-- Taxa de comissão versionada: user_id nulo = taxa padrão da loja.
create table public.commission_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  user_id uuid references auth.users (id) on delete cascade,
  rate_bps integer not null check (rate_bps between 0 and 5000),
  valid_from timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index commission_rules_lookup on public.commission_rules (tenant_id, user_id, valid_from desc);

create table public.sales_commissions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  salesperson_id uuid references auth.users (id) on delete set null,
  salesperson_name text,
  pos_sale_id uuid not null references public.pos_sales (id),
  after_sales_case_id uuid references public.after_sales_cases (id),
  kind text not null check (kind in ('sale', 'adjustment')),
  base_cents bigint not null,
  rate_bps integer not null,
  amount_cents bigint not null,
  created_at timestamptz not null default now(),
  constraint sales_commissions_kind check ((kind = 'sale') = (after_sales_case_id is null))
);
create unique index sales_commissions_sale on public.sales_commissions (pos_sale_id) where kind = 'sale';
create unique index sales_commissions_case on public.sales_commissions (after_sales_case_id) where kind = 'adjustment';
create index sales_commissions_tenant on public.sales_commissions (tenant_id, salesperson_id, created_at desc);

create table public.branch_pickups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  code text not null,
  pos_sale_id uuid not null unique references public.pos_sales (id),
  origin_branch_id uuid not null references public.store_branches (id),
  pickup_branch_id uuid not null references public.store_branches (id),
  status text not null check (status in ('awaiting_transfer', 'ready', 'picked_up')),
  pickup_code text not null check (pickup_code ~ '^[0-9]{6}$'),
  customer_name text,
  transferred_at timestamptz,
  picked_up_at timestamptz,
  picked_up_by_name text,
  handed_over_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint branch_pickups_code unique (tenant_id, code),
  constraint branch_pickups_distinct check (origin_branch_id <> pickup_branch_id)
);
create index branch_pickups_tenant on public.branch_pickups (tenant_id, status, created_at desc);

create table public.branch_pickup_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  pickup_id uuid not null references public.branch_pickups (id) on delete cascade,
  inventory_id uuid not null references public.product_inventory (id),
  product_id uuid not null,
  variant_id uuid,
  label text not null,
  quantity integer not null check (quantity > 0),
  reservation_id uuid not null references public.stock_reservations (id)
);

do $$
declare
  t text;
begin
  foreach t in array array['store_branches', 'pos_registers', 'sales_quotes', 'branch_pickups'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function private.set_updated_at()', t);
  end loop;
  foreach t in array array['store_branches', 'pos_registers', 'tenant_member_branches', 'sales_quotes', 'sales_quote_items', 'commission_rules', 'branch_pickups', 'branch_pickup_items'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;
alter table public.sales_commissions enable row level security;
revoke all on public.sales_commissions from anon, authenticated;
grant select on public.sales_commissions to authenticated;

create policy "tenant staff can select" on public.store_branches for select to authenticated
  using (private.is_tenant_member(tenant_id) or private.is_platform_admin());
create policy "tenant staff can select" on public.pos_registers for select to authenticated
  using (private.is_tenant_member(tenant_id) or private.is_platform_admin());
create policy "tenant staff can select" on public.tenant_member_branches for select to authenticated
  using (user_id = auth.uid() or private.has_permission(tenant_id, 'branches.manage') or private.is_platform_admin());
create policy "tenant staff can select" on public.sales_quotes for select to authenticated
  using (private.has_permission(tenant_id, 'quotes.operate') or private.is_platform_admin());
create policy "tenant staff can select" on public.sales_quote_items for select to authenticated
  using (private.has_permission(tenant_id, 'quotes.operate') or private.is_platform_admin());
create policy "tenant staff can select" on public.commission_rules for select to authenticated
  using (private.has_permission(tenant_id, 'commissions.view') or private.is_platform_admin());
-- Vendedor vê só as próprias comissões; gestão vê todas.
create policy "own or managed commissions" on public.sales_commissions for select to authenticated
  using (private.has_permission(tenant_id, 'commissions.view') or (salesperson_id = auth.uid() and private.is_tenant_member(tenant_id)) or private.is_platform_admin());
create policy "tenant staff can select" on public.branch_pickups for select to authenticated
  using (private.has_permission(tenant_id, 'pos.operate') or private.has_permission(tenant_id, 'branches.view') or private.is_platform_admin());
create policy "tenant staff can select" on public.branch_pickup_items for select to authenticated
  using (private.has_permission(tenant_id, 'pos.operate') or private.has_permission(tenant_id, 'branches.view') or private.is_platform_admin());

-- ---------------------------------------------------------------------
-- Filiais, caixas e acesso
-- ---------------------------------------------------------------------

create function private.user_display_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select left(coalesce(nullif(trim(p.full_name), ''), p.email), 200) from public.profiles p where p.id = p_user_id;
$$;
revoke all on function private.user_display_name(uuid) from public;

-- Filial padrão (e o Caixa 1 dela), criada no primeiro uso.
create function private.branch_default(p_tenant_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch uuid;
  v_location uuid;
begin
  select id into v_branch from public.store_branches where tenant_id = p_tenant_id and is_default;
  if v_branch is not null then
    return v_branch;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('branch_default:' || p_tenant_id::text, 0));
  select id into v_branch from public.store_branches where tenant_id = p_tenant_id and is_default;
  if v_branch is not null then
    return v_branch;
  end if;
  v_location := private.inventory_default_location(p_tenant_id);
  insert into public.store_branches (tenant_id, name, location_id, is_default)
  values (p_tenant_id, 'Loja principal', v_location, true)
  returning id into v_branch;
  insert into public.pos_registers (tenant_id, branch_id, name) values (p_tenant_id, v_branch, 'Caixa 1');
  return v_branch;
end;
$$;
revoke all on function private.branch_default(uuid) from public;

create function private.branch_can_access(p_tenant_id uuid, p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.store_branches b where b.id = p_branch_id and b.tenant_id = p_tenant_id and b.is_active)
     and (private.has_permission(p_tenant_id, 'branches.manage')
          or not exists (select 1 from public.tenant_member_branches m where m.tenant_id = p_tenant_id and m.user_id = auth.uid())
          or exists (select 1 from public.tenant_member_branches m where m.user_id = auth.uid() and m.branch_id = p_branch_id));
$$;
revoke all on function private.branch_can_access(uuid, uuid) from public;

create function private.branch_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, p_permission) then
    raise exception 'insufficient permission' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.status = 'active') then
    raise exception 'store is not active' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.branch_require(uuid, text) from public;

-- Sessões abertas antes desta migration: passam para o Caixa 1 da filial padrão.
do $$
declare
  r record;
  v_register uuid;
begin
  for r in select distinct tenant_id from public.pos_cash_sessions loop
    perform private.branch_default(r.tenant_id);
    select pr.id into v_register from public.pos_registers pr join public.store_branches b on b.id = pr.branch_id
     where b.tenant_id = r.tenant_id and b.is_default order by pr.created_at limit 1;
    update public.pos_cash_sessions set register_id = v_register where tenant_id = r.tenant_id and register_id is null;
  end loop;
end;
$$;
update public.pos_sales s set branch_id = pr.branch_id
  from public.pos_cash_sessions c join public.pos_registers pr on pr.id = c.register_id
 where c.id = s.cash_session_id and s.branch_id is null;

create function public.branch_save(p_tenant_id uuid, p_branch_id uuid, p_name text, p_is_active boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_branch_id;
  v_location uuid;
begin
  perform private.branch_require(p_tenant_id, 'branches.manage');
  if nullif(trim(coalesce(p_name, '')), '') is null or char_length(trim(p_name)) > 80 or p_is_active is null then
    raise exception 'invalid branch' using errcode = '22023';
  end if;
  perform private.branch_default(p_tenant_id);
  begin
    if v_id is null then
      -- Cada filial tem o próprio depósito, com o mesmo nome.
      select id into v_location from public.stock_locations where tenant_id = p_tenant_id and lower(name) = lower(trim(p_name));
      if v_location is null then
        insert into public.stock_locations (tenant_id, name) values (p_tenant_id, trim(p_name)) returning id into v_location;
      end if;
      insert into public.store_branches (tenant_id, name, location_id) values (p_tenant_id, trim(p_name), v_location) returning id into v_id;
      insert into public.pos_registers (tenant_id, branch_id, name) values (p_tenant_id, v_id, 'Caixa 1');
    else
      update public.store_branches set name = trim(p_name), is_active = p_is_active where id = v_id and tenant_id = p_tenant_id;
      if not found then
        raise exception 'branch not found' using errcode = 'P0002';
      end if;
      if not p_is_active and exists (select 1 from public.store_branches where id = v_id and is_default) then
        raise exception 'the main branch cannot be deactivated' using errcode = 'P0001';
      end if;
    end if;
  exception when unique_violation then
    raise exception 'a branch with this name already exists' using errcode = 'P0001';
  end;
  perform private.log_audit(p_tenant_id, 'BRANCH_SAVED', 'store_branches', v_id::text, null, jsonb_build_object('name', trim(p_name), 'is_active', p_is_active));
  return v_id;
end;
$$;
revoke execute on function public.branch_save(uuid, uuid, text, boolean) from public, anon;
grant execute on function public.branch_save(uuid, uuid, text, boolean) to authenticated;

create function public.pos_register_save(p_tenant_id uuid, p_register_id uuid, p_branch_id uuid, p_name text, p_is_active boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_register_id;
begin
  perform private.branch_require(p_tenant_id, 'branches.manage');
  if nullif(trim(coalesce(p_name, '')), '') is null or char_length(trim(p_name)) > 60 or p_is_active is null then
    raise exception 'invalid register' using errcode = '22023';
  end if;
  if not exists (select 1 from public.store_branches where id = p_branch_id and tenant_id = p_tenant_id) then
    raise exception 'branch not found' using errcode = 'P0002';
  end if;
  begin
    if v_id is null then
      insert into public.pos_registers (tenant_id, branch_id, name) values (p_tenant_id, p_branch_id, trim(p_name)) returning id into v_id;
    else
      if not p_is_active and exists (select 1 from public.pos_cash_sessions where register_id = v_id and status = 'open') then
        raise exception 'close the register before deactivating it' using errcode = 'P0001';
      end if;
      update public.pos_registers set name = trim(p_name), is_active = p_is_active, branch_id = p_branch_id where id = v_id and tenant_id = p_tenant_id;
      if not found then
        raise exception 'register not found' using errcode = 'P0002';
      end if;
    end if;
  exception when unique_violation then
    raise exception 'a register with this name already exists in this branch' using errcode = 'P0001';
  end;
  perform private.log_audit(p_tenant_id, 'POS_REGISTER_SAVED', 'pos_registers', v_id::text, null, jsonb_build_object('name', trim(p_name), 'branch_id', p_branch_id, 'is_active', p_is_active));
  return v_id;
end;
$$;
revoke execute on function public.pos_register_save(uuid, uuid, uuid, text, boolean) from public, anon;
grant execute on function public.pos_register_save(uuid, uuid, uuid, text, boolean) to authenticated;

-- Filiais em que o membro atua (lista vazia = todas).
create function public.branch_set_member_access(p_tenant_id uuid, p_user_id uuid, p_branch_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.branch_require(p_tenant_id, 'branches.manage');
  if not exists (select 1 from public.tenant_members where tenant_id = p_tenant_id and user_id = p_user_id) then
    raise exception 'member not found' using errcode = 'P0002';
  end if;
  if exists (select 1 from unnest(coalesce(p_branch_ids, '{}')) b(id)
             where not exists (select 1 from public.store_branches s where s.id = b.id and s.tenant_id = p_tenant_id)) then
    raise exception 'branch not found' using errcode = 'P0002';
  end if;
  delete from public.tenant_member_branches where tenant_id = p_tenant_id and user_id = p_user_id;
  insert into public.tenant_member_branches (tenant_id, user_id, branch_id)
  select p_tenant_id, p_user_id, b from unnest(coalesce(p_branch_ids, '{}')) b group by b;
  perform private.log_audit(p_tenant_id, 'BRANCH_ACCESS_SET', 'tenant_member_branches', p_user_id::text, null, jsonb_build_object('branch_ids', to_jsonb(coalesce(p_branch_ids, '{}'))));
  return jsonb_build_object('status', 'saved', 'branches', coalesce(array_length(p_branch_ids, 1), 0));
end;
$$;
revoke execute on function public.branch_set_member_access(uuid, uuid, uuid[]) from public, anon;
grant execute on function public.branch_set_member_access(uuid, uuid, uuid[]) to authenticated;

-- Caixas que o usuário pode operar, com a sessão aberta de cada um.
create function public.pos_my_registers(p_tenant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.branch_require(p_tenant_id, 'pos.operate');
  perform private.branch_default(p_tenant_id);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'register_id', r.id, 'register_name', r.name, 'branch_id', b.id, 'branch_name', b.name,
             'session_id', s.id, 'opened_by_name', s.opened_by_name, 'opened_at', s.opened_at, 'mine', s.opened_by = auth.uid())
             order by b.is_default desc, b.name, r.name)
      from public.pos_registers r
      join public.store_branches b on b.id = r.branch_id
      left join public.pos_cash_sessions s on s.register_id = r.id and s.status = 'open'
     where r.tenant_id = p_tenant_id and r.is_active and b.is_active and private.branch_can_access(p_tenant_id, b.id)), '[]'::jsonb);
end;
$$;
revoke execute on function public.pos_my_registers(uuid) from public, anon;
grant execute on function public.pos_my_registers(uuid) to authenticated;

create function public.pos_open_register_session(p_tenant_id uuid, p_register_id uuid, p_opening_amount numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_register record;
  v_session_id uuid;
begin
  perform private.pos_require_operator(p_tenant_id);
  if p_opening_amount is null or p_opening_amount < 0 or p_opening_amount > 1000000 or p_opening_amount <> round(p_opening_amount, 2) then
    raise exception 'invalid opening amount' using errcode = '22023';
  end if;
  select r.*, b.is_active as branch_active into v_register
    from public.pos_registers r join public.store_branches b on b.id = r.branch_id
   where r.id = p_register_id and r.tenant_id = p_tenant_id;
  if v_register.id is null or not v_register.is_active or not v_register.branch_active then
    raise exception 'register not found for this store' using errcode = 'P0002';
  end if;
  if not private.branch_can_access(p_tenant_id, v_register.branch_id) then
    raise exception 'no access to this branch' using errcode = '42501';
  end if;
  begin
    insert into public.pos_cash_sessions (tenant_id, register_id, opening_amount, opened_by, opened_by_name)
    values (p_tenant_id, p_register_id, p_opening_amount, auth.uid(), private.pos_current_user_name())
    returning id into v_session_id;
  exception when unique_violation then
    raise exception 'this register is already open' using errcode = 'P0001';
  end;
  insert into public.pos_cash_movements (tenant_id, cash_session_id, kind, amount, created_by)
  values (p_tenant_id, v_session_id, 'opening', p_opening_amount, auth.uid());
  perform private.log_audit(p_tenant_id, 'POS_CASH_SESSION_OPENED', 'pos_cash_sessions', v_session_id::text, null,
    jsonb_build_object('opening_amount', p_opening_amount, 'register_id', p_register_id, 'branch_id', v_register.branch_id));
  return v_session_id;
end;
$$;
revoke execute on function public.pos_open_register_session(uuid, uuid, numeric) from public, anon;
grant execute on function public.pos_open_register_session(uuid, uuid, numeric) to authenticated;

-- Compatível com a versão anterior: abre o primeiro caixa da filial padrão.
create or replace function public.pos_open_cash_session(p_tenant_id uuid, p_opening_amount numeric)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_register uuid;
  v_branch uuid;
begin
  perform private.pos_require_operator(p_tenant_id);
  -- Em comando separado: o caixa criado agora precisa estar visível na busca.
  v_branch := private.branch_default(p_tenant_id);
  select r.id into v_register from public.pos_registers r
   where r.branch_id = v_branch and r.is_active order by r.created_at limit 1;
  return public.pos_open_register_session(p_tenant_id, v_register, p_opening_amount);
exception when sqlstate 'P0001' then
  if sqlerrm = 'this register is already open' then
    raise exception 'a cash session is already open for this store' using errcode = 'P0001';
  end if;
  raise;
end;
$$;
comment on function public.pos_open_cash_session(uuid, numeric) is
  'PDV — abre o primeiro caixa da filial principal (compatibilidade). Para escolher o caixa, use pos_open_register_session.';

-- Venda do PDV herda a filial do caixa.
create function private.pos_sale_branch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.branch_id is null then
    select r.branch_id into new.branch_id from public.pos_cash_sessions s join public.pos_registers r on r.id = s.register_id where s.id = new.cash_session_id;
  end if;
  return new;
end;
$$;
revoke all on function private.pos_sale_branch() from public;
create trigger pos_sale_branch before insert on public.pos_sales for each row execute function private.pos_sale_branch();

-- Sessão do operador atual: a que ele abriu; senão a única aberta da loja.
create function private.pos_operator_session(p_tenant_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select s.id from public.pos_cash_sessions s where s.tenant_id = p_tenant_id and s.status = 'open' and s.opened_by = auth.uid() order by s.opened_at desc limit 1),
    (select min(s.id::text)::uuid from public.pos_cash_sessions s where s.tenant_id = p_tenant_id and s.status = 'open'
      having count(*) = 1));
$$;
revoke all on function private.pos_operator_session(uuid) from public;

-- O pós-venda (JON-188) procurava "o" caixa aberto da loja; com vários caixas
-- passa a usar o do operador. Troca pontual no corpo das funções, conferida.
do $$
declare
  v_def text;
  v_new text;
  v_fn text;
  v_from text;
  v_to text;
  v_patches text[][] := array[
    array['private.after_sales_event(uuid, text, text, jsonb)',
          '(select id from public.pos_cash_sessions where tenant_id = v_tenant and status = ''open'')',
          'private.pos_operator_session(v_tenant)'],
    array['public.after_sales_open_case(uuid, text, uuid, text, text, text, jsonb, jsonb)',
          '(select id from public.pos_cash_sessions where tenant_id = p_tenant_id and status = ''open'')',
          'private.pos_operator_session(p_tenant_id)'],
    array['public.after_sales_settle(uuid, uuid, text, text)',
          'select id into v_session from public.pos_cash_sessions where tenant_id = p_tenant_id and status = ''open'' for update;',
          'select id into v_session from public.pos_cash_sessions where id = private.pos_operator_session(p_tenant_id) for update;']
  ];
begin
  for i in 1 .. array_length(v_patches, 1) loop
    v_fn := v_patches[i][1];
    v_from := v_patches[i][2];
    v_to := v_patches[i][3];
    v_def := pg_get_functiondef(v_fn::regprocedure);
    if position(v_from in v_def) = 0 then
      raise exception 'patch target not found in %', v_fn;
    end if;
    v_new := replace(v_def, v_from, v_to);
    execute v_new;
  end loop;
end;
$$;

-- Mudança externa no disponível: com filial informada na transação
-- (vexo.inventory_location), a saída tira primeiro do depósito dela; com
-- vexo.inventory_hold, a venda baixa só o disponível e o físico fica
-- reservado (retirada em outra filial).
create or replace function private.inventory_external_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delta integer;
  v_reason text;
  v_location uuid;
  v_here integer;
  v_take integer;
begin
  if coalesce(current_setting('vexo.inventory_internal', true), '') = 'on' then
    return null;
  end if;
  if tg_op = 'INSERT' then
    perform private.inventory_ensure_balances(new.id, new.stock_quantity);
    return null;
  end if;
  v_delta := new.stock_quantity - old.stock_quantity;
  if v_delta = 0 then
    return null;
  end if;
  v_reason := coalesce(nullif(current_setting('vexo.inventory_reason', true), ''), 'external');
  perform private.inventory_ensure_balances(new.id, old.stock_quantity);
  if v_delta < 0 and coalesce(current_setting('vexo.inventory_hold', true), '') = 'on' then
    -- O físico fica: a venda vira reserva até a retirada.
    insert into public.inventory_movements (tenant_id, inventory_id, product_id, variant_id, delta, available_delta, balance_after, reason, note, actor_id)
    values (new.tenant_id, new.id, new.product_id, new.variant_id, 0, v_delta, new.stock_quantity, v_reason, 'Venda para retirada em outra filial', auth.uid());
    return null;
  end if;
  v_location := nullif(current_setting('vexo.inventory_location', true), '')::uuid;
  if v_delta < 0 and v_location is not null then
    select quantity into v_here from public.stock_location_balances where inventory_id = new.id and location_id = v_location;
    v_take := least(coalesce(v_here, 0), -v_delta);
    if v_take > 0 then
      perform private.inventory_apply_physical(new.id, -v_take, v_location, v_delta, v_reason, null, null, true, true);
    end if;
    if v_take < -v_delta then
      perform private.inventory_apply_physical(new.id, v_delta + v_take, null, case when v_take > 0 then 0 else v_delta end, v_reason, null, null, false, true);
    end if;
    return null;
  end if;
  perform private.inventory_apply_physical(new.id, v_delta, null, v_delta, v_reason, null, null, false, v_reason not like 'purchase_%');
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- Clientes
-- ---------------------------------------------------------------------

-- Cadastro e edição exigem customers.update; o balcão (pos.operate ou
-- quotes.operate) pode cadastrar cliente novo, não editar.
create function public.customer_save(p_tenant_id uuid, p_customer_id uuid, p_name text, p_email text, p_phone text, p_document text, p_notes text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid := p_customer_id;
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_phone text := nullif(trim(coalesce(p_phone, '')), '');
  v_doc text := nullif(regexp_replace(coalesce(p_document, ''), '\D', '', 'g'), '');
begin
  if auth.uid() is null then
    raise exception 'insufficient permission' using errcode = '42501';
  end if;
  if not (private.has_permission(p_tenant_id, 'customers.update')
          or (v_id is null and (private.has_permission(p_tenant_id, 'pos.operate') or private.has_permission(p_tenant_id, 'quotes.operate')))) then
    raise exception 'insufficient permission' using errcode = '42501';
  end if;
  if nullif(trim(coalesce(p_name, '')), '') is null or char_length(trim(p_name)) > 200
     or (v_email is not null and (char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'))
     or (v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$')
     or (v_doc is not null and char_length(v_doc) not in (11, 14))
     or char_length(coalesce(p_notes, '')) > 1000 then
    raise exception 'invalid customer' using errcode = '22023';
  end if;
  begin
    if v_id is null then
      insert into public.customers (tenant_id, name, email, phone, document, notes, created_by)
      values (p_tenant_id, trim(p_name), v_email, v_phone, v_doc, nullif(trim(coalesce(p_notes, '')), ''), auth.uid())
      returning id into v_id;
    else
      update public.customers set name = trim(p_name), email = v_email, phone = v_phone, document = v_doc, notes = nullif(trim(coalesce(p_notes, '')), '')
       where id = v_id and tenant_id = p_tenant_id;
      if not found then
        raise exception 'customer not found' using errcode = 'P0002';
      end if;
    end if;
  exception when unique_violation then
    raise exception 'a customer with this e-mail or phone already exists' using errcode = 'P0001';
  end;
  perform private.log_audit(p_tenant_id, case when p_customer_id is null then 'CUSTOMER_CREATED' else 'CUSTOMER_UPDATED' end, 'customers', v_id::text, null,
    jsonb_build_object('name', trim(p_name)));
  return v_id;
end;
$$;
revoke execute on function public.customer_save(uuid, uuid, text, text, text, text, text) from public, anon;
grant execute on function public.customer_save(uuid, uuid, text, text, text, text, text) to authenticated;

create function public.customer_history(p_tenant_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_c public.customers;
begin
  perform private.branch_require(p_tenant_id, 'customers.view');
  select * into v_c from public.customers where id = p_customer_id and tenant_id = p_tenant_id;
  if v_c.id is null then
    raise exception 'customer not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'customer', to_jsonb(v_c) - 'tenant_id' - 'created_by',
    'events', coalesce((
      select jsonb_agg(e order by e.at desc) from (
        select 'site_order' as kind, o.order_number as reference, o.created_at as at, o.total as total, o.status as status, null::text as branch
          from public.orders o where o.tenant_id = p_tenant_id and o.customer_id = p_customer_id
        union all
        select 'pos_sale', s.sale_number, s.created_at, s.total, s.status, b.name
          from public.pos_sales s left join public.store_branches b on b.id = s.branch_id
         where s.tenant_id = p_tenant_id and s.customer_id = p_customer_id
        union all
        select 'quote', q.code, q.created_at, q.total, q.status, b.name
          from public.sales_quotes q join public.store_branches b on b.id = q.branch_id
         where q.tenant_id = p_tenant_id and q.customer_id = p_customer_id
        order by 3 desc limit 200) e), '[]'::jsonb),
    'totals', jsonb_build_object(
      'pos_sales', (select count(*) from public.pos_sales where tenant_id = p_tenant_id and customer_id = p_customer_id),
      'pos_total', (select coalesce(sum(total), 0) from public.pos_sales where tenant_id = p_tenant_id and customer_id = p_customer_id),
      'site_orders', (select count(*) from public.orders where tenant_id = p_tenant_id and customer_id = p_customer_id and payment_status = 'APPROVED'),
      'open_quotes', (select count(*) from public.sales_quotes where tenant_id = p_tenant_id and customer_id = p_customer_id and status = 'open')));
end;
$$;
revoke execute on function public.customer_history(uuid, uuid) from public, anon;
grant execute on function public.customer_history(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Comissão
-- ---------------------------------------------------------------------

create function public.commission_save_rule(p_tenant_id uuid, p_user_id uuid, p_rate_bps integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.branch_require(p_tenant_id, 'commissions.manage');
  if p_rate_bps is null or p_rate_bps not between 0 and 5000 then
    raise exception 'invalid commission rate' using errcode = '22023';
  end if;
  if p_user_id is not null and not exists (select 1 from public.tenant_members where tenant_id = p_tenant_id and user_id = p_user_id) then
    raise exception 'member not found' using errcode = 'P0002';
  end if;
  insert into public.commission_rules (tenant_id, user_id, rate_bps, created_by) values (p_tenant_id, p_user_id, p_rate_bps, auth.uid()) returning id into v_id;
  perform private.log_audit(p_tenant_id, 'COMMISSION_RULE_SAVED', 'commission_rules', v_id::text, null, jsonb_build_object('user_id', p_user_id, 'rate_bps', p_rate_bps));
  return v_id;
end;
$$;
revoke execute on function public.commission_save_rule(uuid, uuid, integer) from public, anon;
grant execute on function public.commission_save_rule(uuid, uuid, integer) to authenticated;

create function private.commission_rate(p_tenant_id uuid, p_user_id uuid, p_at timestamptz)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select rate_bps from public.commission_rules where tenant_id = p_tenant_id and user_id = p_user_id and valid_from <= p_at order by valid_from desc limit 1),
    (select rate_bps from public.commission_rules where tenant_id = p_tenant_id and user_id is null and valid_from <= p_at order by valid_from desc limit 1),
    0);
$$;
revoke all on function private.commission_rate(uuid, uuid, timestamptz) from public;

create function private.commission_for_sale(p_sale_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale public.pos_sales;
  v_rate integer;
  v_base bigint;
begin
  select * into v_sale from public.pos_sales where id = p_sale_id;
  if v_sale.salesperson_id is null or exists (select 1 from public.sales_commissions where pos_sale_id = p_sale_id and kind = 'sale') then
    return;
  end if;
  v_rate := private.commission_rate(v_sale.tenant_id, v_sale.salesperson_id, v_sale.created_at);
  v_base := round(v_sale.total * 100)::bigint;
  insert into public.sales_commissions (tenant_id, salesperson_id, salesperson_name, pos_sale_id, kind, base_cents, rate_bps, amount_cents)
  values (v_sale.tenant_id, v_sale.salesperson_id, v_sale.salesperson_name, p_sale_id, 'sale', v_base, v_rate, round(v_base::numeric * v_rate / 10000)::bigint)
  on conflict do nothing;
end;
$$;
revoke all on function private.commission_for_sale(uuid) from public;

-- Pós-venda resolvido: a comissão acompanha a diferença do caso (devolução
-- tira, troca por item mais caro soma), com a taxa da venda original.
create function private.commission_on_after_sales()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_case public.after_sales_cases;
  v_sale_commission public.sales_commissions;
  v_base bigint;
begin
  select * into v_case from public.after_sales_cases where id = new.id;
  if v_case.status <> 'resolved' then
    return null;
  end if;
  select * into v_sale_commission from public.sales_commissions where pos_sale_id = v_case.pos_sale_id and kind = 'sale';
  if v_sale_commission.id is null or v_case.difference = 0 then
    return null;
  end if;
  v_base := round(v_case.difference * 100)::bigint;
  insert into public.sales_commissions (tenant_id, salesperson_id, salesperson_name, pos_sale_id, after_sales_case_id, kind, base_cents, rate_bps, amount_cents)
  values (v_case.tenant_id, v_sale_commission.salesperson_id, v_sale_commission.salesperson_name, v_case.pos_sale_id, v_case.id, 'adjustment',
          v_base, v_sale_commission.rate_bps, round(v_base::numeric * v_sale_commission.rate_bps / 10000)::bigint)
  on conflict do nothing;
  return null;
end;
$$;
revoke all on function private.commission_on_after_sales() from public;
create constraint trigger commission_on_after_sales after update of status on public.after_sales_cases
  deferrable initially deferred for each row execute function private.commission_on_after_sales();

-- Extrato: gestão vê todos; quem só vende vê só o próprio.
create function public.commission_statement(p_tenant_id uuid, p_from date, p_to date, p_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := p_user_id;
  v_from timestamptz;
  v_to timestamptz;
begin
  if auth.uid() is null or not private.is_tenant_member(p_tenant_id) then
    raise exception 'insufficient permission' using errcode = '42501';
  end if;
  if not private.has_permission(p_tenant_id, 'commissions.view') then
    if not private.has_permission(p_tenant_id, 'pos.operate') then
      raise exception 'insufficient permission' using errcode = '42501';
    end if;
    v_user := auth.uid();
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'invalid period' using errcode = '22023';
  end if;
  v_from := p_from::timestamp at time zone 'America/Sao_Paulo';
  v_to := (p_to + 1)::timestamp at time zone 'America/Sao_Paulo';
  return jsonb_build_object(
    'scope', case when v_user is not null and v_user = auth.uid() and not private.has_permission(p_tenant_id, 'commissions.view') then 'own' else 'all' end,
    'by_salesperson', coalesce((
      select jsonb_agg(x order by x.amount_cents desc) from (
        select c.salesperson_id, max(c.salesperson_name) as salesperson_name,
               count(*) filter (where c.kind = 'sale')::int as sales,
               sum(c.base_cents) filter (where c.kind = 'sale')::bigint as sold_cents,
               coalesce(sum(c.amount_cents) filter (where c.kind = 'adjustment'), 0)::bigint as adjustments_cents,
               sum(c.amount_cents)::bigint as amount_cents
          from public.sales_commissions c
         where c.tenant_id = p_tenant_id and c.created_at >= v_from and c.created_at < v_to and (v_user is null or c.salesperson_id = v_user)
         group by c.salesperson_id) x), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'salesperson_name', c.salesperson_name, 'sale_number', s.sale_number,
               'protocol', ac.protocol, 'base_cents', c.base_cents, 'rate_bps', c.rate_bps, 'amount_cents', c.amount_cents, 'created_at', c.created_at)
               order by c.created_at desc)
        from (select * from public.sales_commissions c
               where c.tenant_id = p_tenant_id and c.created_at >= v_from and c.created_at < v_to and (v_user is null or c.salesperson_id = v_user)
               order by c.created_at desc limit 300) c
        join public.pos_sales s on s.id = c.pos_sale_id
        left join public.after_sales_cases ac on ac.id = c.after_sales_case_id), '[]'::jsonb));
end;
$$;
revoke execute on function public.commission_statement(uuid, date, date, uuid) from public, anon;
grant execute on function public.commission_statement(uuid, date, date, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Venda atribuída (cliente, vendedor, retirada em outra filial)
-- ---------------------------------------------------------------------

create function private.pos_check_attribution(p_tenant_id uuid, p_customer_id uuid, p_salesperson_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_customer_id is not null and not exists (select 1 from public.customers where id = p_customer_id and tenant_id = p_tenant_id and status = 'active') then
    raise exception 'customer not found for this store' using errcode = 'P0002';
  end if;
  if p_salesperson_id is not null and not exists (
       select 1 from public.tenant_members m join public.roles r on r.id = m.role_id
        join public.role_permissions rp on rp.role_id = r.id join public.permissions p on p.id = rp.permission_id
        where m.tenant_id = p_tenant_id and m.user_id = p_salesperson_id and m.status = 'active' and p.key = 'pos.operate') then
    raise exception 'salesperson is not a member who sells in this store' using errcode = 'P0002';
  end if;
end;
$$;
revoke all on function private.pos_check_attribution(uuid, uuid, uuid) from public;

create function public.pos_finalize_sale_ext(
  p_tenant_id uuid, p_cash_session_id uuid, p_idempotency_key uuid, p_items jsonb, p_payment_method text,
  p_received_amount numeric, p_expected_total numeric, p_customer_id uuid, p_salesperson_id uuid, p_pickup_branch_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch record;
  v_pickup_branch uuid;
  v_result jsonb;
  v_sale public.pos_sales;
  v_pickup uuid;
  v_number integer;
  v_status text := 'ready';
  r record;
  v_reservation uuid;
  v_op uuid;
begin
  perform private.pos_require_operator(p_tenant_id);
  select b.* into v_branch
    from public.pos_cash_sessions s join public.pos_registers pr on pr.id = s.register_id join public.store_branches b on b.id = pr.branch_id
   where s.id = p_cash_session_id and s.tenant_id = p_tenant_id;
  if v_branch.id is null then
    raise exception 'cash session not found for this store' using errcode = 'P0002';
  end if;
  if not private.branch_can_access(p_tenant_id, v_branch.id) then
    raise exception 'no access to this branch' using errcode = '42501';
  end if;
  perform private.pos_check_attribution(p_tenant_id, p_customer_id, p_salesperson_id);
  if p_pickup_branch_id is not null and p_pickup_branch_id <> v_branch.id then
    if not exists (select 1 from public.store_branches where id = p_pickup_branch_id and tenant_id = p_tenant_id and is_active) then
      raise exception 'pickup branch not found' using errcode = 'P0002';
    end if;
    v_pickup_branch := p_pickup_branch_id;
  end if;

  perform set_config('vexo.inventory_location', v_branch.location_id::text, true);
  perform set_config('vexo.inventory_hold', case when v_pickup_branch is not null then 'on' else '' end, true);
  v_result := public.pos_finalize_sale(p_tenant_id, p_cash_session_id, p_idempotency_key, p_items, p_payment_method, p_received_amount, p_expected_total);
  perform set_config('vexo.inventory_location', '', true);
  perform set_config('vexo.inventory_hold', '', true);

  select * into v_sale from public.pos_sales where id = (v_result ->> 'saleId')::uuid;
  if coalesce((v_result ->> 'replayed')::boolean, false) then
    return v_result || jsonb_build_object('pickupCode', (select pickup_code from public.branch_pickups where pos_sale_id = v_sale.id));
  end if;

  update public.pos_sales
     set customer_id = p_customer_id,
         salesperson_id = p_salesperson_id,
         salesperson_name = private.user_display_name(p_salesperson_id)
   where id = v_sale.id;
  perform private.commission_for_sale(v_sale.id);

  if v_pickup_branch is not null then
    perform pg_advisory_xact_lock(hashtextextended('branch_pickup:' || p_tenant_id::text, 0));
    v_number := coalesce((select max(substring(code from 5)::integer) from public.branch_pickups where tenant_id = p_tenant_id), 0) + 1;
    insert into public.branch_pickups (tenant_id, code, pos_sale_id, origin_branch_id, pickup_branch_id, status, pickup_code, customer_name)
    values (p_tenant_id, 'RET-' || lpad(v_number::text, 6, '0'), v_sale.id, v_branch.id, v_pickup_branch, 'ready',
            lpad((floor(random() * 1000000))::int::text, 6, '0'), (select name from public.customers where id = p_customer_id))
    returning id into v_pickup;
    -- O físico continua no estoque, reservado para esta retirada.
    insert into public.inventory_operations (tenant_id, kind, idempotency_key, note, created_by, created_by_name)
    values (p_tenant_id, 'reservation', 'pickup:' || v_pickup::text, 'Retirada em outra filial ' || v_sale.sale_number, auth.uid(), private.pos_current_user_name())
    returning id into v_op;
    for r in
      select i.product_id, i.variant_id, i.quantity, i.product_name || coalesce(' · ' || nullif(i.variant_label, ''), '') as label, inv.id as inventory_id
        from public.pos_sale_items i
        join public.product_inventory inv on inv.product_id = i.product_id and inv.variant_id is not distinct from i.variant_id
       where i.sale_id = v_sale.id and i.stock_tracked
    loop
      insert into public.stock_reservations (tenant_id, inventory_id, quantity, reason, reference, operation_id, created_by)
      values (p_tenant_id, r.inventory_id, r.quantity, 'Retirada em outra filial', v_sale.sale_number, v_op, auth.uid())
      returning id into v_reservation;
      insert into public.branch_pickup_items (tenant_id, pickup_id, inventory_id, product_id, variant_id, label, quantity, reservation_id)
      values (p_tenant_id, v_pickup, r.inventory_id, r.product_id, r.variant_id, r.label, r.quantity, v_reservation);
      if coalesce((select quantity from public.stock_location_balances where inventory_id = r.inventory_id
                    and location_id = (select location_id from public.store_branches where id = v_pickup_branch)), 0) < r.quantity then
        v_status := 'awaiting_transfer';
      end if;
    end loop;
    update public.branch_pickups set status = v_status where id = v_pickup;
    perform private.log_audit(p_tenant_id, 'BRANCH_PICKUP_CREATED', 'branch_pickups', v_pickup::text, null,
      jsonb_build_object('sale', v_sale.sale_number, 'origin', v_branch.id, 'pickup', v_pickup_branch, 'status', v_status));
  end if;

  return v_result || jsonb_build_object('pickupCode', (select pickup_code from public.branch_pickups where id = v_pickup),
                                        'pickupStatus', v_status, 'branchId', v_branch.id);
end;
$$;
revoke execute on function public.pos_finalize_sale_ext(uuid, uuid, uuid, jsonb, text, numeric, numeric, uuid, uuid, uuid) from public, anon;
grant execute on function public.pos_finalize_sale_ext(uuid, uuid, uuid, jsonb, text, numeric, numeric, uuid, uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Retirada em outra filial
-- ---------------------------------------------------------------------

-- Leva o físico reservado do depósito de origem para o da retirada.
create function public.branch_pickup_transfer(p_tenant_id uuid, p_pickup_id uuid, p_key text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p record;
  v_op uuid;
  v_prev jsonb;
  v_to uuid;
  v_need integer;
  v_from record;
  v_take integer;
  r record;
begin
  perform private.pos_require_operator(p_tenant_id);
  select * into v_p from public.branch_pickups where id = p_pickup_id and tenant_id = p_tenant_id for update;
  if v_p.id is null then
    raise exception 'pickup not found' using errcode = 'P0002';
  end if;
  if not (private.has_permission(p_tenant_id, 'inventory.manage') or private.branch_can_access(p_tenant_id, v_p.origin_branch_id)) then
    raise exception 'no access to the origin branch' using errcode = '42501';
  end if;
  if v_p.status <> 'awaiting_transfer' then
    return jsonb_build_object('status', 'duplicate', 'pickup_status', v_p.status);
  end if;
  select o_id, o_previous into v_op, v_prev from private.inventory_begin(p_tenant_id, 'transfer', p_key, 'Retirada ' || v_p.code);
  if v_op is null then
    return coalesce(v_prev, '{}'::jsonb) || jsonb_build_object('status', 'duplicate');
  end if;
  v_to := (select location_id from public.store_branches where id = v_p.pickup_branch_id);
  for r in select * from public.branch_pickup_items where pickup_id = p_pickup_id order by inventory_id loop
    perform 1 from public.product_inventory where id = r.inventory_id for update;
    v_need := r.quantity - coalesce((select quantity from public.stock_location_balances where inventory_id = r.inventory_id and location_id = v_to), 0);
    -- Origem primeiro; faltando lá, os demais depósitos (nunca o de destino).
    for v_from in
      select b.location_id, b.quantity from public.stock_location_balances b
       where b.inventory_id = r.inventory_id and b.location_id <> v_to and b.quantity > 0
       order by (b.location_id = (select location_id from public.store_branches where id = v_p.origin_branch_id)) desc, b.quantity desc
    loop
      exit when v_need <= 0;
      v_take := least(v_need, v_from.quantity);
      perform private.inventory_apply_physical(r.inventory_id, -v_take, v_from.location_id, 0, 'transfer_out', v_op, 'Retirada ' || v_p.code, true);
      perform private.inventory_apply_physical(r.inventory_id, v_take, v_to, 0, 'transfer_in', v_op, 'Retirada ' || v_p.code, true);
      v_need := v_need - v_take;
    end loop;
    if v_need > 0 then
      raise exception 'not enough physical stock to transfer' using errcode = 'P0001';
    end if;
  end loop;
  update public.branch_pickups set status = 'ready', transferred_at = now() where id = p_pickup_id;
  return private.inventory_finish(v_op, p_tenant_id, 'BRANCH_PICKUP_TRANSFERRED', null, jsonb_build_object('pickup_id', p_pickup_id, 'pickup_status', 'ready'));
end;
$$;
revoke execute on function public.branch_pickup_transfer(uuid, uuid, text) from public, anon;
grant execute on function public.branch_pickup_transfer(uuid, uuid, text) to authenticated;

-- Entrega na filial de retirada, com o código do cliente.
create function public.branch_pickup_confirm(p_tenant_id uuid, p_pickup_id uuid, p_code text, p_picked_by text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_p record;
  v_loc uuid;
  r record;
begin
  perform private.pos_require_operator(p_tenant_id);
  select * into v_p from public.branch_pickups where id = p_pickup_id and tenant_id = p_tenant_id for update;
  if v_p.id is null then
    raise exception 'pickup not found' using errcode = 'P0002';
  end if;
  if not private.branch_can_access(p_tenant_id, v_p.pickup_branch_id) then
    raise exception 'no access to the pickup branch' using errcode = '42501';
  end if;
  if v_p.status = 'picked_up' then
    return jsonb_build_object('status', 'duplicate', 'picked_up_at', v_p.picked_up_at, 'picked_up_by_name', v_p.picked_up_by_name);
  end if;
  if v_p.status <> 'ready' then
    raise exception 'pickup is waiting for the transfer' using errcode = 'P0001';
  end if;
  if p_code is distinct from v_p.pickup_code then
    raise exception 'wrong pickup code' using errcode = 'P0001';
  end if;
  if nullif(trim(coalesce(p_picked_by, '')), '') is null or char_length(trim(p_picked_by)) > 120 then
    raise exception 'tell who picked up' using errcode = '22023';
  end if;
  v_loc := (select location_id from public.store_branches where id = v_p.pickup_branch_id);
  for r in select i.*, s.status as res_status from public.branch_pickup_items i join public.stock_reservations s on s.id = i.reservation_id
            where i.pickup_id = p_pickup_id order by i.inventory_id loop
    perform 1 from public.product_inventory where id = r.inventory_id for update;
    update public.stock_reservations set status = 'consumed', closed_at = now() where id = r.reservation_id and status = 'active';
    perform private.inventory_apply_physical(r.inventory_id, -r.quantity, v_loc, 0, 'reservation_consumed', null, 'Retirada ' || v_p.code, true);
  end loop;
  update public.branch_pickups set status = 'picked_up', picked_up_at = now(), picked_up_by_name = trim(p_picked_by), handed_over_by = auth.uid() where id = p_pickup_id;
  perform private.log_audit(p_tenant_id, 'BRANCH_PICKUP_DELIVERED', 'branch_pickups', p_pickup_id::text, null, jsonb_build_object('code', v_p.code));
  return jsonb_build_object('status', 'applied');
end;
$$;
revoke execute on function public.branch_pickup_confirm(uuid, uuid, text, text) from public, anon;
grant execute on function public.branch_pickup_confirm(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- Orçamentos
-- ---------------------------------------------------------------------

create function private.quote_price(p_tenant_id uuid, p_product_id uuid, p_variant_id uuid, out o_price numeric, out o_label text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_p record;
  v_v record;
begin
  select * into v_p from public.products where id = p_product_id and tenant_id = p_tenant_id and status = 'active';
  if v_p.id is null then
    raise exception 'product is not available for this store' using errcode = 'P0001';
  end if;
  if p_variant_id is null then
    if exists (select 1 from public.product_variants where product_id = p_product_id) then
      raise exception 'this product requires selecting a variant' using errcode = 'P0001';
    end if;
    o_price := coalesce(v_p.promotional_price, v_p.price);
    o_label := v_p.name;
    return;
  end if;
  select * into v_v from public.product_variants where id = p_variant_id and product_id = p_product_id and is_active;
  if v_v.id is null then
    raise exception 'the selected option is no longer available' using errcode = 'P0001';
  end if;
  o_price := coalesce(v_v.promotional_price, v_v.price);
  o_label := v_p.name || coalesce(' · ' || (
    select string_agg(pov.value, ' / ' order by po.position) from public.product_variant_options pvo
      join public.product_option_values pov on pov.id = pvo.product_option_value_id
      join public.product_options po on po.id = pov.product_option_id where pvo.variant_id = p_variant_id), '');
end;
$$;
revoke all on function private.quote_price(uuid, uuid, uuid) from public;

create function public.quote_save(
  p_tenant_id uuid, p_key text, p_branch_id uuid, p_customer_id uuid, p_salesperson_id uuid, p_items jsonb, p_valid_days integer, p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing uuid;
  v_quote uuid;
  v_number integer;
  v_total numeric(12, 2) := 0;
  v_pos integer := 0;
  r record;
  v_price numeric;
  v_label text;
begin
  perform private.branch_require(p_tenant_id, 'quotes.operate');
  if p_key is null or char_length(p_key) not between 8 and 120 then
    raise exception 'invalid idempotency key' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('quote:' || p_tenant_id::text, 0));
  select id into v_existing from public.sales_quotes where tenant_id = p_tenant_id and idempotency_key = p_key;
  if v_existing is not null then
    return jsonb_build_object('status', 'duplicate', 'quote_id', v_existing, 'code', (select code from public.sales_quotes where id = v_existing));
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 or coalesce(p_valid_days, 0) not between 1 and 90
     or char_length(coalesce(p_note, '')) > 500 then
    raise exception 'invalid quote' using errcode = '22023';
  end if;
  if not private.branch_can_access(p_tenant_id, p_branch_id) then
    raise exception 'no access to this branch' using errcode = '42501';
  end if;
  perform private.pos_check_attribution(p_tenant_id, p_customer_id, p_salesperson_id);
  v_number := coalesce((select max(substring(code from 5)::integer) from public.sales_quotes where tenant_id = p_tenant_id), 0) + 1;
  insert into public.sales_quotes (tenant_id, code, branch_id, customer_id, customer_name, salesperson_id, salesperson_name, valid_until, total, note,
                                   idempotency_key, created_by, created_by_name)
  values (p_tenant_id, 'ORC-' || lpad(v_number::text, 6, '0'), p_branch_id, p_customer_id, (select name from public.customers where id = p_customer_id),
          p_salesperson_id, private.user_display_name(p_salesperson_id), private.finance_today() + p_valid_days, 0.01, nullif(trim(coalesce(p_note, '')), ''),
          p_key, auth.uid(), private.pos_current_user_name())
  returning id into v_quote;
  for r in
    select (e ->> 'product_id')::uuid as product_id, nullif(e ->> 'variant_id', '')::uuid as variant_id, sum((e ->> 'quantity')::int)::int as quantity
      from jsonb_array_elements(p_items) e group by 1, 2 order by 1, 2
  loop
    if r.quantity is null or r.quantity not between 1 and 999 then
      raise exception 'invalid quote item' using errcode = '22023';
    end if;
    select o_price, o_label into v_price, v_label from private.quote_price(p_tenant_id, r.product_id, r.variant_id);
    v_pos := v_pos + 1;
    insert into public.sales_quote_items (tenant_id, quote_id, position, product_id, variant_id, label, quantity, unit_price)
    values (p_tenant_id, v_quote, v_pos, r.product_id, r.variant_id, v_label, r.quantity, v_price);
    v_total := v_total + v_price * r.quantity;
  end loop;
  update public.sales_quotes set total = v_total where id = v_quote;
  perform private.log_audit(p_tenant_id, 'QUOTE_CREATED', 'sales_quotes', v_quote::text, null, jsonb_build_object('total', v_total, 'items', v_pos));
  return jsonb_build_object('status', 'applied', 'quote_id', v_quote, 'code', (select code from public.sales_quotes where id = v_quote), 'total', v_total);
end;
$$;
revoke execute on function public.quote_save(uuid, text, uuid, uuid, uuid, jsonb, integer, text) from public, anon;
grant execute on function public.quote_save(uuid, text, uuid, uuid, uuid, jsonb, integer, text) to authenticated;

create function public.quote_cancel(p_tenant_id uuid, p_quote_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q public.sales_quotes;
begin
  perform private.branch_require(p_tenant_id, 'quotes.operate');
  select * into v_q from public.sales_quotes where id = p_quote_id and tenant_id = p_tenant_id for update;
  if v_q.id is null then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  if v_q.status = 'cancelled' then
    return jsonb_build_object('status', 'duplicate');
  end if;
  if v_q.status = 'converted' then
    raise exception 'quote already converted' using errcode = 'P0001';
  end if;
  update public.sales_quotes set status = 'cancelled' where id = p_quote_id;
  perform private.log_audit(p_tenant_id, 'QUOTE_CANCELLED', 'sales_quotes', p_quote_id::text, null, null);
  return jsonb_build_object('status', 'applied');
end;
$$;
revoke execute on function public.quote_cancel(uuid, uuid) from public, anon;
grant execute on function public.quote_cancel(uuid, uuid) to authenticated;

-- Converte em venda do PDV com o preço do orçamento. Idempotente: a chave
-- da venda é o próprio orçamento, e converter de novo devolve a mesma venda.
create function public.quote_convert(
  p_tenant_id uuid, p_quote_id uuid, p_cash_session_id uuid, p_payment_method text, p_received_amount numeric, p_pickup_branch_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_q public.sales_quotes;
  v_items jsonb;
  v_now_total numeric(12, 2);
  v_result jsonb;
begin
  perform private.branch_require(p_tenant_id, 'quotes.operate');
  select * into v_q from public.sales_quotes where id = p_quote_id and tenant_id = p_tenant_id for update;
  if v_q.id is null then
    raise exception 'quote not found' using errcode = 'P0002';
  end if;
  if v_q.status = 'converted' then
    return jsonb_build_object('status', 'duplicate', 'saleId', v_q.converted_sale_id,
      'saleNumber', (select sale_number from public.pos_sales where id = v_q.converted_sale_id),
      'pickupCode', (select pickup_code from public.branch_pickups where pos_sale_id = v_q.converted_sale_id));
  end if;
  if v_q.status <> 'open' then
    raise exception 'quote is cancelled' using errcode = 'P0001';
  end if;
  if v_q.valid_until < private.finance_today() then
    raise exception 'quote expired' using errcode = 'P0001';
  end if;
  -- A venda é cobrada pelo preço de hoje: orçamento com preço diferente
  -- precisa ser refeito, para o cliente não pagar outro valor sem saber.
  select coalesce(sum((select o_price from private.quote_price(p_tenant_id, i.product_id, i.variant_id)) * i.quantity), 0)
    into v_now_total from public.sales_quote_items i where i.quote_id = p_quote_id;
  if v_now_total <> v_q.total then
    raise exception 'quote prices changed' using errcode = 'P0001';
  end if;
  select jsonb_agg(jsonb_build_object('product_id', i.product_id, 'variant_id', i.variant_id, 'quantity', i.quantity) order by i.position)
    into v_items from public.sales_quote_items i where i.quote_id = p_quote_id;
  v_result := public.pos_finalize_sale_ext(p_tenant_id, p_cash_session_id, p_quote_id, v_items, p_payment_method, p_received_amount, v_q.total,
                                           v_q.customer_id, v_q.salesperson_id, p_pickup_branch_id);
  update public.sales_quotes set status = 'converted', converted_sale_id = (v_result ->> 'saleId')::uuid, converted_at = now() where id = p_quote_id;
  perform private.log_audit(p_tenant_id, 'QUOTE_CONVERTED', 'sales_quotes', p_quote_id::text, null, jsonb_build_object('sale', v_result ->> 'saleNumber'));
  return v_result || jsonb_build_object('status', 'applied');
end;
$$;
revoke execute on function public.quote_convert(uuid, uuid, uuid, text, numeric, uuid) from public, anon;
grant execute on function public.quote_convert(uuid, uuid, uuid, text, numeric, uuid) to authenticated;

-- ---------------------------------------------------------------------
-- Visão por filial
-- ---------------------------------------------------------------------

create function public.branch_overview(p_tenant_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_from timestamptz;
  v_to timestamptz;
begin
  perform private.branch_require(p_tenant_id, 'branches.view');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'invalid period' using errcode = '22023';
  end if;
  perform private.branch_default(p_tenant_id);
  v_from := p_from::timestamp at time zone 'America/Sao_Paulo';
  v_to := (p_to + 1)::timestamp at time zone 'America/Sao_Paulo';
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'branch_id', b.id, 'name', b.name, 'is_default', b.is_default, 'is_active', b.is_active, 'location_id', b.location_id,
      'sales', (select count(*) from public.pos_sales s where s.branch_id = b.id and s.created_at >= v_from and s.created_at < v_to),
      'sales_total', (select coalesce(sum(s.total), 0) from public.pos_sales s where s.branch_id = b.id and s.created_at >= v_from and s.created_at < v_to),
      'open_registers', (select count(*) from public.pos_cash_sessions c join public.pos_registers r on r.id = c.register_id where r.branch_id = b.id and c.status = 'open'),
      'registers', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'is_active', r.is_active,
                       'open_session', (select jsonb_build_object('id', c.id, 'opened_by_name', c.opened_by_name, 'opened_at', c.opened_at)
                                          from public.pos_cash_sessions c where c.register_id = r.id and c.status = 'open'))
                       order by r.name) from public.pos_registers r where r.branch_id = b.id), '[]'::jsonb),
      'pickups_to_deliver', (select count(*) from public.branch_pickups p where p.pickup_branch_id = b.id and p.status <> 'picked_up'),
      'pickups_to_send', (select count(*) from public.branch_pickups p where p.origin_branch_id = b.id and p.status = 'awaiting_transfer'))
      order by b.is_default desc, b.name)
      from public.store_branches b where b.tenant_id = p_tenant_id), '[]'::jsonb);
end;
$$;
revoke execute on function public.branch_overview(uuid, date, date) from public, anon;
grant execute on function public.branch_overview(uuid, date, date) to authenticated;

-- Equipe para escolher vendedor e definir acesso por filial: só nome,
-- função e filiais (sem e-mail).
create function public.sales_team_members(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (private.has_permission(p_tenant_id, 'pos.operate') or private.has_permission(p_tenant_id, 'quotes.operate')
                                or private.has_permission(p_tenant_id, 'branches.manage') or private.has_permission(p_tenant_id, 'commissions.view')) then
    raise exception 'insufficient permission' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'user_id', m.user_id,
             'name', coalesce(private.user_display_name(m.user_id), 'Membro da equipe'),
             'role', r.key,
             'can_sell', exists (select 1 from public.role_permissions rp join public.permissions p on p.id = rp.permission_id where rp.role_id = r.id and p.key = 'pos.operate'),
             'branch_ids', coalesce((select jsonb_agg(b.branch_id) from public.tenant_member_branches b where b.user_id = m.user_id and b.tenant_id = p_tenant_id), '[]'::jsonb),
             'commission_bps', (select c.rate_bps from public.commission_rules c where c.tenant_id = p_tenant_id and c.user_id = m.user_id order by c.valid_from desc limit 1))
             order by private.user_display_name(m.user_id))
      from public.tenant_members m join public.roles r on r.id = m.role_id
     where m.tenant_id = p_tenant_id and m.status = 'active'), '[]'::jsonb);
end;
$$;
revoke execute on function public.sales_team_members(uuid) from public, anon;
grant execute on function public.sales_team_members(uuid) to authenticated;
