-- Modos ERP principal (nativo) e ERP conectado (JON-185).
--
-- Cada loja escolhe quem controla cada dado: catálogo, preço, estoque,
-- fiscal e financeiro. Modo nativo (padrão): a VEXO é a fonte de tudo e
-- nada muda no comportamento atual. Modo conectado: um ERP externo é a
-- autoridade dos dados marcados como 'erp'.
--
-- Estoque no modo conectado (único dado com regra ativa nesta etapa):
--   - toda movimentação local (site, PDV, canais, ajuste) continua baixando o
--     saldo na hora, para não vender o que não existe, e vira um evento a
--     encaminhar ao ERP (erp_stock_events, delta com sinal);
--   - o ERP confirma com o saldo oficial, uma versão crescente por item e a
--     lista de eventos da VEXO que ele já absorveu;
--   - a VEXO aplica: saldo local = saldo do ERP + eventos ainda não
--     absorvidos. Confirmação repetida ou mais velha (versão menor ou igual)
--     é ignorada; confirmação que ainda não viu a venda não "desfaz" a baixa.
--     Resultado: 10 → 9 uma única vez, em qualquer ordem.
-- Troca de modo: prévia com divergências; havendo divergência, só com
-- resolução explícita ('keep_vexo' ou 'use_erp'), registrada no histórico.
-- Os demais domínios (catálogo, preço, fiscal, financeiro) ficam
-- registrados como contrato para os módulos seguintes (docs/architecture/erp-modes.md).

insert into public.permissions (key, group_name, description) values
  ('erp.view', 'erp', 'Ver qual sistema controla cada dado da loja'),
  ('erp.manage', 'erp', 'Trocar o modo ERP e a autoridade de cada dado');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'erp.view'), ('OWNER', 'erp.manage'),
    ('ADMIN', 'erp.view'),
    ('MANAGER', 'erp.view')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

create table public.tenant_erp_settings (
  tenant_id uuid primary key references public.tenants (id),
  mode text not null default 'native' check (mode in ('native', 'connected')),
  erp_name text check (erp_name is null or char_length(erp_name) between 1 and 80),
  authorities jsonb not null default '{"catalog":"vexo","price":"vexo","stock":"vexo","fiscal":"vexo","finance":"vexo"}'::jsonb,
  updated_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tenant_erp_settings_authorities_shape check (
    jsonb_typeof(authorities) = 'object'
    and authorities ?& array['catalog', 'price', 'stock', 'fiscal', 'finance']
    and not (authorities @? '$.* ? (@ != "vexo" && @ != "erp")')
  ),
  -- Nativo = a VEXO controla tudo.
  constraint tenant_erp_settings_native_is_vexo check (mode = 'connected' or not (authorities @? '$.* ? (@ == "erp")')),
  constraint tenant_erp_settings_connected_has_erp check (mode = 'native' or (erp_name is not null and authorities @? '$.* ? (@ == "erp")'))
);
create trigger set_updated_at before update on public.tenant_erp_settings
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.tenant_erp_settings
  for each row execute function private.prevent_tenant_id_change();

alter table public.tenant_erp_settings enable row level security;
create policy "tenant staff with erp.view can select" on public.tenant_erp_settings
  for select to authenticated
  using (private.has_permission(tenant_id, 'erp.view') or private.is_platform_admin());
revoke all on public.tenant_erp_settings from anon, authenticated;
grant select on public.tenant_erp_settings to authenticated;

-- Histórico das trocas de modo/autoridade.
create table public.tenant_erp_mode_changes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  from_mode text not null,
  to_mode text not null,
  from_authorities jsonb not null,
  to_authorities jsonb not null,
  erp_name text,
  divergences integer not null default 0,
  resolution text check (resolution is null or resolution in ('keep_vexo', 'use_erp')),
  changed_by uuid references auth.users (id) on delete set null,
  changed_by_name text,
  created_at timestamptz not null default now()
);
create index tenant_erp_mode_changes_tenant on public.tenant_erp_mode_changes (tenant_id, created_at desc);
alter table public.tenant_erp_mode_changes enable row level security;
create policy "tenant staff with erp.view can select" on public.tenant_erp_mode_changes
  for select to authenticated
  using (private.has_permission(tenant_id, 'erp.view') or private.is_platform_admin());
revoke all on public.tenant_erp_mode_changes from anon, authenticated;
grant select on public.tenant_erp_mode_changes to authenticated;

-- Movimentações locais a encaminhar ao ERP (só no modo conectado com estoque no ERP).
create table public.erp_stock_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  inventory_id uuid not null references public.product_inventory (id) on delete cascade,
  product_id uuid not null,
  variant_id uuid,
  delta integer not null check (delta <> 0),
  created_at timestamptz not null default now(),
  absorbed_at timestamptz,
  absorbed_version bigint
);
create index erp_stock_events_pending on public.erp_stock_events (inventory_id) where absorbed_at is null;
create index erp_stock_events_tenant on public.erp_stock_events (tenant_id, created_at);
alter table public.erp_stock_events enable row level security;
create policy "tenant staff with erp.view can select" on public.erp_stock_events
  for select to authenticated
  using (private.has_permission(tenant_id, 'erp.view') or private.is_platform_admin());
revoke all on public.erp_stock_events from anon, authenticated;
grant select on public.erp_stock_events to authenticated;

-- Último saldo e versão confirmados pelo ERP, por linha de estoque.
create table public.erp_stock_state (
  inventory_id uuid primary key references public.product_inventory (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id),
  erp_balance integer not null,
  erp_version bigint not null,
  confirmed_at timestamptz not null default now()
);
create index erp_stock_state_tenant on public.erp_stock_state (tenant_id);
alter table public.erp_stock_state enable row level security;
create policy "tenant staff with erp.view can select" on public.erp_stock_state
  for select to authenticated
  using (private.has_permission(tenant_id, 'erp.view') or private.is_platform_admin());
revoke all on public.erp_stock_state from anon, authenticated;
grant select on public.erp_stock_state to authenticated;

-- Saldo de partida enviado pelo ERP antes de ligar o modo conectado.
create table public.erp_stock_baseline (
  inventory_id uuid primary key references public.product_inventory (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id),
  erp_balance integer not null check (erp_balance >= 0),
  received_at timestamptz not null default now()
);
alter table public.erp_stock_baseline enable row level security;
create policy "tenant staff with erp.view can select" on public.erp_stock_baseline
  for select to authenticated
  using (private.has_permission(tenant_id, 'erp.view') or private.is_platform_admin());
revoke all on public.erp_stock_baseline from anon, authenticated;
grant select on public.erp_stock_baseline to authenticated;

create function private.erp_controls_stock(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.tenant_erp_settings s
    where s.tenant_id = p_tenant_id and s.mode = 'connected' and s.authorities ->> 'stock' = 'erp'
  );
$$;
revoke all on function private.erp_controls_stock(uuid) from public;

-- Toda mudança local de saldo vira evento a encaminhar (exceto a aplicação
-- da própria confirmação do ERP, marcada na transação).
create function private.erp_record_stock_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delta integer;
begin
  if coalesce(current_setting('vexo.erp_apply', true), '') = 'on' then
    return null;
  end if;
  if not private.erp_controls_stock(new.tenant_id) then
    return null;
  end if;
  v_delta := new.stock_quantity - case when tg_op = 'INSERT' then 0 else old.stock_quantity end;
  if v_delta <> 0 then
    insert into public.erp_stock_events (tenant_id, inventory_id, product_id, variant_id, delta)
    values (new.tenant_id, new.id, new.product_id, new.variant_id, v_delta);
  end if;
  return null;
end;
$$;
revoke all on function private.erp_record_stock_event() from public;

create trigger erp_record_stock_event
  after insert or update of stock_quantity on public.product_inventory
  for each row execute function private.erp_record_stock_event();

-- ---------------------------------------------------------------------
-- Conector do ERP (servidor): fila de saída e confirmação.
-- ---------------------------------------------------------------------

-- Eventos ainda não absorvidos, em ordem (o conector encaminha ao ERP).
create function public.erp_pending_stock_events(p_tenant_id uuid, p_limit integer)
returns table (id uuid, product_id uuid, variant_id uuid, delta integer, created_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select e.id, e.product_id, e.variant_id, e.delta, e.created_at
  from public.erp_stock_events e
  where e.tenant_id = p_tenant_id and e.absorbed_at is null
  order by e.created_at, e.id
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;
revoke execute on function public.erp_pending_stock_events(uuid, integer) from public, anon, authenticated;
grant execute on function public.erp_pending_stock_events(uuid, integer) to service_role;

create function public.erp_confirm_stock(
  p_tenant_id uuid,
  p_product_id uuid,
  p_variant_id uuid,
  p_erp_balance integer,
  p_erp_version bigint,
  p_absorbed_event_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv record;
  v_state record;
  v_pending integer;
  v_local integer;
begin
  if not private.erp_controls_stock(p_tenant_id) then
    raise exception 'erp_not_stock_authority' using errcode = 'P0001';
  end if;
  if p_erp_balance is null or p_erp_balance < 0 or p_erp_version is null or p_erp_version < 1 then
    raise exception 'invalid_confirmation' using errcode = '22023';
  end if;

  select id, stock_quantity into v_inv from public.product_inventory
  where tenant_id = p_tenant_id and product_id = p_product_id and variant_id is not distinct from p_variant_id
  for update;
  if v_inv.id is null then
    raise exception 'inventory not found for this store' using errcode = 'P0002';
  end if;

  select erp_version into v_state from public.erp_stock_state where inventory_id = v_inv.id;
  if v_state.erp_version is not null and p_erp_version <= v_state.erp_version then
    return jsonb_build_object('status', 'stale', 'stock_quantity', v_inv.stock_quantity, 'erp_version', v_state.erp_version);
  end if;

  update public.erp_stock_events
     set absorbed_at = now(), absorbed_version = p_erp_version
   where inventory_id = v_inv.id and absorbed_at is null and id = any(coalesce(p_absorbed_event_ids, '{}'));

  select coalesce(sum(delta), 0) into v_pending
  from public.erp_stock_events where inventory_id = v_inv.id and absorbed_at is null;
  v_local := greatest(p_erp_balance + v_pending, 0);

  insert into public.erp_stock_state (inventory_id, tenant_id, erp_balance, erp_version, confirmed_at)
  values (v_inv.id, p_tenant_id, p_erp_balance, p_erp_version, now())
  on conflict (inventory_id) do update set erp_balance = excluded.erp_balance, erp_version = excluded.erp_version, confirmed_at = excluded.confirmed_at;

  if v_local <> v_inv.stock_quantity then
    perform set_config('vexo.erp_apply', 'on', true);
    update public.product_inventory set stock_quantity = v_local where id = v_inv.id;
    perform set_config('vexo.erp_apply', 'off', true);
  end if;

  return jsonb_build_object('status', 'applied', 'stock_quantity', v_local, 'pending_delta', v_pending, 'erp_version', p_erp_version);
end;
$$;
revoke execute on function public.erp_confirm_stock(uuid, uuid, uuid, integer, bigint, uuid[]) from public, anon, authenticated;
grant execute on function public.erp_confirm_stock(uuid, uuid, uuid, integer, bigint, uuid[]) to service_role;

-- Saldo de partida do ERP (qualquer modo), para a prévia da troca.
create function public.erp_stage_stock_baseline(p_tenant_id uuid, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) > 1000 then
    raise exception 'invalid_baseline' using errcode = '22023';
  end if;
  insert into public.erp_stock_baseline (inventory_id, tenant_id, erp_balance, received_at)
  select i.id, p_tenant_id, x.erp_balance, now()
  from jsonb_to_recordset(p_rows) as x(product_id uuid, variant_id uuid, erp_balance integer)
  join public.product_inventory i
    on i.tenant_id = p_tenant_id and i.product_id = x.product_id and i.variant_id is not distinct from x.variant_id
  where x.erp_balance is not null and x.erp_balance >= 0
  on conflict (inventory_id) do update set erp_balance = excluded.erp_balance, received_at = excluded.received_at;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke execute on function public.erp_stage_stock_baseline(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.erp_stage_stock_baseline(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- Painel: quem controla cada dado, prévia e troca de modo.
-- ---------------------------------------------------------------------

create function private.erp_require(p_tenant_id uuid, p_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (private.has_permission(p_tenant_id, p_permission) or (p_permission = 'erp.view' and private.is_platform_admin())) then
    raise exception 'insufficient permission for erp settings' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.erp_require(uuid, text) from public;

create function public.erp_get_settings(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_row record;
begin
  perform private.erp_require(p_tenant_id, 'erp.view');
  select mode, erp_name, authorities, updated_at into v_row from public.tenant_erp_settings where tenant_id = p_tenant_id;
  return jsonb_build_object(
    'mode', coalesce(v_row.mode, 'native'),
    'erp_name', v_row.erp_name,
    'authorities', coalesce(v_row.authorities, '{"catalog":"vexo","price":"vexo","stock":"vexo","fiscal":"vexo","finance":"vexo"}'::jsonb),
    'updated_at', v_row.updated_at,
    'pending_events', (select count(*) from public.erp_stock_events e where e.tenant_id = p_tenant_id and e.absorbed_at is null)
  );
end;
$$;
revoke execute on function public.erp_get_settings(uuid) from public, anon;
grant execute on function public.erp_get_settings(uuid) to authenticated;

-- Divergências de estoque para mudar a autoridade do estoque.
--   para o ERP: linha sem saldo de partida do ERP, ou saldo diferente;
--   de volta para a VEXO: eventos não absorvidos, ou saldo local diferente
--   do último saldo do ERP + pendentes.
create function private.erp_stock_divergences(p_tenant_id uuid, p_to_erp boolean)
returns table (inventory_id uuid, product_id uuid, variant_id uuid, vexo_quantity integer, erp_quantity integer, pending_delta integer, reason text)
language sql
stable
security definer
set search_path = ''
as $$
  with rows as (
    select i.id, i.product_id, i.variant_id, i.stock_quantity,
           b.erp_balance as baseline, s.erp_balance as erp_balance,
           coalesce((select sum(e.delta) from public.erp_stock_events e where e.inventory_id = i.id and e.absorbed_at is null), 0)::integer as pending
    from public.product_inventory i
    left join public.erp_stock_baseline b on b.inventory_id = i.id
    left join public.erp_stock_state s on s.inventory_id = i.id
    where i.tenant_id = p_tenant_id
  )
  select r.id, r.product_id, r.variant_id, r.stock_quantity,
         case when p_to_erp then r.baseline else r.erp_balance end, r.pending,
         case
           when p_to_erp and r.baseline is null then 'missing_erp_balance'
           when p_to_erp then 'different_balance'
           when r.pending <> 0 then 'unconfirmed_movements'
           else 'different_balance'
         end
  from rows r
  where (p_to_erp and (r.baseline is null or r.baseline <> r.stock_quantity))
     or (not p_to_erp and (r.pending <> 0 or (r.erp_balance is not null and r.erp_balance + r.pending <> r.stock_quantity)))
  order by r.product_id, r.variant_id;
$$;
revoke all on function private.erp_stock_divergences(uuid, boolean) from public;

create function private.erp_normalize_authorities(p_mode text, p_authorities jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_mode = 'native'
    then '{"catalog":"vexo","price":"vexo","stock":"vexo","fiscal":"vexo","finance":"vexo"}'::jsonb
    else jsonb_build_object(
      'catalog', coalesce(p_authorities ->> 'catalog', 'vexo'),
      'price', coalesce(p_authorities ->> 'price', 'vexo'),
      'stock', coalesce(p_authorities ->> 'stock', 'vexo'),
      'fiscal', coalesce(p_authorities ->> 'fiscal', 'vexo'),
      'finance', coalesce(p_authorities ->> 'finance', 'vexo'))
  end;
$$;

create function public.erp_preview_mode_change(p_tenant_id uuid, p_mode text, p_authorities jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_current record;
  v_target jsonb := private.erp_normalize_authorities(p_mode, p_authorities);
  v_stock_from text;
  v_stock_to text := v_target ->> 'stock';
  v_div jsonb := '[]'::jsonb;
begin
  perform private.erp_require(p_tenant_id, 'erp.manage');
  if p_mode not in ('native', 'connected') then
    raise exception 'invalid mode' using errcode = '22023';
  end if;
  select mode, authorities into v_current from public.tenant_erp_settings where tenant_id = p_tenant_id;
  v_stock_from := coalesce(v_current.authorities ->> 'stock', 'vexo');
  if v_stock_from <> v_stock_to then
    select coalesce(jsonb_agg(to_jsonb(d)), '[]'::jsonb) into v_div
    from private.erp_stock_divergences(p_tenant_id, v_stock_to = 'erp') d;
  end if;
  return jsonb_build_object(
    'from_mode', coalesce(v_current.mode, 'native'),
    'to_mode', p_mode,
    'from_authorities', coalesce(v_current.authorities, private.erp_normalize_authorities('native', null)),
    'to_authorities', v_target,
    'stock_authority_changes', v_stock_from <> v_stock_to,
    'divergences', v_div
  );
end;
$$;
revoke execute on function public.erp_preview_mode_change(uuid, text, jsonb) from public, anon;
grant execute on function public.erp_preview_mode_change(uuid, text, jsonb) to authenticated;

create function public.erp_change_mode(p_tenant_id uuid, p_mode text, p_authorities jsonb, p_erp_name text, p_resolution text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current record;
  v_target jsonb := private.erp_normalize_authorities(p_mode, p_authorities);
  v_preview jsonb;
  v_div integer;
  v_name text;
  v_row record;
begin
  perform private.erp_require(p_tenant_id, 'erp.manage');
  if p_resolution is not null and p_resolution not in ('keep_vexo', 'use_erp') then
    raise exception 'invalid resolution' using errcode = '22023';
  end if;
  -- Uma troca por loja de cada vez; congela o estoque durante a decisão.
  perform pg_advisory_xact_lock(hashtextextended('erp_mode:' || p_tenant_id::text, 0));
  perform 1 from public.product_inventory where tenant_id = p_tenant_id for update;

  select mode, authorities into v_current from public.tenant_erp_settings where tenant_id = p_tenant_id;
  v_preview := public.erp_preview_mode_change(p_tenant_id, p_mode, p_authorities);
  v_div := jsonb_array_length(v_preview -> 'divergences');
  if v_div > 0 and p_resolution is null then
    raise exception 'divergences_require_resolution' using errcode = 'P0001',
      detail = v_div::text || ' item(ns) com saldo divergente';
  end if;

  if v_div > 0 then
    perform set_config('vexo.erp_apply', 'on', true);
    if p_resolution = 'use_erp' then
      for v_row in select * from jsonb_to_recordset(v_preview -> 'divergences')
        as x(inventory_id uuid, erp_quantity integer, pending_delta integer, reason text)
      loop
        if v_row.erp_quantity is null then
          raise exception 'erp balance missing for some items' using errcode = 'P0001';
        end if;
        update public.product_inventory
           set stock_quantity = greatest(v_row.erp_quantity + case when v_target ->> 'stock' = 'erp' then 0 else v_row.pending_delta end, 0)
         where id = v_row.inventory_id;
      end loop;
    end if;
    perform set_config('vexo.erp_apply', 'off', true);
  end if;

  if (v_target ->> 'stock') = 'vexo' then
    -- A VEXO volta a ser a fonte: pendências encerradas (decididas acima).
    update public.erp_stock_events set absorbed_at = now(), absorbed_version = 0
     where tenant_id = p_tenant_id and absorbed_at is null;
    delete from public.erp_stock_state where tenant_id = p_tenant_id;
  elsif coalesce(v_current.authorities ->> 'stock', 'vexo') = 'vexo' then
    -- Passa para o ERP: o saldo de partida vira o primeiro estado confirmado.
    delete from public.erp_stock_state where tenant_id = p_tenant_id;
    insert into public.erp_stock_state (inventory_id, tenant_id, erp_balance, erp_version)
    select i.id, p_tenant_id, coalesce(b.erp_balance, i.stock_quantity), 0
    from public.product_inventory i
    left join public.erp_stock_baseline b on b.inventory_id = i.id
    where i.tenant_id = p_tenant_id;
  end if;

  insert into public.tenant_erp_settings (tenant_id, mode, erp_name, authorities, updated_by)
  values (p_tenant_id, p_mode, case when p_mode = 'connected' then nullif(trim(coalesce(p_erp_name, '')), '') end, v_target, auth.uid())
  on conflict (tenant_id) do update set
    mode = excluded.mode, erp_name = excluded.erp_name, authorities = excluded.authorities, updated_by = excluded.updated_by;

  select left(coalesce(nullif(trim(pr.full_name), ''), pr.email), 200) into v_name from public.profiles pr where pr.id = auth.uid();
  insert into public.tenant_erp_mode_changes (tenant_id, from_mode, to_mode, from_authorities, to_authorities, erp_name, divergences, resolution, changed_by, changed_by_name)
  values (p_tenant_id, coalesce(v_current.mode, 'native'), p_mode, v_preview -> 'from_authorities', v_target,
          case when p_mode = 'connected' then nullif(trim(coalesce(p_erp_name, '')), '') end, v_div,
          case when v_div > 0 then p_resolution end, auth.uid(), v_name);

  perform private.log_audit(
    p_tenant_id, 'ERP_MODE_CHANGED', 'tenant_erp_settings', p_tenant_id::text,
    jsonb_build_object('mode', coalesce(v_current.mode, 'native'), 'authorities', v_preview -> 'from_authorities'),
    jsonb_build_object('mode', p_mode, 'authorities', v_target, 'divergences', v_div, 'resolution', case when v_div > 0 then p_resolution end)
  );
  return jsonb_build_object('mode', p_mode, 'authorities', v_target, 'divergences', v_div, 'resolution', case when v_div > 0 then p_resolution end);
end;
$$;
revoke execute on function public.erp_change_mode(uuid, text, jsonb, text, text) from public, anon;
grant execute on function public.erp_change_mode(uuid, text, jsonb, text, text) to authenticated;
