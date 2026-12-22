-- TikTok Shop: conexão, pedidos, notificações e catálogo (JON-176).
--
-- Contratos conferidos na documentação oficial do Partner Center em
-- 22/12/2026 (Get Authorized Shops, Get Order List 202309, Get Order Detail
-- 202507, Search Products 202502, Get Product 202309, Webhooks overview).
--
-- 1. Regra de estoque do TikTok Shop em
--    private.sales_channel_order_stock_state, que ganha um terceiro
--    argumento (marcador do pedido, `external_status_detail`). O status
--    original do TikTok é gravado sem tradução; o marcador
--    `cancel_requested` vem de `is_buyer_request_cancel` e manda o pedido
--    pago para revisão. Mercado Livre e Shopee ignoram o marcador (sem
--    mudança de comportamento).
--    - pago (baixa): ON_HOLD, AWAITING_SHIPMENT, PARTIALLY_SHIPPING,
--      AWAITING_COLLECTION, IN_TRANSIT, DELIVERED, COMPLETED;
--    - cancelado: CANCELLED; demais (UNPAID, desconhecido): não pago.
-- 2. Antes da coleta (estorno automático no cancelamento): pacotes em
--    TO_FULFILL, PROCESSING ou CANCELLED e sem `collection_time`.
-- 3. `shop_cipher` (identificador cifrado da loja exigido nas chamadas) e
--    `catalog_cursor` (page_token do catálogo) na conexão.
-- 4. As funções que chamam a regra são redefinidas só para passar o
--    marcador: sales_channel_process_order_stock,
--    sales_channel_resolve_stock_review e sales_summary.

-- ---------------------------------------------------------------------
-- 1 e 2. Regras por canal
-- ---------------------------------------------------------------------
drop function private.sales_channel_order_stock_state(text, text);

create function private.sales_channel_order_stock_state(p_channel text, p_status text, p_detail text default null)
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
    when 'tiktokshop' then case
      when p_status = 'CANCELLED' then 'cancelled'
      when p_status in ('ON_HOLD', 'AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING', 'AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED')
        then case when p_detail = 'cancel_requested' then 'review' else 'paid' end
      else 'unpaid'
    end
    else 'unpaid'
  end;
$$;

revoke all on function private.sales_channel_order_stock_state(text, text, text) from public;

create or replace function private.sales_channel_pre_shipment(p_channel text, p_shipment_status text, p_shipped_at timestamptz)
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
    when 'tiktokshop' then p_shipment_status in ('TO_FULFILL', 'PROCESSING', 'CANCELLED')
    else false
  end, false);
$$;

-- ---------------------------------------------------------------------
-- 3. Conexão: shop_cipher e cursor do catálogo
-- ---------------------------------------------------------------------
alter table public.sales_channel_connections
  add column shop_cipher text check (shop_cipher is null or char_length(shop_cipher) between 1 and 256),
  add column catalog_cursor text check (catalog_cursor is null or char_length(catalog_cursor) between 1 and 1024);

comment on column public.sales_channel_connections.shop_cipher is
  'TikTok Shop: identificador cifrado da loja (Get Authorized Shops), exigido nas chamadas. Não é segredo nem token.';
comment on column public.sales_channel_connections.catalog_cursor is
  'TikTok Shop: page_token da leitura do catálogo em andamento (null = começar do início).';

create function public.sales_channel_set_shop_cipher(p_connection_id uuid, p_cipher text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.sales_channel_connections
     set shop_cipher = nullif(left(p_cipher, 256), '')
   where id = p_connection_id and channel = 'tiktokshop';
$$;

create function public.sales_channel_set_catalog_cursor(p_connection_id uuid, p_cursor text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.sales_channel_connections
     set catalog_cursor = nullif(left(p_cursor, 1024), '')
   where id = p_connection_id;
$$;

revoke execute on function public.sales_channel_set_shop_cipher(uuid, text) from public, anon, authenticated;
revoke execute on function public.sales_channel_set_catalog_cursor(uuid, text) from public, anon, authenticated;
grant execute on function public.sales_channel_set_shop_cipher(uuid, text) to service_role;
grant execute on function public.sales_channel_set_catalog_cursor(uuid, text) to service_role;

-- ---------------------------------------------------------------------
-- 4. Chamadores da regra passam o marcador (corpo igual ao anterior,
--    exceto a chamada e o motivo de revisão do TikTok Shop).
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
  v_state := private.sales_channel_order_stock_state(o.channel, o.external_status, o.external_status_detail);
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
    -- TikTok Shop: pedido pago com cancelamento pedido pelo comprador.
    -- Shopee: IN_CANCEL (cancelamento em análise) e TO_RETURN (devolução
    -- aberta). A devolução fica registrada: o pedido volta a COMPLETED
    -- quando a mercadoria retorna ao vendedor, e a revisão continua.
    if o.channel = 'shopee' and o.external_status = 'TO_RETURN' and v_has_open_sale then
      insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
      values (o.tenant_id, o.id, 'return_requested', jsonb_build_object('external_updated_at', o.external_updated_at))
      on conflict (order_id, kind) do nothing;
    end if;
    if v_has_open_sale then
      -- TikTok Shop: o status do pedido não muda com o pedido de
      -- cancelamento; o motivo vem do marcador (cancel_requested).
      v_review := case when o.channel = 'tiktokshop' and o.external_status_detail is not null
                       then o.external_status_detail else o.external_status end;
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
     and private.sales_channel_order_stock_state(o.channel, o.external_status, o.external_status_detail) = 'paid'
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

create or replace function public.sales_summary(p_tenant_id uuid, p_period text)
returns table (
  channel text,
  sold_amount numeric,
  sold_count bigint,
  review_amount numeric,
  review_count bigint,
  other_currency_count bigint,
  last_sale_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  v_start timestamptz;
begin
  if auth.uid() is null or not (private.has_permission(p_tenant_id, 'reports.view') or private.is_platform_admin()) then
    raise exception 'insufficient permission to view sales summary' using errcode = '42501';
  end if;

  v_start := case coalesce(p_period, 'today')
    when 'today' then v_today
    when '7d' then v_today - interval '6 days'
    when 'month' then date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'
  end;
  if v_start is null then
    raise exception 'invalid period' using errcode = '22023';
  end if;

  return query
  with marketplace as (
    select o.channel as ch,
           private.sales_channel_order_stock_state(o.channel, o.external_status, o.external_status_detail) as state,
           upper(coalesce(o.currency, 'BRL')) = 'BRL' as brl,
           coalesce(o.paid_amount, o.total_amount, 0) as amount,
           coalesce(o.external_closed_at, o.ordered_at) as at
    from public.sales_channel_orders o
    where o.tenant_id = p_tenant_id
      and coalesce(o.external_closed_at, o.ordered_at) >= v_start
  ),
  rows as (
    select m.ch, m.state, m.brl, m.amount, m.at from marketplace m where m.state in ('paid', 'review')
    union all
    select 'online', 'paid', true, o.total, o.created_at
    from public.orders o
    where o.tenant_id = p_tenant_id and o.created_at >= v_start
      and o.status in ('PAID', 'PREPARING', 'SHIPPED', 'DELIVERED')
    union all
    select 'pdv', 'paid', true, s.total, s.created_at
    from public.pos_sales s
    where s.tenant_id = p_tenant_id and s.created_at >= v_start and s.status = 'completed'
  ),
  channels(ch, position) as (
    values ('online', 1), ('pdv', 2), ('mercadolivre', 3), ('shopee', 4), ('tiktokshop', 5)
  )
  select c.ch,
         coalesce(sum(r.amount) filter (where r.state = 'paid' and r.brl), 0)::numeric(14, 2),
         count(r.*) filter (where r.state = 'paid' and r.brl),
         coalesce(sum(r.amount) filter (where r.state = 'review' and r.brl), 0)::numeric(14, 2),
         count(r.*) filter (where r.state = 'review' and r.brl),
         count(r.*) filter (where not r.brl),
         max(r.at) filter (where r.state = 'paid' and r.brl)
  from channels c
  left join rows r on r.ch = c.ch
  group by c.ch, c.position
  order by c.position;
end;
$$;
