-- Conciliação de saldo entre a VEXO e os anúncios dos canais (JON-179).
--
-- Regra central: o saldo da VEXO (product_inventory) é a única fonte. Uma
-- leitura do canal (catálogo) é só um retrato: nunca altera o saldo central
-- sozinha, porque não dá para distinguir ajuste do lojista no canal, venda
-- ainda não importada ou atraso. Três anúncios mostrando 10 continuam sendo
-- 10 na VEXO, não 30. Divergências aparecem no painel e o gestor decide,
-- com auditoria:
--   - use_vexo: reenvia o saldo da VEXO ao anúncio (reprocessar);
--   - use_channel: adota o número do canal como novo saldo da VEXO
--     (inicialização de produto novo ou ajuste feito no canal). O novo saldo
--     é distribuído a todos os anúncios vinculados, uma vez.
-- A decisão só vale se os valores vistos pelo gestor ainda forem os atuais
-- (proteção contra decisão sobre retrato velho).

create table public.sales_channel_stock_decisions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.sales_channel_connections (id) on delete cascade,
  external_item_id text not null,
  external_variation_id text not null default '',
  product_id uuid not null references public.products (id) on delete cascade,
  variant_id uuid references public.product_variants (id) on delete cascade,
  decision text not null check (decision in ('use_vexo', 'use_channel')),
  vexo_quantity_before integer not null,
  channel_quantity integer,
  vexo_quantity_after integer not null,
  decided_by uuid references auth.users (id) on delete set null,
  decided_by_name text,
  created_at timestamptz not null default now()
);
create index sales_channel_stock_decisions_tenant on public.sales_channel_stock_decisions (tenant_id, created_at desc);

alter table public.sales_channel_stock_decisions enable row level security;
create policy "tenant staff with sales_channels.view can select" on public.sales_channel_stock_decisions
  for select to authenticated
  using (private.has_permission(tenant_id, 'sales_channels.view') or private.is_platform_admin());
revoke all on public.sales_channel_stock_decisions from anon, authenticated;
grant select on public.sales_channel_stock_decisions to authenticated;

-- Situação de cada anúncio vinculado de uma conexão: saldo VEXO, último
-- número lido do canal, último confirmado pela VEXO e pendências.
create function public.sales_channel_stock_reconciliation(p_tenant_id uuid, p_connection_id uuid, p_only_divergent boolean)
returns table (
  external_item_id text,
  external_variation_id text,
  title text,
  variation_label text,
  product_id uuid,
  variant_id uuid,
  product_name text,
  vexo_quantity integer,
  channel_quantity integer,
  channel_read_at timestamptz,
  publish_status text,
  confirmed_quantity integer,
  confirmed_at timestamptz,
  last_error_code text,
  divergent boolean
)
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
  select k.external_item_id, k.external_variation_id, l.title, l.variation_label,
         k.product_id, k.variant_id, p.name,
         i.stock_quantity, l.channel_stock, l.last_seen_at,
         sp.status, sp.confirmed_quantity, sp.confirmed_at, sp.last_error_code,
         (i.id is not null and (
            (l.channel_stock is not null and l.channel_stock <> greatest(i.stock_quantity, 0))
            or sp.status in ('failed', 'blocked')
         )) as divergent
  from public.sales_channel_connections c
  join public.sales_channel_listing_links k
    on k.tenant_id = c.tenant_id and k.channel = c.channel and k.external_account_id = c.external_account_id
  join public.products p on p.id = k.product_id
  left join public.product_inventory i
    on i.tenant_id = k.tenant_id and i.product_id = k.product_id and i.variant_id is not distinct from k.variant_id
  left join public.sales_channel_listings l
    on l.connection_id = c.id and l.external_item_id = k.external_item_id and l.external_variation_id = k.external_variation_id
  left join public.sales_channel_stock_publications sp
    on sp.connection_id = c.id and sp.external_item_id = k.external_item_id and sp.external_variation_id = k.external_variation_id
  where c.id = p_connection_id and c.tenant_id = p_tenant_id
    and (not coalesce(p_only_divergent, false) or (i.id is not null and (
            (l.channel_stock is not null and l.channel_stock <> greatest(i.stock_quantity, 0))
            or sp.status in ('failed', 'blocked'))))
  order by p.name, k.external_item_id, k.external_variation_id
  limit 200;
end;
$$;
revoke execute on function public.sales_channel_stock_reconciliation(uuid, uuid, boolean) from public, anon;
grant execute on function public.sales_channel_stock_reconciliation(uuid, uuid, boolean) to authenticated;

create function public.sales_channel_resolve_stock_divergence(
  p_tenant_id uuid,
  p_connection_id uuid,
  p_external_item_id text,
  p_external_variation_id text,
  p_decision text,
  p_seen_vexo_quantity integer,
  p_seen_channel_quantity integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_link record;
  v_inv record;
  v_listing record;
  v_name text;
  v_after integer;
  v_queued integer := 0;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);
  if p_decision is null or p_decision not in ('use_vexo', 'use_channel') then
    raise exception 'decision must be use_vexo or use_channel' using errcode = '22023';
  end if;

  select id, channel, external_account_id, status, stock_publish_enabled into v_conn
  from public.sales_channel_connections where id = p_connection_id and tenant_id = p_tenant_id;
  if v_conn.id is null then
    raise exception 'sales channel connection not found for this store' using errcode = 'P0002';
  end if;

  select * into v_link from public.sales_channel_listing_links k
  where k.tenant_id = p_tenant_id and k.channel = v_conn.channel and k.external_account_id = v_conn.external_account_id
    and k.external_item_id = p_external_item_id and k.external_variation_id = coalesce(p_external_variation_id, '');
  if v_link.id is null then
    raise exception 'listing is not linked' using errcode = 'P0002';
  end if;

  select * into v_inv from public.product_inventory i
  where i.tenant_id = p_tenant_id and i.product_id = v_link.product_id and i.variant_id is not distinct from v_link.variant_id
  for update;
  if v_inv.id is null then
    raise exception 'product has no stock control' using errcode = 'P0001';
  end if;
  -- Decisão sobre valores que já mudaram: recusa e pede para recarregar.
  if v_inv.stock_quantity is distinct from p_seen_vexo_quantity then
    raise exception 'stock changed since it was displayed' using errcode = '40001';
  end if;

  select left(coalesce(nullif(trim(pr.full_name), ''), pr.email), 200) into v_name
  from public.profiles pr where pr.id = auth.uid();

  if p_decision = 'use_channel' then
    select channel_stock into v_listing from public.sales_channel_listings l
    where l.connection_id = p_connection_id and l.external_item_id = p_external_item_id
      and l.external_variation_id = coalesce(p_external_variation_id, '');
    if v_listing.channel_stock is null then
      raise exception 'channel stock is unknown' using errcode = 'P0001';
    end if;
    if v_listing.channel_stock is distinct from p_seen_channel_quantity then
      raise exception 'channel stock changed since it was displayed' using errcode = '40001';
    end if;
    v_after := greatest(v_listing.channel_stock, 0);
    -- O gatilho de estoque distribui o novo saldo a todos os anúncios.
    update public.product_inventory set stock_quantity = v_after where id = v_inv.id;
  else
    v_after := v_inv.stock_quantity;
    if v_conn.stock_publish_enabled and v_conn.status = 'connected' then
      -- Reprocessar: volta para a fila mesmo se já confirmado ou bloqueado.
      update public.sales_channel_stock_publications
         set status = case when status = 'sending' then status else 'pending' end,
             attempts = 0, next_attempt_at = now(), confirmed_quantity = null
       where connection_id = p_connection_id and external_item_id = p_external_item_id
         and external_variation_id = coalesce(p_external_variation_id, '');
      get diagnostics v_queued = row_count;
      if v_queued = 0 then
        v_queued := private.sales_channel_enqueue_stock(p_tenant_id, v_link.product_id, v_link.variant_id, v_inv.stock_quantity);
      end if;
    end if;
  end if;

  insert into public.sales_channel_stock_decisions (
    tenant_id, connection_id, external_item_id, external_variation_id, product_id, variant_id,
    decision, vexo_quantity_before, channel_quantity, vexo_quantity_after, decided_by, decided_by_name
  ) values (
    p_tenant_id, p_connection_id, p_external_item_id, coalesce(p_external_variation_id, ''), v_link.product_id, v_link.variant_id,
    p_decision, v_inv.stock_quantity, p_seen_channel_quantity, v_after, auth.uid(), v_name
  );

  perform private.log_audit(
    p_tenant_id, 'SALES_CHANNEL_STOCK_DIVERGENCE_RESOLVED', 'product_inventory', v_inv.id::text,
    jsonb_build_object('stock_quantity', v_inv.stock_quantity),
    jsonb_build_object('stock_quantity', v_after, 'decision', p_decision, 'channel', v_conn.channel, 'queued', v_queued)
  );
  return jsonb_build_object('decision', p_decision, 'vexoQuantity', v_after, 'queued', v_queued);
end;
$$;
revoke execute on function public.sales_channel_resolve_stock_divergence(uuid, uuid, text, text, text, integer, integer) from public, anon;
grant execute on function public.sales_channel_resolve_stock_divergence(uuid, uuid, text, text, text, integer, integer) to authenticated;
