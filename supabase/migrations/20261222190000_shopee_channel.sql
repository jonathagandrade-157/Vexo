-- =====================================================================
-- Canais de venda — Shopee: regras de estoque por canal, notificações
-- (Push Mechanism) e catálogo de anúncios lido da loja.
--
-- Aditiva. Nada é enviado à Shopee: a integração continua somente leitura.
-- O comportamento do Mercado Livre não muda (mesmas regras, agora
-- expressas por canal em private.sales_channel_order_stock_state e
-- private.sales_channel_pre_shipment).
--
-- Regras da Shopee (guia 383 da Open Platform, status no Brasil):
-- 1. Pago = READY_TO_SHIP, PROCESSED, RETRY_SHIP, SHIPPED,
--    TO_CONFIRM_RECEIVE, COMPLETED ou INVOICE_PENDING, com `pay_time`
--    (gravado em external_closed_at) dentro de um período ativo.
-- 2. UNPAID e PENDING aguardam pagamento.
-- 3. IN_CANCEL e TO_RETURN vão para revisão quando já houve baixa.
--    TO_RETURN deixa registro: a revisão continua quando o pedido volta a
--    COMPLETED (a Shopee usa COMPLETED também para devolução recebida).
-- 4. CANCELLED é terminal. Estorno automático só quando nenhum pacote
--    passou da fase anterior à coleta (LogisticsStatus NOT_START,
--    PENDING_ARRANGE, READY, REQUEST_CREATED, INVALID, REQUEST_CANCELED,
--    COD_REJECTED). Coleta feita, falha de coleta ou envio desconhecido
--    vão para revisão do lojista.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Classificação por canal
-- ---------------------------------------------------------------------
create function private.sales_channel_order_stock_state(p_channel text, p_status text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_channel
    when 'mercadolivre' then case
      when p_status = 'paid' then 'paid'
      when p_status = 'cancelled' then 'cancelled'
      when p_status in ('pending_cancel', 'invalid', 'partially_refunded') then 'review'
      else 'unpaid'
    end
    when 'shopee' then case
      when p_status in ('READY_TO_SHIP', 'PROCESSED', 'RETRY_SHIP', 'SHIPPED', 'TO_CONFIRM_RECEIVE', 'COMPLETED', 'INVOICE_PENDING') then 'paid'
      when p_status = 'CANCELLED' then 'cancelled'
      when p_status in ('IN_CANCEL', 'TO_RETURN') then 'review'
      else 'unpaid'
    end
    else 'unpaid'
  end;
$$;

create function private.sales_channel_pre_shipment(p_channel text, p_shipment_status text, p_shipped_at timestamptz)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_shipped_at is null and coalesce(case p_channel
    when 'mercadolivre' then p_shipment_status in ('pending', 'handling', 'ready_to_ship', 'cancelled')
    when 'shopee' then p_shipment_status in (
      'LOGISTICS_NOT_START', 'LOGISTICS_PENDING_ARRANGE', 'LOGISTICS_READY', 'LOGISTICS_REQUEST_CREATED',
      'LOGISTICS_INVALID', 'LOGISTICS_REQUEST_CANCELED', 'LOGISTICS_COD_REJECTED'
    )
    else false
  end, false);
$$;

revoke all on function private.sales_channel_order_stock_state(text, text) from public;
revoke all on function private.sales_channel_pre_shipment(text, text, timestamptz) from public;

-- ---------------------------------------------------------------------
-- Processamento de estoque (mesmo algoritmo, estados por canal)
-- ---------------------------------------------------------------------
create or replace function private.sales_channel_process_order_stock(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  v_line record;
  v_active boolean;
  v_in_period boolean;
  v_ever_active_before boolean;
  v_has_sale boolean;
  v_has_open_sale boolean;
  v_has_reversal boolean;
  v_review text;
  v_reason text;
  v_apply boolean := false;
  v_terminal boolean := false;
  v_product record;
  v_variant record;
  v_tracked boolean;
  v_pending integer;
  v_applied integer;
  v_reversed integer;
  v_first_pending text;
  v_status text;
  v_state text;
  v_pre_shipment boolean;
begin
  select so.* into o from public.sales_channel_orders so where so.id = p_order_id for update;
  if o.id is null then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;
  v_state := private.sales_channel_order_stock_state(o.channel, o.external_status);
  v_pre_shipment := private.sales_channel_pre_shipment(o.channel, o.shipment_status, o.shipment_shipped_at);

  -- 1. Linhas estáveis: pedido + anúncio + variação. Ordem e repetição
  --    das linhas importadas não mudam o resultado.
  with agg as (
    select i.external_item_id,
           coalesce(i.external_variation_id, '') as variation_id,
           sum(i.quantity)::int as quantity,
           min(i.title) as title,
           min(i.variation_label) as variation_label,
           min(i.seller_sku) as seller_sku
    from public.sales_channel_order_items i
    where i.order_id = o.id and i.external_item_id is not null
    group by 1, 2
  ), upserted as (
    insert into public.sales_channel_stock_lines (
      tenant_id, order_id, line_key, external_item_id, external_variation_id, title, variation_label, seller_sku, quantity, present
    )
    select o.tenant_id, o.id, a.external_item_id || '#' || a.variation_id, a.external_item_id, a.variation_id,
           a.title, a.variation_label, a.seller_sku, a.quantity, true
    from agg a
    on conflict (order_id, line_key) do update set
      quantity = excluded.quantity,
      title = excluded.title,
      variation_label = excluded.variation_label,
      seller_sku = excluded.seller_sku,
      present = true
    returning line_key
  )
  update public.sales_channel_stock_lines l
     set present = false, quantity = 0
   where l.order_id = o.id and l.present
     and l.line_key not in (select u.line_key from upserted u);

  select
    exists (select 1 from public.sales_channel_stock_movements m where m.order_id = o.id and m.kind = 'sale'),
    exists (select 1 from public.sales_channel_stock_movements m where m.order_id = o.id and m.kind = 'reversal'),
    exists (
      select 1 from public.sales_channel_stock_movements m
      where m.order_id = o.id and m.kind = 'sale'
        and not exists (select 1 from public.sales_channel_stock_movements r where r.line_id = m.line_id and r.kind = 'reversal')
    )
  into v_has_sale, v_has_reversal, v_has_open_sale;

  v_active := exists (
    select 1 from public.sales_channel_stock_activations a
    where a.connection_id = o.connection_id and a.ended_at is null
  );
  v_in_period := o.external_closed_at is not null and exists (
    select 1 from public.sales_channel_stock_activations a
    where a.connection_id = o.connection_id
      and o.external_closed_at >= a.started_at
      and (a.ended_at is null or o.external_closed_at < a.ended_at)
  );
  v_ever_active_before := o.external_closed_at is not null and exists (
    select 1 from public.sales_channel_stock_activations a
    where a.connection_id = o.connection_id and a.started_at <= o.external_closed_at
  );

  -- 2. Cancelamento integral já confirmado: estado terminal.
  if o.stock_cancelled_at is not null then
    v_terminal := true;
    if v_state = 'paid' then
      insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
      values (o.tenant_id, o.id, 'paid_after_cancel_ignored', jsonb_build_object('external_updated_at', o.external_updated_at))
      on conflict (order_id, kind) do nothing;
    end if;
    v_review := o.stock_review_reason;
    v_reason := o.stock_reason;

  elsif v_state = 'cancelled' then
    v_terminal := true;
    update public.sales_channel_orders set stock_cancelled_at = now() where id = o.id;
    if not v_has_open_sale then
      v_reason := case when v_has_sale then 'reversed' else 'cancelled_without_movement' end;
    elsif not v_active then
      v_review := 'cancelled_while_paused';
      insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
      values (o.tenant_id, o.id, 'cancelled_while_paused', jsonb_build_object('shipment_status', o.shipment_status))
      on conflict (order_id, kind) do nothing;
    elsif v_pre_shipment then
      perform private.sales_channel_reverse_order_stock(o.id, 'cancelled_before_shipment', null);
      v_reason := 'cancelled_before_shipment';
    elsif o.shipment_status is null then
      v_review := 'cancelled_shipment_unknown';
    else
      v_review := 'cancelled_after_shipment';
    end if;

  elsif v_state = 'review' then
    -- Mercado Livre: pending_cancel, invalid, partially_refunded.
    -- Shopee: IN_CANCEL (cancelamento em análise) e TO_RETURN (devolução
    -- aberta). A devolução fica registrada: o pedido volta a COMPLETED
    -- quando a mercadoria retorna ao vendedor, e a revisão continua.
    if o.channel = 'shopee' and o.external_status = 'TO_RETURN' and v_has_open_sale then
      insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
      values (o.tenant_id, o.id, 'return_requested', jsonb_build_object('external_updated_at', o.external_updated_at))
      on conflict (order_id, kind) do nothing;
    end if;
    if v_has_open_sale then
      v_review := o.external_status;
    else
      v_reason := 'not_paid';
    end if;

  elsif v_state <> 'paid' then
    if v_has_open_sale then
      -- Ex.: paid → confirmed quando o vendedor marca a venda como não
      -- concretizada; o pagamento é devolvido mas o canal não diz se a
      -- mercadoria saiu. Decisão do lojista.
      v_review := 'paid_regressed';
    else
      v_reason := 'awaiting_payment';
    end if;

  else
    -- Pago.
    if exists (
      select 1 from public.sales_channel_stock_events e where e.order_id = o.id and e.kind = 'return_requested'
    ) then
      v_review := 'return_requested';
    elsif v_has_reversal then
      v_review := 'paid_after_reversal';
    elsif v_has_sale and exists (
      select 1
      from public.sales_channel_stock_movements m
      join public.sales_channel_stock_lines l on l.id = m.line_id
      where m.order_id = o.id and m.kind = 'sale' and (not l.present or l.quantity <> m.quantity)
    ) then
      v_review := 'quantity_changed';
      insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
      values (o.tenant_id, o.id, 'quantity_changed', (
        select jsonb_agg(jsonb_build_object('line', l.line_key, 'applied', m.quantity, 'imported', l.quantity))
        from public.sales_channel_stock_movements m
        join public.sales_channel_stock_lines l on l.id = m.line_id
        where m.order_id = o.id and m.kind = 'sale'
      ))
      on conflict (order_id, kind) do nothing;
    elsif exists (
      select 1 from public.sales_channel_order_items i where i.order_id = o.id and i.external_item_id is null
    ) then
      v_review := 'missing_listing_id';
    end if;

    if o.external_closed_at is null then
      v_review := coalesce(v_review, 'missing_closed_at');
    elsif not v_in_period then
      v_reason := case
        when v_ever_active_before then 'paused_period'
        when exists (select 1 from public.sales_channel_stock_activations a where a.connection_id = o.connection_id) then 'historical'
        else 'sync_disabled'
      end;
    elsif not v_active then
      v_reason := 'paused';
      update public.sales_channel_stock_lines l
         set status = 'pending', reason = 'paused'
       where l.order_id = o.id and l.present and l.status in ('waiting', 'pending')
         and not exists (select 1 from public.sales_channel_stock_movements m where m.line_id = l.id);
    else
      v_apply := v_review is null or v_review = 'missing_listing_id' or v_review = 'quantity_changed';
    end if;
  end if;

  -- 3. Baixa das linhas elegíveis ainda sem movimento.
  if v_apply then
    for v_line in
      select l.id, l.line_key, l.quantity, k.id as link_id, k.product_id, k.variant_id
      from public.sales_channel_stock_lines l
      left join public.sales_channel_listing_links k
        on k.tenant_id = o.tenant_id and k.channel = o.channel
       and k.external_account_id = o.external_account_id
       and k.external_item_id = l.external_item_id
       and k.external_variation_id = l.external_variation_id
      where l.order_id = o.id and l.present and l.quantity > 0
        and not exists (select 1 from public.sales_channel_stock_movements m where m.line_id = l.id)
      order by coalesce(k.variant_id, k.product_id) nulls last, k.product_id, l.line_key
    loop
      if v_line.link_id is null then
        update public.sales_channel_stock_lines set status = 'pending', reason = 'no_link' where id = v_line.id;
        continue;
      end if;

      select p.id, p.name into v_product
      from public.products p where p.id = v_line.product_id and p.tenant_id = o.tenant_id;
      if v_product.id is null then
        update public.sales_channel_stock_lines set status = 'pending', reason = 'link_invalid' where id = v_line.id;
        continue;
      end if;
      if v_line.variant_id is not null then
        select v.id into v_variant
        from public.product_variants v
        where v.id = v_line.variant_id and v.product_id = v_line.product_id and v.tenant_id = o.tenant_id;
        if v_variant.id is null then
          update public.sales_channel_stock_lines set status = 'pending', reason = 'link_invalid' where id = v_line.id;
          continue;
        end if;
      elsif exists (
        select 1 from public.product_variants pv where pv.product_id = v_line.product_id and pv.tenant_id = o.tenant_id
      ) then
        update public.sales_channel_stock_lines set status = 'pending', reason = 'link_invalid' where id = v_line.id;
        continue;
      end if;

      v_tracked := exists (
        select 1 from public.product_inventory
        where product_id = v_line.product_id and tenant_id = o.tenant_id
          and variant_id is not distinct from v_line.variant_id
      );
      if v_tracked then
        -- Mesma baixa condicional do checkout e do PDV.
        update public.product_inventory
           set stock_quantity = stock_quantity - v_line.quantity
         where product_id = v_line.product_id and tenant_id = o.tenant_id
           and variant_id is not distinct from v_line.variant_id
           and stock_quantity >= v_line.quantity;
        if not found then
          update public.sales_channel_stock_lines set status = 'pending', reason = 'insufficient_stock' where id = v_line.id;
          continue;
        end if;
      end if;

      insert into public.sales_channel_stock_movements (
        tenant_id, order_id, line_id, kind, product_id, variant_id, product_name, variant_label,
        quantity, stock_tracked, link_id, reason
      ) values (
        o.tenant_id, o.id, v_line.id, 'sale', v_line.product_id, v_line.variant_id, v_product.name,
        case when v_line.variant_id is not null then private.sales_channel_variant_label(v_line.variant_id) end,
        v_line.quantity, v_tracked, v_line.link_id, 'paid_order'
      );
      update public.sales_channel_stock_lines set status = 'applied', reason = null where id = v_line.id;
    end loop;
  elsif v_terminal or v_state <> 'paid' or v_reason is distinct from 'paused' then
    -- Nada a aplicar agora: pendências de ação viram espera.
    update public.sales_channel_stock_lines l
       set status = 'waiting', reason = null
     where l.order_id = o.id and l.status = 'pending';
  end if;

  -- 4. Estado do pedido.
  select
    count(*) filter (where l.present and l.status = 'pending'),
    count(*) filter (where l.status = 'applied'),
    count(*) filter (where l.status = 'reversed')
  into v_pending, v_applied, v_reversed
  from public.sales_channel_stock_lines l where l.order_id = o.id;

  select l.reason into v_first_pending
  from public.sales_channel_stock_lines l
  where l.order_id = o.id and l.present and l.status = 'pending'
  order by l.line_key limit 1;

  if v_review is not null and not (v_review = any (o.stock_review_resolved_reasons)) then
    v_status := 'review';
    v_reason := v_review;
  elsif v_pending > 0 then
    v_status := 'pending';
    v_reason := v_first_pending;
  elsif v_reversed > 0 and v_applied = 0 then
    v_status := 'reversed';
    v_reason := coalesce(v_reason, 'reversed');
  elsif v_applied > 0 then
    v_status := 'applied';
    v_reason := case when v_review is not null then 'review_kept' else null end;
  else
    v_status := 'none';
    v_reason := coalesce(v_reason, case when not v_active and not v_in_period then 'sync_disabled' end);
  end if;

  update public.sales_channel_orders
     set stock_status = v_status,
         stock_reason = v_reason,
         stock_review_reason = v_review,
         stock_processed_at = now()
   where id = o.id;

  return v_status;
end;
$$;

revoke all on function private.sales_channel_process_order_stock(uuid) from public;

create or replace function public.sales_channel_resolve_stock_review(p_tenant_id uuid, p_order_id uuid, p_decision text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  v_name text;
  v_reversed integer := 0;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);
  if p_decision is null or p_decision not in ('restock', 'keep') then
    raise exception 'decision must be restock or keep' using errcode = '22023';
  end if;

  select * into o from public.sales_channel_orders
  where id = p_order_id and tenant_id = p_tenant_id
  for update;
  if o.id is null then
    raise exception 'sales channel order not found for this store' using errcode = 'P0002';
  end if;
  if o.stock_status <> 'review' or o.stock_review_reason is null then
    raise exception 'this order has no stock review to resolve' using errcode = 'P0001';
  end if;
  -- Pedido pago só volta ao estoque pela revisão de devolução (Shopee:
  -- COMPLETED também marca a devolução recebida pelo vendedor).
  if p_decision = 'restock'
     and private.sales_channel_order_stock_state(o.channel, o.external_status) = 'paid'
     and o.stock_review_reason is distinct from 'return_requested' then
    raise exception 'a paid order cannot be restocked' using errcode = 'P0001';
  end if;

  select left(coalesce(nullif(trim(p.full_name), ''), p.email), 200) into v_name
  from public.profiles p where p.id = auth.uid();

  if p_decision = 'restock' then
    v_reversed := private.sales_channel_reverse_order_stock(o.id, 'manual_restock', auth.uid());
  end if;

  update public.sales_channel_orders
     set stock_review_resolved_reasons = array_append(stock_review_resolved_reasons, o.stock_review_reason),
         stock_review_resolved_by = auth.uid(),
         stock_review_resolved_by_name = v_name,
         stock_review_resolved_at = now(),
         stock_review_decision = p_decision
   where id = o.id;

  insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
  values (o.tenant_id, o.id, 'review_resolved:' || o.stock_review_reason,
          jsonb_build_object('decision', p_decision, 'reversed_lines', v_reversed, 'by', v_name))
  on conflict (order_id, kind) do nothing;

  perform private.log_audit(
    p_tenant_id, 'SALES_CHANNEL_STOCK_REVIEW_RESOLVED', 'sales_channel_orders', o.id::text,
    jsonb_build_object('review_reason', o.stock_review_reason),
    jsonb_build_object('decision', p_decision, 'reversed_lines', v_reversed)
  );

  return private.sales_channel_process_order_stock(o.id);
end;
$$;

-- ---------------------------------------------------------------------
-- Notificações recebidas (deduplicação). Sem dados pessoais: só código,
-- loja, número do pedido e o momento da alteração. Acesso só por
-- service_role (RLS ligada, sem política).
-- ---------------------------------------------------------------------
create table public.sales_channel_push_events (
  id bigint generated always as identity primary key,
  channel text not null check (channel in ('mercadolivre', 'shopee', 'tiktokshop')),
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  push_code integer not null,
  external_account_id text check (external_account_id is null or char_length(external_account_id) <= 64),
  external_order_id text check (external_order_id is null or char_length(external_order_id) <= 64),
  received_at timestamptz not null default now(),
  attempts integer not null default 1,
  processed_at timestamptz,
  outcome text check (outcome is null or char_length(outcome) <= 64),
  constraint sales_channel_push_events_once unique (channel, dedupe_key)
);

create index sales_channel_push_events_received_idx on public.sales_channel_push_events (received_at);

alter table public.sales_channel_push_events enable row level security;
revoke all on public.sales_channel_push_events from anon, authenticated;

-- Registra a notificação. Devolve o id quando ela precisa ser processada
-- (nova, ou anterior sem conclusão) e null quando já foi concluída.
create function public.sales_channel_record_push(
  p_channel text,
  p_dedupe_key text,
  p_push_code integer,
  p_external_account_id text,
  p_external_order_id text
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
  v_processed timestamptz;
begin
  insert into public.sales_channel_push_events (channel, dedupe_key, push_code, external_account_id, external_order_id)
  values (p_channel, p_dedupe_key, p_push_code, p_external_account_id, p_external_order_id)
  on conflict (channel, dedupe_key) do update set attempts = public.sales_channel_push_events.attempts + 1
  returning id, processed_at into v_id, v_processed;

  -- Retenção: 30 dias (a Shopee reenvia por até 3 horas e guarda
  -- mensagens perdidas por 3 dias).
  delete from public.sales_channel_push_events
   where id in (
     select e.id from public.sales_channel_push_events e
      where e.received_at < now() - interval '30 days'
      order by e.received_at limit 200
   );

  return case when v_processed is null then v_id end;
end;
$$;

create function public.sales_channel_finish_push(p_id bigint, p_outcome text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.sales_channel_push_events
     set processed_at = now(), outcome = left(p_outcome, 64)
   where id = p_id;
$$;

revoke execute on function public.sales_channel_record_push(text, text, integer, text, text) from public, anon, authenticated;
revoke execute on function public.sales_channel_finish_push(bigint, text) from public, anon, authenticated;
grant execute on function public.sales_channel_record_push(text, text, integer, text, text) to service_role;
grant execute on function public.sales_channel_finish_push(bigint, text) to service_role;

-- ---------------------------------------------------------------------
-- Catálogo de anúncios lido do canal (uma linha por variação, ou uma
-- linha sem variação). Permite vincular anúncios antes da primeira venda.
-- O estoque do canal é só informativo: a VEXO não escreve nele.
-- ---------------------------------------------------------------------
alter table public.sales_channel_connections
  add column catalog_synced_at timestamptz,
  add column catalog_offset integer not null default 0 check (catalog_offset >= 0),
  add column catalog_error_code text check (catalog_error_code is null or char_length(catalog_error_code) <= 64);

create table public.sales_channel_listings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.sales_channel_connections (id),
  channel text not null check (channel in ('mercadolivre', 'shopee', 'tiktokshop')),
  external_account_id text not null,
  external_item_id text not null check (char_length(external_item_id) between 1 and 64),
  -- '' = anúncio sem variação (mesma convenção de sales_channel_listing_links).
  external_variation_id text not null default '' check (char_length(external_variation_id) <= 64),
  title text not null check (char_length(title) between 1 and 300),
  item_sku text check (item_sku is null or char_length(item_sku) <= 100),
  variation_sku text check (variation_sku is null or char_length(variation_sku) <= 100),
  variation_label text check (variation_label is null or char_length(variation_label) <= 200),
  item_status text check (item_status is null or char_length(item_status) <= 32),
  variation_status text check (variation_status is null or char_length(variation_status) <= 32),
  channel_stock integer,
  gtin text check (gtin is null or char_length(gtin) <= 32),
  external_updated_at timestamptz,
  present boolean not null default true,
  last_seen_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_channel_listings_unique
    unique (tenant_id, channel, external_account_id, external_item_id, external_variation_id)
);

create index sales_channel_listings_connection_idx on public.sales_channel_listings (connection_id, present, title);

create trigger set_updated_at before update on public.sales_channel_listings
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_listings
  for each row execute function private.prevent_tenant_id_change();

alter table public.sales_channel_listings enable row level security;
revoke all on public.sales_channel_listings from anon, authenticated;
grant select on public.sales_channel_listings to authenticated;
create policy "tenant staff with sales_channels.view can select" on public.sales_channel_listings for select to authenticated
  using (private.has_permission(tenant_id, 'sales_channels.view') or private.is_platform_admin());

-- Grava uma página do catálogo (service_role, depois da leitura no canal).
-- Para cada anúncio da página, variações que sumiram ficam present = false.
create function public.sales_channel_upsert_listings(p_connection_id uuid, p_listings jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_count integer;
begin
  select id, tenant_id, channel, external_account_id, status into v_conn
  from public.sales_channel_connections where id = p_connection_id;
  if v_conn.id is null or v_conn.status <> 'connected' then
    raise exception 'connection_not_active' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_listings) <> 'array' or jsonb_array_length(p_listings) > 500 then
    raise exception 'invalid_listings' using errcode = '22023';
  end if;

  with src as (
    select distinct on (x.external_item_id, coalesce(x.external_variation_id, ''))
           x.external_item_id, coalesce(x.external_variation_id, '') as external_variation_id,
           left(coalesce(nullif(trim(x.title), ''), 'Anúncio sem título'), 300) as title,
           left(x.item_sku, 100) as item_sku, left(x.variation_sku, 100) as variation_sku,
           left(x.variation_label, 200) as variation_label, left(x.item_status, 32) as item_status,
           left(x.variation_status, 32) as variation_status, x.channel_stock, left(x.gtin, 32) as gtin,
           x.external_updated_at
    from jsonb_to_recordset(p_listings) as x(
      external_item_id text, external_variation_id text, title text, item_sku text, variation_sku text,
      variation_label text, item_status text, variation_status text, channel_stock integer, gtin text,
      external_updated_at timestamptz
    )
    where x.external_item_id ~ '^[0-9A-Za-z_-]{1,64}$'
  ), upserted as (
    insert into public.sales_channel_listings (
      tenant_id, connection_id, channel, external_account_id, external_item_id, external_variation_id,
      title, item_sku, variation_sku, variation_label, item_status, variation_status, channel_stock, gtin,
      external_updated_at, present, last_seen_at
    )
    select v_conn.tenant_id, v_conn.id, v_conn.channel, v_conn.external_account_id, s.external_item_id,
           s.external_variation_id, s.title, s.item_sku, s.variation_sku, s.variation_label, s.item_status,
           s.variation_status, s.channel_stock, s.gtin, s.external_updated_at, true, now()
    from src s
    on conflict (tenant_id, channel, external_account_id, external_item_id, external_variation_id) do update set
      connection_id = excluded.connection_id,
      title = excluded.title,
      item_sku = excluded.item_sku,
      variation_sku = excluded.variation_sku,
      variation_label = excluded.variation_label,
      item_status = excluded.item_status,
      variation_status = excluded.variation_status,
      channel_stock = excluded.channel_stock,
      gtin = excluded.gtin,
      external_updated_at = excluded.external_updated_at,
      present = true,
      last_seen_at = excluded.last_seen_at
    returning external_item_id, external_variation_id
  ), hidden as (
    update public.sales_channel_listings l
       set present = false
     where l.tenant_id = v_conn.tenant_id and l.channel = v_conn.channel
       and l.external_account_id = v_conn.external_account_id and l.present
       and l.external_item_id in (select u.external_item_id from upserted u)
       and (l.external_item_id, l.external_variation_id) not in (select u.external_item_id, u.external_variation_id from upserted u)
    returning 1
  )
  select count(*) into v_count from upserted;
  return v_count;
end;
$$;

-- Estado da leitura do catálogo (retomada pelo offset em leituras longas).
create function public.sales_channel_set_catalog_state(
  p_connection_id uuid,
  p_offset integer,
  p_completed boolean,
  p_error_code text
)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.sales_channel_connections
     set catalog_offset = case when p_completed then 0 else greatest(coalesce(p_offset, 0), 0) end,
         catalog_synced_at = case when p_completed then now() else catalog_synced_at end,
         catalog_error_code = left(p_error_code, 64)
   where id = p_connection_id;
$$;

revoke execute on function public.sales_channel_upsert_listings(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.sales_channel_set_catalog_state(uuid, integer, boolean, text) from public, anon, authenticated;
grant execute on function public.sales_channel_upsert_listings(uuid, jsonb) to service_role;
grant execute on function public.sales_channel_set_catalog_state(uuid, integer, boolean, text) to service_role;

-- Vínculo a partir do catálogo, sem pedido. Mesmas validações de
-- sales_channel_confirm_listing_link; depois reprocessa os pedidos dessa
-- conta com linhas pendentes do mesmo anúncio/variação (até 200).
create function public.sales_channel_link_listing(
  p_tenant_id uuid,
  p_listing_id uuid,
  p_product_id uuid,
  p_variant_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_listing record;
  v_before record;
  v_link_id uuid;
  v_name text;
  v_order uuid;
  v_count integer := 0;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);

  select l.id, l.channel, l.external_account_id, l.external_item_id, l.external_variation_id
  into v_listing
  from public.sales_channel_listings l
  where l.id = p_listing_id and l.tenant_id = p_tenant_id;
  if v_listing.id is null then
    raise exception 'listing not found for this store' using errcode = 'P0002';
  end if;

  if not exists (select 1 from public.products p where p.id = p_product_id and p.tenant_id = p_tenant_id) then
    raise exception 'product is not available for this store' using errcode = 'P0001';
  end if;
  if p_variant_id is not null then
    if not exists (
      select 1 from public.product_variants v
      where v.id = p_variant_id and v.product_id = p_product_id and v.tenant_id = p_tenant_id
    ) then
      raise exception 'the selected option is not available for this product' using errcode = 'P0001';
    end if;
  elsif exists (select 1 from public.product_variants v where v.product_id = p_product_id and v.tenant_id = p_tenant_id) then
    raise exception 'this product requires selecting a variant' using errcode = 'P0001';
  end if;

  select left(coalesce(nullif(trim(p.full_name), ''), p.email), 200) into v_name
  from public.profiles p where p.id = auth.uid();

  select k.id, k.product_id, k.variant_id into v_before
  from public.sales_channel_listing_links k
  where k.tenant_id = p_tenant_id and k.channel = v_listing.channel and k.external_account_id = v_listing.external_account_id
    and k.external_item_id = v_listing.external_item_id and k.external_variation_id = v_listing.external_variation_id;

  insert into public.sales_channel_listing_links (
    tenant_id, channel, external_account_id, external_item_id, external_variation_id,
    product_id, variant_id, confirmed_by, confirmed_by_name, confirmed_at
  ) values (
    p_tenant_id, v_listing.channel, v_listing.external_account_id, v_listing.external_item_id, v_listing.external_variation_id,
    p_product_id, p_variant_id, auth.uid(), v_name, now()
  )
  on conflict (tenant_id, channel, external_account_id, external_item_id, external_variation_id) do update set
    product_id = excluded.product_id,
    variant_id = excluded.variant_id,
    confirmed_by = excluded.confirmed_by,
    confirmed_by_name = excluded.confirmed_by_name,
    confirmed_at = excluded.confirmed_at
  returning id into v_link_id;

  perform private.log_audit(
    p_tenant_id, 'SALES_CHANNEL_LISTING_LINKED', 'sales_channel_listing_links', v_link_id::text,
    case when v_before.id is null then null
         else jsonb_build_object('product_id', v_before.product_id, 'variant_id', v_before.variant_id) end,
    jsonb_build_object(
      'channel', v_listing.channel, 'external_item_id', v_listing.external_item_id,
      'external_variation_id', v_listing.external_variation_id, 'product_id', p_product_id,
      'variant_id', p_variant_id, 'source', 'catalog'
    )
  );

  for v_order in
    select distinct o.id
    from public.sales_channel_stock_lines l
    join public.sales_channel_orders o on o.id = l.order_id
    where o.tenant_id = p_tenant_id and o.channel = v_listing.channel
      and o.external_account_id = v_listing.external_account_id
      and l.external_item_id = v_listing.external_item_id
      and l.external_variation_id = v_listing.external_variation_id
      and l.status = 'pending'
    limit 200
  loop
    perform private.sales_channel_process_order_stock(v_order);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function public.sales_channel_link_listing(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.sales_channel_link_listing(uuid, uuid, uuid, uuid) to authenticated;

-- Catálogo do canal com o vínculo atual (leitura do painel). p_filter:
-- 'all', 'linked' ou 'unlinked'. p_query filtra por título ou SKU.
create function public.sales_channel_list_listings(
  p_tenant_id uuid,
  p_channel text,
  p_filter text,
  p_query text,
  p_limit integer,
  p_offset integer
)
returns table (
  listing_id uuid,
  external_item_id text,
  external_variation_id text,
  title text,
  item_sku text,
  variation_sku text,
  variation_label text,
  item_status text,
  variation_status text,
  channel_stock integer,
  link_id uuid,
  product_name text,
  variant_label text,
  linked_by_name text,
  linked_at timestamptz,
  total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_query text := left(trim(coalesce(p_query, '')), 100);
  v_pattern text;
begin
  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  if auth.uid() is null or not (private.has_permission(p_tenant_id, 'sales_channels.view') or private.is_platform_admin()) then
    raise exception 'insufficient permission to view sales channels' using errcode = '42501';
  end if;

  return query
  with base as (
    select l.*, k.id as k_id, k.product_id as k_product_id, k.variant_id as k_variant_id,
           k.confirmed_by_name as k_by, k.confirmed_at as k_at
    from public.sales_channel_listings l
    join public.sales_channel_connections c on c.id = l.connection_id and c.tenant_id = p_tenant_id
    left join public.sales_channel_listing_links k
      on k.tenant_id = l.tenant_id and k.channel = l.channel and k.external_account_id = l.external_account_id
     and k.external_item_id = l.external_item_id and k.external_variation_id = l.external_variation_id
    where l.tenant_id = p_tenant_id and l.channel = p_channel and l.present
      and c.status <> 'disconnected' and l.external_account_id = c.external_account_id
      and (coalesce(p_filter, 'all') = 'all'
           or (p_filter = 'linked' and k.id is not null)
           or (p_filter = 'unlinked' and k.id is null))
      and (v_query = ''
           or l.title ilike v_pattern
           or l.item_sku ilike v_pattern
           or l.variation_sku ilike v_pattern)
  )
  select b.id, b.external_item_id, b.external_variation_id, b.title, b.item_sku, b.variation_sku, b.variation_label,
         b.item_status, b.variation_status, b.channel_stock, b.k_id, p.name,
         case when b.k_variant_id is not null then private.sales_channel_variant_label(b.k_variant_id) end,
         b.k_by, b.k_at, count(*) over ()
  from base b
  left join public.products p on p.id = b.k_product_id and p.tenant_id = p_tenant_id
  order by (b.k_id is not null), b.title, b.external_item_id, b.external_variation_id
  limit least(greatest(coalesce(p_limit, 50), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$$;

revoke execute on function public.sales_channel_list_listings(uuid, text, text, text, integer, integer) from public, anon;
grant execute on function public.sales_channel_list_listings(uuid, text, text, text, integer, integer) to authenticated;
