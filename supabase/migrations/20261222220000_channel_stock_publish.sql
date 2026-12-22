-- Distribuição do estoque VEXO aos canais (JON-178), DESLIGADA por padrão.
--
-- Duas travas independentes precisam estar abertas para qualquer escrita
-- num marketplace:
--   1. por conexão: sales_channel_connections.stock_publish_enabled
--      (false por padrão; só o lojista com sales_channels.manage liga);
--   2. por ambiente: a variável SALES_CHANNEL_STOCK_PUBLISH=enabled no
--      servidor (ausente = o worker nem lê a fila).
--
-- Modelo: uma linha por anúncio/variação vinculado (fila "último valor
-- vence"). Toda mudança de estoque grava o valor ABSOLUTO atual, nunca um
-- delta; o worker envia o valor mais recente, e se o estoque mudou durante o
-- envio a linha volta para a fila. Zeros têm prioridade, para evitar venda
-- sem estoque. Falhas transitórias voltam com espera crescente; recusas
-- definitivas (ex.: estoque gerido pelo Full) ficam "bloqueadas" até a
-- próxima mudança de estoque.

alter table public.sales_channel_connections
  add column stock_publish_enabled boolean not null default false;

comment on column public.sales_channel_connections.stock_publish_enabled is
  'Envia o estoque da VEXO para os anúncios vinculados deste canal. Desligado por padrão.';

create table public.sales_channel_stock_publications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.sales_channel_connections (id) on delete cascade,
  channel text not null check (channel in ('mercadolivre', 'shopee', 'tiktokshop')),
  external_item_id text not null check (char_length(external_item_id) between 1 and 64),
  external_variation_id text not null default '' check (char_length(external_variation_id) <= 64),
  product_id uuid not null references public.products (id) on delete cascade,
  variant_id uuid references public.product_variants (id) on delete cascade,
  desired_quantity integer not null check (desired_quantity >= 0),
  status text not null default 'pending' check (status in ('pending', 'sending', 'confirmed', 'failed', 'blocked')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  -- Muda a cada reserva: só o envio da reserva vigente pode concluir.
  claim_token uuid,
  sent_quantity integer,
  confirmed_quantity integer,
  confirmed_at timestamptz,
  last_error_code text check (char_length(last_error_code) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_channel_stock_publications_unique unique (connection_id, external_item_id, external_variation_id)
);

create index sales_channel_stock_publications_due
  on public.sales_channel_stock_publications (next_attempt_at)
  where status in ('pending', 'failed', 'sending');
create index sales_channel_stock_publications_variant
  on public.sales_channel_stock_publications (tenant_id, product_id, variant_id);

create trigger set_updated_at before update on public.sales_channel_stock_publications
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_stock_publications
  for each row execute function private.prevent_tenant_id_change();

alter table public.sales_channel_stock_publications enable row level security;
create policy "tenant staff with sales_channels.view can select" on public.sales_channel_stock_publications
  for select to authenticated
  using (private.has_permission(tenant_id, 'sales_channels.view') or private.is_platform_admin());
revoke all on public.sales_channel_stock_publications from anon, authenticated;
grant select on public.sales_channel_stock_publications to authenticated;

-- Enfileira o valor absoluto para todos os anúncios vinculados a um item de
-- estoque, em conexões conectadas e com a distribuição ligada.
create function private.sales_channel_enqueue_stock(
  p_tenant_id uuid, p_product_id uuid, p_variant_id uuid, p_quantity integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  insert into public.sales_channel_stock_publications as sp (
    tenant_id, connection_id, channel, external_item_id, external_variation_id,
    product_id, variant_id, desired_quantity
  )
  select k.tenant_id, c.id, k.channel, k.external_item_id, k.external_variation_id,
         k.product_id, k.variant_id, greatest(coalesce(p_quantity, 0), 0)
  from public.sales_channel_listing_links k
  join public.sales_channel_connections c
    on c.tenant_id = k.tenant_id and c.channel = k.channel
   and c.external_account_id = k.external_account_id
   and c.status = 'connected' and c.stock_publish_enabled
  where k.tenant_id = p_tenant_id and k.product_id = p_product_id
    and k.variant_id is not distinct from p_variant_id
  order by c.id, k.external_item_id, k.external_variation_id
  on conflict (connection_id, external_item_id, external_variation_id) do update set
    product_id = excluded.product_id,
    variant_id = excluded.variant_id,
    desired_quantity = excluded.desired_quantity,
    -- Valor novo: volta para a fila (inclusive se estava bloqueado). Mesmo
    -- valor já confirmado: nada a fazer. Em envio: o worker reenfileira ao
    -- concluir, porque o valor enviado não é mais o desejado.
    status = case
      when sp.status = 'sending' then 'sending'
      when sp.status = 'confirmed' and sp.confirmed_quantity = excluded.desired_quantity then 'confirmed'
      else 'pending'
    end,
    attempts = case when sp.desired_quantity = excluded.desired_quantity then sp.attempts else 0 end,
    next_attempt_at = case
      when sp.desired_quantity = excluded.desired_quantity and sp.status = 'failed' then sp.next_attempt_at
      else now()
    end
  where sp.desired_quantity is distinct from excluded.desired_quantity
     or sp.status = 'blocked'
     or sp.product_id is distinct from excluded.product_id
     or sp.variant_id is distinct from excluded.variant_id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function private.sales_channel_enqueue_stock(uuid, uuid, uuid, integer) from public;

create function private.sales_channel_stock_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Caminho rápido: sem nenhuma conexão com distribuição ligada na loja,
  -- não toca na fila (checkout e PDV continuam como antes).
  if exists (
    select 1 from public.sales_channel_connections c
    where c.tenant_id = new.tenant_id and c.stock_publish_enabled and c.status = 'connected'
  ) then
    perform private.sales_channel_enqueue_stock(new.tenant_id, new.product_id, new.variant_id, new.stock_quantity);
  end if;
  return null;
end;
$$;

create trigger sales_channel_stock_publish_insert
  after insert on public.product_inventory
  for each row execute function private.sales_channel_stock_changed();
create trigger sales_channel_stock_publish_update
  after update of stock_quantity on public.product_inventory
  for each row when (old.stock_quantity is distinct from new.stock_quantity)
  execute function private.sales_channel_stock_changed();

-- Vínculo novo ou alterado: publica o estoque atual daquele item.
create function private.sales_channel_link_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_qty integer;
begin
  select i.stock_quantity into v_qty
  from public.product_inventory i
  where i.tenant_id = new.tenant_id and i.product_id = new.product_id
    and i.variant_id is not distinct from new.variant_id;
  -- Sem controle de estoque na VEXO: nada a publicar.
  if found then
    perform private.sales_channel_enqueue_stock(new.tenant_id, new.product_id, new.variant_id, v_qty);
  end if;
  return null;
end;
$$;

create trigger sales_channel_stock_publish_link
  after insert or update of product_id, variant_id on public.sales_channel_listing_links
  for each row execute function private.sales_channel_link_changed();

-- Liga/desliga a distribuição de uma conexão. Ligar publica o estoque atual
-- de todos os anúncios vinculados.
create function public.sales_channel_set_stock_publish(p_tenant_id uuid, p_connection_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_item record;
  v_queued integer := 0;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);
  if p_enabled is null then
    raise exception 'enabled flag is required' using errcode = '22023';
  end if;

  select id, status, stock_publish_enabled into v_conn
  from public.sales_channel_connections
  where id = p_connection_id and tenant_id = p_tenant_id
  for update;
  if v_conn.id is null then
    raise exception 'sales channel connection not found for this store' using errcode = 'P0002';
  end if;
  if p_enabled and v_conn.status <> 'connected' then
    raise exception 'connection must be connected to publish stock' using errcode = 'P0001';
  end if;

  update public.sales_channel_connections set stock_publish_enabled = p_enabled where id = p_connection_id;

  if p_enabled then
    for v_item in
      select distinct k.product_id, k.variant_id, i.stock_quantity
      from public.sales_channel_listing_links k
      join public.sales_channel_connections c
        on c.id = p_connection_id and c.channel = k.channel and c.external_account_id = k.external_account_id
      join public.product_inventory i
        on i.tenant_id = k.tenant_id and i.product_id = k.product_id and i.variant_id is not distinct from k.variant_id
      where k.tenant_id = p_tenant_id
      order by k.product_id, k.variant_id
    loop
      v_queued := v_queued + private.sales_channel_enqueue_stock(p_tenant_id, v_item.product_id, v_item.variant_id, v_item.stock_quantity);
    end loop;
  end if;

  if v_conn.stock_publish_enabled is distinct from p_enabled then
    perform private.log_audit(
      p_tenant_id,
      case when p_enabled then 'SALES_CHANNEL_STOCK_PUBLISH_ENABLED' else 'SALES_CHANNEL_STOCK_PUBLISH_DISABLED' end,
      'sales_channel_connections', p_connection_id::text,
      jsonb_build_object('enabled', v_conn.stock_publish_enabled),
      jsonb_build_object('enabled', p_enabled, 'queued', v_queued)
    );
  end if;
  return jsonb_build_object('enabled', p_enabled, 'queued', v_queued);
end;
$$;
revoke execute on function public.sales_channel_set_stock_publish(uuid, uuid, boolean) from public, anon;
grant execute on function public.sales_channel_set_stock_publish(uuid, uuid, boolean) to authenticated;

-- Worker (service_role): reserva um lote. Zeros primeiro; envios presos há
-- mais de 10 minutos voltam a ser elegíveis.
create function public.sales_channel_claim_stock_publications(p_limit integer)
returns table (
  id uuid,
  claim_token uuid,
  connection_id uuid,
  channel text,
  external_item_id text,
  external_variation_id text,
  desired_quantity integer,
  attempts integer
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select sp.id
    from public.sales_channel_stock_publications sp
    join public.sales_channel_connections c on c.id = sp.connection_id
    where c.status = 'connected' and c.stock_publish_enabled
      and (
        (sp.status in ('pending', 'failed') and sp.next_attempt_at <= now())
        or (sp.status = 'sending' and sp.claimed_at < now() - interval '10 minutes')
      )
    order by (sp.desired_quantity = 0) desc, sp.next_attempt_at
    limit greatest(least(coalesce(p_limit, 20), 100), 1)
    for update of sp skip locked
  )
  update public.sales_channel_stock_publications sp
     set status = 'sending', claimed_at = now(), sent_quantity = sp.desired_quantity, claim_token = gen_random_uuid()
    from due
   where sp.id = due.id
  returning sp.id, sp.claim_token, sp.connection_id, sp.channel, sp.external_item_id, sp.external_variation_id, sp.desired_quantity, sp.attempts;
end;
$$;

-- Conclui um envio. p_outcome: confirmed | retry | blocked.
-- Envio de uma reserva antiga (o worker travou e a linha foi reservada de
-- novo): ele pode ter gravado um valor velho no canal depois do envio novo.
-- A linha volta para a fila para que o saldo vigente seja reenviado por
-- último — tarefa velha nunca deixa quantidade antiga no canal.
create function public.sales_channel_finish_stock_publication(
  p_id uuid, p_claim_token uuid, p_sent_quantity integer, p_outcome text, p_error_code text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  sp record;
  v_status text;
begin
  if p_outcome is null or p_outcome not in ('confirmed', 'retry', 'blocked') then
    raise exception 'invalid outcome' using errcode = '22023';
  end if;
  select * into sp from public.sales_channel_stock_publications where id = p_id for update;
  if sp.id is null then
    return null;
  end if;
  if sp.claim_token is distinct from p_claim_token or sp.status <> 'sending' then
    if p_outcome = 'confirmed' and sp.status <> 'sending' then
      update public.sales_channel_stock_publications
         set status = 'pending', next_attempt_at = now(), last_error_code = 'stale_write_resent'
       where id = p_id;
      return 'pending';
    end if;
    -- A reserva vigente ainda está enviando: ela reenvia o valor atual ao concluir.
    if p_outcome = 'confirmed' then
      update public.sales_channel_stock_publications set last_error_code = 'stale_write_overridden' where id = p_id;
    end if;
    return 'stale';
  end if;

  if p_outcome = 'confirmed' then
    -- Uma reserva antiga pode ter escrito depois desta: reenvia por garantia.
    v_status := case when sp.desired_quantity = p_sent_quantity and sp.last_error_code is distinct from 'stale_write_overridden'
                     then 'confirmed' else 'pending' end;
    update public.sales_channel_stock_publications
       set status = v_status, attempts = 0, next_attempt_at = now(), claimed_at = null,
           confirmed_quantity = p_sent_quantity, confirmed_at = now(), last_error_code = null
     where id = p_id;
  elsif p_outcome = 'retry' then
    -- Estoque mudou durante o envio: o valor novo sai já, sem espera.
    v_status := case when sp.desired_quantity <> p_sent_quantity then 'pending' else 'failed' end;
    update public.sales_channel_stock_publications
       set status = v_status,
           attempts = sp.attempts + 1,
           next_attempt_at = case when v_status = 'pending' then now()
                                  else now() + least(interval '1 minute' * power(2, least(sp.attempts, 10)), interval '1 hour') end,
           claimed_at = null,
           last_error_code = left(p_error_code, 64)
     where id = p_id;
  else
    v_status := case when sp.desired_quantity <> p_sent_quantity then 'pending' else 'blocked' end;
    update public.sales_channel_stock_publications
       set status = v_status, claimed_at = null, next_attempt_at = now(), last_error_code = left(p_error_code, 64)
     where id = p_id;
  end if;
  return v_status;
end;
$$;

revoke execute on function public.sales_channel_claim_stock_publications(integer) from public, anon, authenticated;
revoke execute on function public.sales_channel_finish_stock_publication(uuid, uuid, integer, text, text) from public, anon, authenticated;
grant execute on function public.sales_channel_claim_stock_publications(integer) to service_role;
grant execute on function public.sales_channel_finish_stock_publication(uuid, uuid, integer, text, text) to service_role;

-- Prévia antes de ligar: quantos anúncios vinculados, quantos mudam de
-- quantidade (comparando com o último estoque lido do canal), quantos vão a
-- zero e quantos ficam de fora por não terem controle de estoque na VEXO.
create function public.sales_channel_stock_publish_preview(p_tenant_id uuid, p_connection_id uuid)
returns table (linked bigint, will_change bigint, to_zero bigint, untracked bigint, unknown_channel_stock bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (private.has_permission(p_tenant_id, 'sales_channels.view') or private.is_platform_admin()) then
    raise exception 'insufficient permission to view sales channels' using errcode = '42501';
  end if;
  return query
  select count(*),
         count(*) filter (where i.id is not null and l.channel_stock is not null and l.channel_stock <> greatest(i.stock_quantity, 0)),
         count(*) filter (where i.id is not null and i.stock_quantity <= 0),
         count(*) filter (where i.id is null),
         count(*) filter (where i.id is not null and l.channel_stock is null)
  from public.sales_channel_connections c
  join public.sales_channel_listing_links k
    on k.tenant_id = c.tenant_id and k.channel = c.channel and k.external_account_id = c.external_account_id
  left join public.product_inventory i
    on i.tenant_id = k.tenant_id and i.product_id = k.product_id and i.variant_id is not distinct from k.variant_id
  left join public.sales_channel_listings l
    on l.connection_id = c.id and l.external_item_id = k.external_item_id and l.external_variation_id = k.external_variation_id
  where c.id = p_connection_id and c.tenant_id = p_tenant_id;
end;
$$;
revoke execute on function public.sales_channel_stock_publish_preview(uuid, uuid) from public, anon;
grant execute on function public.sales_channel_stock_publish_preview(uuid, uuid) to authenticated;
