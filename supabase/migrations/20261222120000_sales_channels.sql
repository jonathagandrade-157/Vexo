-- Canais de venda (marketplaces) — conexão OAuth por lojista, credenciais
-- no Vault, pedidos externos importados e execuções de sincronização.
--
-- Decisões de desenho (ver docs/runbooks/sales-channels.md):
--
-- 1. Pedidos de marketplace NÃO entram em public.orders. O fluxo de
--    pedidos da loja dispara efeitos colaterais que não podem acontecer
--    para uma venda já cobrada pelo marketplace: create_order_from_cart
--    baixa estoque e limpa carrinho, update_order_status devolve estoque
--    ao cancelar, o checkout cria cobrança no Mercado Pago e envia e-mail
--    de confirmação. Além disso public.orders exige e-mail, telefone e
--    endereço do comprador, que os marketplaces mascaram. Por isso os
--    pedidos externos têm tabelas próprias, somente leitura para a equipe.
--
-- 2. Chave única do pedido externo: (channel, external_account_id,
--    external_order_id). O upsert é feito por uma única função
--    transacional (insert ... on conflict), então duas sincronizações
--    simultâneas nunca duplicam um pedido.
--
-- 3. Uma conta externa só pode estar ativa em uma loja por vez. O
--    Mercado Livre aceita apenas o último refresh_token emitido; duas
--    lojas com a mesma conta invalidariam o token uma da outra, além de
--    misturar pedidos entre lojistas.
--
-- 4. Todas as escritas passam por funções executáveis só por
--    service_role, chamadas pelo servidor depois de checar sessão,
--    loja e permissão. A equipe autenticada só tem SELECT via RLS, e a
--    tabela de credenciais não tem policy nenhuma (deny-all).

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
insert into public.permissions (key, group_name, description) values
  ('sales_channels.view', 'sales_channels', 'Ver canais de venda conectados e pedidos dos marketplaces'),
  ('sales_channels.manage', 'sales_channels', 'Conectar, sincronizar e desconectar contas de marketplaces');

with role_permission_pairs (role_key, permission_key) as (
  values
    ('OWNER', 'sales_channels.view'), ('OWNER', 'sales_channels.manage'),
    ('ADMIN', 'sales_channels.view'), ('ADMIN', 'sales_channels.manage'),
    ('MANAGER', 'sales_channels.view')
)
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id
from role_permission_pairs rp
join public.roles r on r.key = rp.role_key
join public.permissions p on p.key = rp.permission_key;

-- ---------------------------------------------------------------------
-- Conexões
-- ---------------------------------------------------------------------
create table public.sales_channel_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  channel text not null check (channel in ('mercadolivre', 'shopee', 'tiktokshop')),
  status text not null default 'connected' check (status in ('connected', 'needs_reconnection', 'disconnected')),
  external_account_id text not null check (char_length(external_account_id) between 1 and 64),
  external_account_name text check (external_account_name is null or char_length(external_account_name) <= 200),
  external_site_id text check (external_site_id is null or char_length(external_site_id) <= 16),
  connected_at timestamptz not null default now(),
  disconnected_at timestamptz,
  sync_status text not null default 'never' check (sync_status in ('never', 'running', 'succeeded', 'failed', 'partial')),
  last_sync_started_at timestamptz,
  last_sync_finished_at timestamptz,
  last_successful_sync_at timestamptz,
  last_sync_error_code text check (last_sync_error_code is null or char_length(last_sync_error_code) <= 64),
  -- Limite superior da última janela sincronizada com sucesso. Só avança
  -- quando uma execução termina inteira (sales_channel_finish_sync).
  sync_cursor timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_channel_connections_tenant_channel_unique unique (tenant_id, channel)
);

create unique index sales_channel_connections_active_account_unique
  on public.sales_channel_connections (channel, external_account_id)
  where status <> 'disconnected';
create index sales_channel_connections_sync_idx
  on public.sales_channel_connections (status, last_sync_started_at);

alter table public.sales_channel_connections enable row level security;
alter table public.sales_channel_connections force row level security;

create trigger set_updated_at before update on public.sales_channel_connections
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_connections
  for each row execute function private.prevent_tenant_id_change();

create policy "tenant staff with sales_channels.view can select connections"
  on public.sales_channel_connections for select
  to authenticated
  using (private.has_permission(tenant_id, 'sales_channels.view') or private.is_platform_admin());

revoke all on public.sales_channel_connections from anon, authenticated;
grant select on public.sales_channel_connections to authenticated;

-- ---------------------------------------------------------------------
-- Credenciais — só referências ao Vault, nunca texto puro. RLS forçada e
-- nenhuma policy: nem a equipe da loja lê esta tabela.
-- ---------------------------------------------------------------------
create table public.sales_channel_credentials (
  connection_id uuid primary key references public.sales_channel_connections (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id),
  access_token_secret_id uuid not null references vault.secrets (id),
  refresh_token_secret_id uuid references vault.secrets (id),
  expires_at timestamptz,
  refresh_expires_at timestamptz,
  -- Lease de renovação: o refresh_token do Mercado Livre é de uso único,
  -- então duas renovações simultâneas derrubariam a conexão. Mesmo
  -- desenho de shipping_credentials_vault.refresh_locked_at.
  refresh_locked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.sales_channel_credentials enable row level security;
alter table public.sales_channel_credentials force row level security;

create trigger set_updated_at before update on public.sales_channel_credentials
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_credentials
  for each row execute function private.prevent_tenant_id_change();

revoke all on public.sales_channel_credentials from anon, authenticated;

comment on table public.sales_channel_credentials is
  'Sem RLS policy de propósito. Acesso só pelas funções sales_channel_* executáveis por service_role.';

-- ---------------------------------------------------------------------
-- Pedidos importados
-- ---------------------------------------------------------------------
create table public.sales_channel_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.sales_channel_connections (id),
  channel text not null check (channel in ('mercadolivre', 'shopee', 'tiktokshop')),
  external_account_id text not null,
  external_order_id text not null check (char_length(external_order_id) between 1 and 64),
  external_pack_id text,
  -- Status original do marketplace, preservado sem tradução.
  external_status text not null check (char_length(external_status) between 1 and 64),
  external_status_detail text,
  -- Status do VEXO quando há correspondência; null quando não há.
  vexo_status text check (vexo_status in ('PENDING', 'PAID', 'PREPARING', 'SHIPPED', 'DELIVERED', 'CANCELLED')),
  currency text check (currency is null or char_length(currency) <= 8),
  total_amount numeric(12, 2),
  paid_amount numeric(12, 2),
  item_count integer not null default 0 check (item_count >= 0),
  ordered_at timestamptz not null,
  external_updated_at timestamptz,
  first_imported_at timestamptz not null default now(),
  last_synced_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_channel_orders_external_unique unique (channel, external_account_id, external_order_id)
);

create index sales_channel_orders_tenant_ordered_idx on public.sales_channel_orders (tenant_id, ordered_at desc);
create index sales_channel_orders_connection_checked_idx on public.sales_channel_orders (connection_id, last_synced_at);

alter table public.sales_channel_orders enable row level security;
alter table public.sales_channel_orders force row level security;

create trigger set_updated_at before update on public.sales_channel_orders
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_orders
  for each row execute function private.prevent_tenant_id_change();

create policy "tenant staff can select sales channel orders"
  on public.sales_channel_orders for select
  to authenticated
  using (
    private.has_permission(tenant_id, 'sales_channels.view')
    or private.has_permission(tenant_id, 'orders.view')
    or private.is_platform_admin()
  );

revoke all on public.sales_channel_orders from anon, authenticated;
grant select on public.sales_channel_orders to authenticated;

create table public.sales_channel_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.sales_channel_orders (id) on delete cascade,
  tenant_id uuid not null references public.tenants (id),
  position integer not null check (position >= 0),
  external_item_id text,
  external_variation_id text,
  seller_sku text,
  title text not null check (char_length(title) between 1 and 500),
  variation_label text,
  quantity integer not null check (quantity > 0),
  unit_price numeric(12, 2),
  currency text,
  created_at timestamptz not null default now(),
  constraint sales_channel_order_items_position_unique unique (order_id, position)
);

create index sales_channel_order_items_tenant_idx on public.sales_channel_order_items (tenant_id);

alter table public.sales_channel_order_items enable row level security;
alter table public.sales_channel_order_items force row level security;

create policy "tenant staff can select sales channel order items"
  on public.sales_channel_order_items for select
  to authenticated
  using (
    private.has_permission(tenant_id, 'sales_channels.view')
    or private.has_permission(tenant_id, 'orders.view')
    or private.is_platform_admin()
  );

revoke all on public.sales_channel_order_items from anon, authenticated;
grant select on public.sales_channel_order_items to authenticated;

-- ---------------------------------------------------------------------
-- Execuções de sincronização (checkpoint para retomar após falha)
-- ---------------------------------------------------------------------
create table public.sales_channel_sync_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.sales_channel_connections (id) on delete cascade,
  trigger_source text not null check (trigger_source in ('manual', 'scheduled')),
  status text not null default 'running' check (status in ('running', 'succeeded', 'failed', 'interrupted')),
  window_from timestamptz,
  window_to timestamptz not null,
  checkpoint jsonb not null default '{}'::jsonb,
  orders_inserted integer not null default 0,
  orders_updated integer not null default 0,
  orders_unchanged integer not null default 0,
  pages_processed integer not null default 0,
  error_code text check (error_code is null or char_length(error_code) <= 64),
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  finished_at timestamptz
);

create unique index sales_channel_sync_runs_one_running
  on public.sales_channel_sync_runs (connection_id)
  where status = 'running';
create index sales_channel_sync_runs_connection_idx
  on public.sales_channel_sync_runs (connection_id, started_at desc);

alter table public.sales_channel_sync_runs enable row level security;
alter table public.sales_channel_sync_runs force row level security;

create trigger prevent_tenant_id_change before update on public.sales_channel_sync_runs
  for each row execute function private.prevent_tenant_id_change();

create policy "tenant staff with sales_channels.view can select sync runs"
  on public.sales_channel_sync_runs for select
  to authenticated
  using (private.has_permission(tenant_id, 'sales_channels.view') or private.is_platform_admin());

revoke all on public.sales_channel_sync_runs from anon, authenticated;
grant select on public.sales_channel_sync_runs to authenticated;

-- ---------------------------------------------------------------------
-- Funções (todas service_role-only)
-- ---------------------------------------------------------------------

-- Remove os segredos do Vault ligados a uma conexão.
create function private.sales_channel_drop_credentials(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_access uuid;
  v_refresh uuid;
begin
  delete from public.sales_channel_credentials
  where connection_id = p_connection_id
  returning access_token_secret_id, refresh_token_secret_id into v_access, v_refresh;

  if v_access is not null then
    delete from vault.secrets where id = v_access;
  end if;
  if v_refresh is not null then
    delete from vault.secrets where id = v_refresh;
  end if;
end;
$$;

revoke all on function private.sales_channel_drop_credentials(uuid) from public;

-- Grava (ou substitui) os tokens de uma conexão. Apaga os segredos antigos
-- só depois de gravar os novos, na mesma transação.
create function private.sales_channel_put_credentials(
  p_connection_id uuid,
  p_access_token text,
  p_refresh_token text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant_id uuid;
  v_channel text;
  v_new_access uuid;
  v_new_refresh uuid;
  v_old_access uuid;
  v_old_refresh uuid;
begin
  if p_access_token is null or char_length(p_access_token) = 0 then
    raise exception 'access_token_required' using errcode = '22023';
  end if;

  select tenant_id, channel into v_tenant_id, v_channel
  from public.sales_channel_connections where id = p_connection_id;
  if v_tenant_id is null then
    raise exception 'connection_not_found' using errcode = 'P0002';
  end if;

  select access_token_secret_id, refresh_token_secret_id into v_old_access, v_old_refresh
  from public.sales_channel_credentials where connection_id = p_connection_id
  for update;

  v_new_access := vault.create_secret(p_access_token, 'sales_channel:' || p_connection_id::text || ':access:' || gen_random_uuid()::text);
  if p_refresh_token is not null then
    v_new_refresh := vault.create_secret(p_refresh_token, 'sales_channel:' || p_connection_id::text || ':refresh:' || gen_random_uuid()::text);
  end if;

  insert into public.sales_channel_credentials (
    connection_id, tenant_id, access_token_secret_id, refresh_token_secret_id, expires_at, refresh_expires_at, refresh_locked_at
  ) values (p_connection_id, v_tenant_id, v_new_access, v_new_refresh, p_expires_at, p_refresh_expires_at, null)
  on conflict (connection_id) do update set
    access_token_secret_id = excluded.access_token_secret_id,
    refresh_token_secret_id = excluded.refresh_token_secret_id,
    expires_at = excluded.expires_at,
    refresh_expires_at = excluded.refresh_expires_at,
    refresh_locked_at = null;

  if v_old_access is not null then
    delete from vault.secrets where id = v_old_access;
  end if;
  if v_old_refresh is not null then
    delete from vault.secrets where id = v_old_refresh;
  end if;
end;
$$;

revoke all on function private.sales_channel_put_credentials(uuid, text, text, timestamptz, timestamptz) from public;

-- Conecta (ou reconecta) uma conta externa a uma loja, atomicamente:
-- recusa conta ativa em outra loja ou com pedidos de outra loja, grava a
-- conexão e os tokens, e registra auditoria. Devolve o id da conexão.
create function public.sales_channel_connect(
  p_tenant_id uuid,
  p_channel text,
  p_external_account_id text,
  p_external_account_name text,
  p_external_site_id text,
  p_access_token text,
  p_refresh_token text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_connection_id uuid;
  v_previous_account text;
begin
  -- Serializa conexões concorrentes da mesma conta externa.
  perform pg_advisory_xact_lock(hashtextextended('sales_channel:' || p_channel || ':' || p_external_account_id, 0));

  if exists (
    select 1 from public.sales_channel_connections
    where channel = p_channel and external_account_id = p_external_account_id
      and status <> 'disconnected' and tenant_id <> p_tenant_id
  ) then
    raise exception 'account_in_use' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.sales_channel_orders
    where channel = p_channel and external_account_id = p_external_account_id and tenant_id <> p_tenant_id
  ) then
    raise exception 'account_in_use' using errcode = 'P0001';
  end if;

  select id, external_account_id into v_connection_id, v_previous_account
  from public.sales_channel_connections
  where tenant_id = p_tenant_id and channel = p_channel
  for update;

  if v_connection_id is null then
    insert into public.sales_channel_connections (
      tenant_id, channel, status, external_account_id, external_account_name, external_site_id, connected_at
    ) values (
      p_tenant_id, p_channel, 'connected', p_external_account_id, p_external_account_name, p_external_site_id, now()
    )
    returning id into v_connection_id;
  else
    -- Interrompe qualquer sincronização em andamento da conta anterior.
    update public.sales_channel_sync_runs
    set status = 'interrupted', error_code = 'reconnected', finished_at = now()
    where connection_id = v_connection_id and status = 'running';

    update public.sales_channel_connections set
      status = 'connected',
      external_account_id = p_external_account_id,
      external_account_name = p_external_account_name,
      external_site_id = p_external_site_id,
      connected_at = now(),
      disconnected_at = null,
      last_sync_error_code = null,
      -- Outra conta: recomeça a sincronização do zero.
      sync_cursor = case when v_previous_account = p_external_account_id then sync_cursor else null end,
      sync_status = case when v_previous_account = p_external_account_id then sync_status else 'never' end,
      last_successful_sync_at = case when v_previous_account = p_external_account_id then last_successful_sync_at else null end
    where id = v_connection_id;
  end if;

  perform private.sales_channel_put_credentials(v_connection_id, p_access_token, p_refresh_token, p_expires_at, p_refresh_expires_at);

  perform private.log_audit(
    p_tenant_id, 'SALES_CHANNEL_CONNECTED', 'sales_channel_connection', v_connection_id::text,
    null, jsonb_build_object('channel', p_channel, 'external_account_id', private.mask_account_id(p_external_account_id))
  );

  return v_connection_id;
end;
$$;

revoke execute on function public.sales_channel_connect(uuid, text, text, text, text, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.sales_channel_connect(uuid, text, text, text, text, text, text, timestamptz, timestamptz) to service_role;

-- Desconecta (manual) ou marca para reconexão (token revogado). Nos dois
-- casos os tokens são apagados do Vault; os pedidos importados ficam.
create function public.sales_channel_disconnect(p_connection_id uuid, p_tenant_id uuid, p_status text, p_error_code text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_found uuid;
begin
  if p_status not in ('disconnected', 'needs_reconnection') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  update public.sales_channel_connections set
    status = p_status,
    disconnected_at = case when p_status = 'disconnected' then now() else disconnected_at end,
    last_sync_error_code = case when p_status = 'needs_reconnection' then coalesce(p_error_code, 'needs_reconnection') else last_sync_error_code end,
    sync_status = case when sync_status = 'running' then 'failed' else sync_status end
  where id = p_connection_id and tenant_id = p_tenant_id
  returning id into v_found;

  if v_found is null then
    return false;
  end if;

  update public.sales_channel_sync_runs
  set status = 'interrupted', error_code = coalesce(p_error_code, p_status), finished_at = now()
  where connection_id = p_connection_id and status = 'running';

  perform private.sales_channel_drop_credentials(p_connection_id);

  perform private.log_audit(
    p_tenant_id,
    case when p_status = 'disconnected' then 'SALES_CHANNEL_DISCONNECTED' else 'SALES_CHANNEL_NEEDS_RECONNECTION' end,
    'sales_channel_connection', p_connection_id::text,
    null, jsonb_build_object('status', p_status, 'error_code', p_error_code)
  );
  return true;
end;
$$;

revoke execute on function public.sales_channel_disconnect(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.sales_channel_disconnect(uuid, uuid, text, text) to service_role;

create function public.sales_channel_get_credentials(p_connection_id uuid)
returns table (access_token text, refresh_token text, expires_at timestamptz, refresh_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  select da.decrypted_secret, dr.decrypted_secret, c.expires_at, c.refresh_expires_at
  from public.sales_channel_credentials c
  join public.sales_channel_connections conn on conn.id = c.connection_id and conn.status = 'connected'
  left join vault.decrypted_secrets da on da.id = c.access_token_secret_id
  left join vault.decrypted_secrets dr on dr.id = c.refresh_token_secret_id
  where c.connection_id = p_connection_id;
end;
$$;

revoke execute on function public.sales_channel_get_credentials(uuid) from public, anon, authenticated;
grant execute on function public.sales_channel_get_credentials(uuid) to service_role;

-- Reivindica o direito de renovar o token (um único UPDATE atômico).
create function public.sales_channel_acquire_refresh_lease(p_connection_id uuid, p_margin_seconds integer, p_lease_seconds integer)
returns table (claimed boolean, reason text, refresh_token text, refresh_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_id uuid;
  v_current record;
begin
  update public.sales_channel_credentials c
  set refresh_locked_at = v_now
  from public.sales_channel_connections conn
  where c.connection_id = p_connection_id
    and conn.id = c.connection_id
    and conn.status = 'connected'
    and c.expires_at is not null
    and c.expires_at <= v_now + make_interval(secs => p_margin_seconds)
    and (c.refresh_locked_at is null or c.refresh_locked_at < v_now - make_interval(secs => p_lease_seconds))
  returning c.connection_id into v_id;

  if v_id is not null then
    return query
    select true, 'claimed', dr.decrypted_secret, c.refresh_expires_at
    from public.sales_channel_credentials c
    left join vault.decrypted_secrets dr on dr.id = c.refresh_token_secret_id
    where c.connection_id = v_id;
    return;
  end if;

  select c.expires_at, conn.status into v_current
  from public.sales_channel_credentials c
  join public.sales_channel_connections conn on conn.id = c.connection_id
  where c.connection_id = p_connection_id;

  if not found or v_current.status <> 'connected' then
    return query select false, 'not_connected', null::text, null::timestamptz;
  elsif v_current.expires_at is null or v_current.expires_at > v_now + make_interval(secs => p_margin_seconds) then
    return query select false, 'not_needed', null::text, null::timestamptz;
  else
    return query select false, 'already_refreshing', null::text, null::timestamptz;
  end if;
end;
$$;

revoke execute on function public.sales_channel_acquire_refresh_lease(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.sales_channel_acquire_refresh_lease(uuid, integer, integer) to service_role;

create function public.sales_channel_release_refresh_lease(p_connection_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.sales_channel_credentials set refresh_locked_at = null where connection_id = p_connection_id;
$$;

revoke execute on function public.sales_channel_release_refresh_lease(uuid) from public, anon, authenticated;
grant execute on function public.sales_channel_release_refresh_lease(uuid) to service_role;

-- Grava os tokens renovados. Só aceita se a conexão continua ativa.
create function public.sales_channel_store_refreshed_tokens(
  p_connection_id uuid,
  p_access_token text,
  p_refresh_token text,
  p_expires_at timestamptz,
  p_refresh_expires_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (select 1 from public.sales_channel_connections where id = p_connection_id and status = 'connected') then
    return false;
  end if;
  perform private.sales_channel_put_credentials(p_connection_id, p_access_token, p_refresh_token, p_expires_at, p_refresh_expires_at);
  return true;
end;
$$;

revoke execute on function public.sales_channel_store_refreshed_tokens(uuid, text, text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.sales_channel_store_refreshed_tokens(uuid, text, text, timestamptz, timestamptz) to service_role;

-- Upsert idempotente de um pedido externo. Loja, canal e conta vêm
-- sempre da conexão, nunca do payload. Atualizações mais antigas que a
-- versão gravada (external_updated_at) são ignoradas, para que duas
-- sincronizações fora de ordem não regridam o status.
create function public.sales_channel_upsert_order(p_connection_id uuid, p_order jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_order_id uuid;
  v_inserted boolean;
  v_existing record;
  v_items jsonb := coalesce(p_order -> 'items', '[]'::jsonb);
  v_updated_at timestamptz := nullif(p_order ->> 'external_updated_at', '')::timestamptz;
begin
  select id, tenant_id, channel, external_account_id, status into v_conn
  from public.sales_channel_connections where id = p_connection_id;
  if v_conn.id is null then
    raise exception 'connection_not_found' using errcode = 'P0002';
  end if;
  if v_conn.status <> 'connected' then
    raise exception 'connection_not_active' using errcode = 'P0001';
  end if;
  if jsonb_typeof(v_items) <> 'array' then
    raise exception 'items_must_be_array' using errcode = '22023';
  end if;

  select id, tenant_id, external_updated_at into v_existing
  from public.sales_channel_orders
  where channel = v_conn.channel and external_account_id = v_conn.external_account_id
    and external_order_id = p_order ->> 'external_order_id'
  for update;

  if v_existing.id is not null and v_existing.tenant_id <> v_conn.tenant_id then
    raise exception 'order_owned_by_other_tenant' using errcode = 'P0001';
  end if;

  if v_existing.id is not null and v_existing.external_updated_at is not null and v_updated_at is not null
     and v_updated_at < v_existing.external_updated_at then
    update public.sales_channel_orders set last_synced_at = now() where id = v_existing.id;
    return 'stale';
  end if;

  insert into public.sales_channel_orders (
    tenant_id, connection_id, channel, external_account_id, external_order_id, external_pack_id,
    external_status, external_status_detail, vexo_status, currency, total_amount, paid_amount,
    item_count, ordered_at, external_updated_at, last_synced_at
  ) values (
    v_conn.tenant_id, v_conn.id, v_conn.channel, v_conn.external_account_id,
    p_order ->> 'external_order_id',
    nullif(p_order ->> 'external_pack_id', ''),
    p_order ->> 'external_status',
    nullif(p_order ->> 'external_status_detail', ''),
    nullif(p_order ->> 'vexo_status', ''),
    nullif(p_order ->> 'currency', ''),
    nullif(p_order ->> 'total_amount', '')::numeric,
    nullif(p_order ->> 'paid_amount', '')::numeric,
    jsonb_array_length(v_items),
    (p_order ->> 'ordered_at')::timestamptz,
    v_updated_at,
    now()
  )
  on conflict (channel, external_account_id, external_order_id) do update set
    connection_id = excluded.connection_id,
    external_pack_id = excluded.external_pack_id,
    external_status = excluded.external_status,
    external_status_detail = excluded.external_status_detail,
    vexo_status = excluded.vexo_status,
    currency = excluded.currency,
    total_amount = excluded.total_amount,
    paid_amount = excluded.paid_amount,
    item_count = excluded.item_count,
    ordered_at = excluded.ordered_at,
    external_updated_at = excluded.external_updated_at,
    last_synced_at = now()
  where public.sales_channel_orders.tenant_id = excluded.tenant_id
  returning id, (xmax = 0) into v_order_id, v_inserted;

  if v_order_id is null then
    raise exception 'order_owned_by_other_tenant' using errcode = 'P0001';
  end if;

  delete from public.sales_channel_order_items where order_id = v_order_id;
  insert into public.sales_channel_order_items (
    order_id, tenant_id, position, external_item_id, external_variation_id, seller_sku, title, variation_label, quantity, unit_price, currency
  )
  select
    v_order_id, v_conn.tenant_id, (e.ord - 1)::int,
    nullif(e.item ->> 'external_item_id', ''),
    nullif(e.item ->> 'external_variation_id', ''),
    nullif(e.item ->> 'seller_sku', ''),
    left(coalesce(nullif(e.item ->> 'title', ''), 'Item sem título'), 500),
    nullif(e.item ->> 'variation_label', ''),
    (e.item ->> 'quantity')::int,
    nullif(e.item ->> 'unit_price', '')::numeric,
    nullif(e.item ->> 'currency', '')
  from jsonb_array_elements(v_items) with ordinality as e(item, ord);

  return case when v_inserted then 'inserted' else 'updated' end;
end;
$$;

revoke execute on function public.sales_channel_upsert_order(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.sales_channel_upsert_order(uuid, jsonb) to service_role;

-- Inicia (ou retoma) uma sincronização. No máximo uma execução 'running'
-- por conexão; execuções sem heartbeat há p_stale_seconds são dadas como
-- interrompidas e retomadas do último checkpoint.
create function public.sales_channel_start_sync(
  p_connection_id uuid,
  p_trigger text,
  p_initial_from timestamptz,
  p_window_to timestamptz,
  p_overlap_seconds integer,
  p_stale_seconds integer
)
returns table (outcome text, run_id uuid, window_from timestamptz, window_to timestamptz, checkpoint jsonb, resumed boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_run record;
  v_last_success timestamptz;
  v_from timestamptz;
begin
  select id, tenant_id, status, sync_cursor, connected_at into v_conn
  from public.sales_channel_connections where id = p_connection_id
  for update;

  if v_conn.id is null or v_conn.status <> 'connected' then
    return query select 'not_connected'::text, null::uuid, null::timestamptz, null::timestamptz, null::jsonb, false;
    return;
  end if;

  update public.sales_channel_sync_runs r
  set status = 'interrupted', error_code = coalesce(r.error_code, 'stale_heartbeat')
  where r.connection_id = p_connection_id and r.status = 'running'
    and r.heartbeat_at < now() - make_interval(secs => p_stale_seconds);

  if exists (select 1 from public.sales_channel_sync_runs r where r.connection_id = p_connection_id and r.status = 'running') then
    return query select 'already_running'::text, null::uuid, null::timestamptz, null::timestamptz, null::jsonb, false;
    return;
  end if;

  select max(r.finished_at) into v_last_success
  from public.sales_channel_sync_runs r
  where r.connection_id = p_connection_id and r.status = 'succeeded';

  -- Retoma a execução mais recente que não terminou com sucesso, desde
  -- que seja da conexão atual (uma reconexão, possivelmente com outra
  -- conta, recomeça do cursor em vez de retomar execuções anteriores).
  select r.* into v_run
  from public.sales_channel_sync_runs r
  where r.connection_id = p_connection_id
    and r.status in ('failed', 'interrupted')
    and r.started_at >= v_conn.connected_at
    and coalesce(r.error_code, '') <> 'reconnected'
    and (v_last_success is null or r.started_at > v_last_success)
  order by r.started_at desc
  limit 1;

  if v_run.id is not null then
    update public.sales_channel_sync_runs r
    set status = 'running', heartbeat_at = now(), error_code = null, finished_at = null, trigger_source = p_trigger
    where r.id = v_run.id;

    update public.sales_channel_connections
    set sync_status = 'running', last_sync_started_at = now()
    where id = p_connection_id;

    return query select 'resumed'::text, v_run.id, v_run.window_from, v_run.window_to, v_run.checkpoint, true;
    return;
  end if;

  v_from := coalesce(v_conn.sync_cursor - make_interval(secs => p_overlap_seconds), p_initial_from);

  insert into public.sales_channel_sync_runs (tenant_id, connection_id, trigger_source, status, window_from, window_to, checkpoint)
  values (v_conn.tenant_id, p_connection_id, p_trigger, 'running', v_from, p_window_to, '{}'::jsonb)
  returning * into v_run;

  update public.sales_channel_connections
  set sync_status = 'running', last_sync_started_at = now()
  where id = p_connection_id;

  return query select 'started'::text, v_run.id, v_run.window_from, v_run.window_to, v_run.checkpoint, false;
end;
$$;

revoke execute on function public.sales_channel_start_sync(uuid, text, timestamptz, timestamptz, integer, integer) from public, anon, authenticated;
grant execute on function public.sales_channel_start_sync(uuid, text, timestamptz, timestamptz, integer, integer) to service_role;

-- Salva o progresso de uma execução em andamento.
create function public.sales_channel_checkpoint_sync(
  p_run_id uuid,
  p_checkpoint jsonb,
  p_inserted integer,
  p_updated integer,
  p_unchanged integer,
  p_pages integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.sales_channel_sync_runs set
    checkpoint = p_checkpoint,
    orders_inserted = orders_inserted + greatest(p_inserted, 0),
    orders_updated = orders_updated + greatest(p_updated, 0),
    orders_unchanged = orders_unchanged + greatest(p_unchanged, 0),
    pages_processed = pages_processed + greatest(p_pages, 0),
    heartbeat_at = now()
  where id = p_run_id and status = 'running'
  returning id into v_id;
  return v_id is not null;
end;
$$;

revoke execute on function public.sales_channel_checkpoint_sync(uuid, jsonb, integer, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.sales_channel_checkpoint_sync(uuid, jsonb, integer, integer, integer, integer) to service_role;

-- Encerra uma execução. Só 'succeeded' avança o cursor da conexão.
create function public.sales_channel_finish_sync(p_run_id uuid, p_status text, p_error_code text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run record;
begin
  if p_status not in ('succeeded', 'failed', 'interrupted') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  update public.sales_channel_sync_runs set
    status = p_status,
    error_code = case when p_status = 'succeeded' then null else left(coalesce(p_error_code, 'unknown'), 64) end,
    heartbeat_at = now(),
    finished_at = now()
  where id = p_run_id and status = 'running'
  returning connection_id, window_to into v_run;

  if v_run.connection_id is null then
    return false;
  end if;

  if p_status = 'succeeded' then
    update public.sales_channel_connections set
      sync_cursor = greatest(coalesce(sync_cursor, v_run.window_to), v_run.window_to),
      sync_status = 'succeeded',
      last_successful_sync_at = now(),
      last_sync_finished_at = now(),
      last_sync_error_code = null
    where id = v_run.connection_id and status = 'connected';
  else
    update public.sales_channel_connections set
      sync_status = case when p_status = 'interrupted' then 'partial' else 'failed' end,
      last_sync_finished_at = now(),
      last_sync_error_code = left(coalesce(p_error_code, 'unknown'), 64)
    where id = v_run.connection_id;
  end if;
  return true;
end;
$$;

revoke execute on function public.sales_channel_finish_sync(uuid, text, text) from public, anon, authenticated;
grant execute on function public.sales_channel_finish_sync(uuid, text, text) to service_role;
