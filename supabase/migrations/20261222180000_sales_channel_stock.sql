-- =====================================================================
-- Canais de venda — vínculo dos itens importados com o catálogo VEXO e
-- atualização do estoque local uma única vez por venda externa.
--
-- Aditiva. Nada é enviado ao marketplace: a integração externa continua
-- somente leitura. Checkout online, PDV e pedidos do VEXO não mudam.
--
-- Regras (detalhadas em docs/runbooks/sales-channels.md):
-- 1. A atualização de estoque nasce DESLIGADA por conexão. Cada ativação
--    abre um período [started_at, ended_at) em
--    sales_channel_stock_activations; pausar fecha o período e o
--    histórico é preservado.
-- 2. Elegibilidade: status do pedido no canal = 'paid' e a data de
--    confirmação do canal (Mercado Livre: date_closed, "quando a ordem
--    muda pela primeira vez para confirmed/paid e é descontada do estoque
--    do item") dentro de algum período ativo. Pedidos históricos ou
--    confirmados durante uma pausa nunca baixam, mesmo com vínculo
--    confirmado depois. Sem date_closed o pedido vai para revisão.
-- 3. Identidade da linha: pedido + anúncio + variação do anúncio. O
--    Mercado Livre não tem ID próprio por item do pedido e o importador
--    recria os itens a cada sincronização, então ID local e posição nunca
--    são usados. Linhas repetidas com o mesmo par são somadas.
-- 4. Uma baixa e no máximo um estorno por linha (chave única), gravados na
--    mesma transação que altera o saldo. O estorno usa exatamente a
--    variação e a quantidade da baixa, mesmo que o vínculo mude depois.
-- 5. Marcação terminal só para cancelamento integral confirmado
--    ('cancelled'). Depois dela, um 'paid' atrasado é ignorado.
--    pending_cancel, invalid, partially_refunded, regressão de paid e
--    divergência de quantidade vão para revisão do lojista.
-- 6. Estorno automático só quando o envio comprovadamente não saiu
--    (status do envio pending/handling/ready_to_ship/cancelled e sem data
--    de envio). Após o envio, ou sem informação de envio, ou com a
--    atualização pausada, o pedido fica em revisão até o lojista decidir
--    devolver ao estoque ou manter a baixa.
-- =====================================================================

-- Permissões: ver = sales_channels.view; vincular, reprocessar, ativar e
-- resolver revisão = sales_channels.manage (OWNER e ADMIN), já existentes.

-- ---------------------------------------------------------------------
-- Dados do canal necessários para decidir a baixa
-- ---------------------------------------------------------------------
alter table public.sales_channel_orders
  add column external_closed_at timestamptz,
  add column shipping_id text check (shipping_id is null or char_length(shipping_id) <= 64),
  add column shipment_status text check (shipment_status is null or char_length(shipment_status) <= 64),
  add column shipment_shipped_at timestamptz,
  add column shipment_checked_at timestamptz,
  add column stock_status text not null default 'none'
    check (stock_status in ('none', 'pending', 'applied', 'review', 'reversed', 'error')),
  add column stock_reason text check (stock_reason is null or char_length(stock_reason) <= 64),
  add column stock_review_reason text check (stock_review_reason is null or char_length(stock_review_reason) <= 64),
  add column stock_review_resolved_reasons text[] not null default '{}',
  add column stock_review_resolved_by uuid references auth.users (id) on delete set null,
  add column stock_review_resolved_by_name text,
  add column stock_review_resolved_at timestamptz,
  add column stock_review_decision text check (stock_review_decision is null or stock_review_decision in ('restock', 'keep')),
  add column stock_cancelled_at timestamptz,
  add column stock_processed_at timestamptz;

comment on column public.sales_channel_orders.external_closed_at is
  'Data de confirmação do pedido no canal (Mercado Livre: date_closed). Define a elegibilidade para baixa.';
comment on column public.sales_channel_orders.stock_cancelled_at is
  'Marcação terminal: cancelamento integral confirmado pelo canal. Depois dela, status "paid" atrasado não reabre a venda.';

create index sales_channel_orders_stock_status_idx
  on public.sales_channel_orders (tenant_id, stock_status)
  where stock_status in ('pending', 'review', 'error');

-- ---------------------------------------------------------------------
-- Períodos de ativação (histórico preservado)
-- ---------------------------------------------------------------------
create table public.sales_channel_stock_activations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.sales_channel_connections (id),
  started_at timestamptz not null default now(),
  started_by uuid references auth.users (id) on delete set null,
  started_by_name text,
  ended_at timestamptz,
  ended_by uuid references auth.users (id) on delete set null,
  ended_by_name text,
  constraint sales_channel_stock_activations_period check (ended_at is null or ended_at >= started_at)
);

create unique index sales_channel_stock_activations_one_open
  on public.sales_channel_stock_activations (connection_id) where ended_at is null;
create index sales_channel_stock_activations_connection_idx
  on public.sales_channel_stock_activations (connection_id, started_at);

-- ---------------------------------------------------------------------
-- Vínculo anúncio/variação do canal → produto/variação do VEXO
-- ---------------------------------------------------------------------
create table public.sales_channel_listing_links (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  channel text not null check (channel in ('mercadolivre', 'shopee', 'tiktokshop')),
  external_account_id text not null,
  external_item_id text not null check (char_length(external_item_id) between 1 and 64),
  -- '' = anúncio sem variação.
  external_variation_id text not null default '' check (char_length(external_variation_id) <= 64),
  product_id uuid not null references public.products (id) on delete cascade,
  variant_id uuid references public.product_variants (id) on delete cascade,
  confirmed_by uuid references auth.users (id) on delete set null,
  confirmed_by_name text,
  confirmed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_channel_listing_links_unique
    unique (tenant_id, channel, external_account_id, external_item_id, external_variation_id)
);

create trigger set_updated_at before update on public.sales_channel_listing_links
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_listing_links
  for each row execute function private.prevent_tenant_id_change();

-- ---------------------------------------------------------------------
-- Linhas estáveis do pedido (pedido + anúncio + variação)
-- ---------------------------------------------------------------------
create table public.sales_channel_stock_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  order_id uuid not null references public.sales_channel_orders (id),
  line_key text not null check (char_length(line_key) between 2 and 140),
  external_item_id text not null,
  external_variation_id text not null default '',
  title text not null,
  variation_label text,
  seller_sku text,
  -- Quantidade da última importação (soma das linhas com o mesmo par); 0 se a linha sumiu.
  quantity integer not null check (quantity >= 0),
  present boolean not null default true,
  -- waiting: nada a fazer agora; pending: precisa de ação (reason);
  -- applied: estoque baixado; reversed: baixa estornada.
  status text not null default 'waiting' check (status in ('waiting', 'pending', 'applied', 'reversed')),
  reason text check (reason is null or char_length(reason) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_channel_stock_lines_unique unique (order_id, line_key)
);

create index sales_channel_stock_lines_tenant_idx on public.sales_channel_stock_lines (tenant_id);

create trigger set_updated_at before update on public.sales_channel_stock_lines
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_stock_lines
  for each row execute function private.prevent_tenant_id_change();

-- ---------------------------------------------------------------------
-- Movimentos: uma baixa e no máximo um estorno por linha
-- ---------------------------------------------------------------------
create table public.sales_channel_stock_movements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  order_id uuid not null references public.sales_channel_orders (id),
  line_id uuid not null references public.sales_channel_stock_lines (id),
  kind text not null check (kind in ('sale', 'reversal')),
  -- Destino gravado sem FK de propósito: o estorno precisa do destino
  -- original mesmo que o vínculo mude ou a variação seja excluída.
  product_id uuid not null,
  variant_id uuid,
  product_name text not null,
  variant_label text,
  quantity integer not null check (quantity > 0),
  stock_tracked boolean not null,
  link_id uuid,
  reason text not null check (reason in ('paid_order', 'cancelled_before_shipment', 'manual_restock')),
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  constraint sales_channel_stock_movements_once unique (line_id, kind)
);

create index sales_channel_stock_movements_order_idx on public.sales_channel_stock_movements (order_id);
create index sales_channel_stock_movements_tenant_idx on public.sales_channel_stock_movements (tenant_id, created_at desc);

-- ---------------------------------------------------------------------
-- Eventos para conciliação (um registro por tipo e pedido)
-- ---------------------------------------------------------------------
create table public.sales_channel_stock_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  order_id uuid not null references public.sales_channel_orders (id),
  kind text not null check (char_length(kind) between 1 and 64),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint sales_channel_stock_events_once unique (order_id, kind)
);

-- ---------------------------------------------------------------------
-- RLS: leitura para quem vê canais; escrita só pelas funções abaixo
-- ---------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'sales_channel_stock_activations', 'sales_channel_listing_links', 'sales_channel_stock_lines',
    'sales_channel_stock_movements', 'sales_channel_stock_events'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format(
      'create policy "tenant staff with sales_channels.view can select" on public.%I for select to authenticated
         using (private.has_permission(tenant_id, ''sales_channels.view'') or private.is_platform_admin())', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Helpers privados
-- ---------------------------------------------------------------------
create function private.sales_channel_require_stock_manager(p_tenant_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, 'sales_channels.manage') then
    raise exception 'insufficient permission to manage sales channel stock' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.tenants t where t.id = p_tenant_id and t.status not in ('suspended', 'deleted')
  ) then
    raise exception 'store is not available' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function private.sales_channel_require_stock_manager(uuid) from public;

create function private.sales_channel_variant_label(p_variant_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select string_agg(pov.value, ' / ' order by po.position)
  from public.product_variant_options pvo
  join public.product_option_values pov on pov.id = pvo.product_option_value_id
  join public.product_options po on po.id = pov.product_option_id
  where pvo.variant_id = p_variant_id
$$;

revoke all on function private.sales_channel_variant_label(uuid) from public;

-- Estorna, uma única vez, cada baixa ainda não estornada do pedido, na
-- variação e na quantidade gravadas na baixa. Chamador trava o pedido.
create function private.sales_channel_reverse_order_stock(p_order_id uuid, p_reason text, p_actor uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sale record;
  v_tracked boolean;
  v_count integer := 0;
  v_actor_name text;
begin
  if p_actor is not null then
    select left(coalesce(nullif(trim(p.full_name), ''), p.email), 200) into v_actor_name
    from public.profiles p where p.id = p_actor;
  end if;

  for v_sale in
    select m.*
    from public.sales_channel_stock_movements m
    where m.order_id = p_order_id and m.kind = 'sale'
      and not exists (
        select 1 from public.sales_channel_stock_movements r
        where r.line_id = m.line_id and r.kind = 'reversal'
      )
    -- Mesma ordem canônica de travamento do checkout e do PDV.
    order by coalesce(m.variant_id, m.product_id), m.product_id
  loop
    v_tracked := false;
    if v_sale.stock_tracked then
      update public.product_inventory
         set stock_quantity = stock_quantity + v_sale.quantity
       where product_id = v_sale.product_id
         and tenant_id = v_sale.tenant_id
         and variant_id is not distinct from v_sale.variant_id;
      v_tracked := found;
    end if;

    insert into public.sales_channel_stock_movements (
      tenant_id, order_id, line_id, kind, product_id, variant_id, product_name, variant_label,
      quantity, stock_tracked, link_id, reason, created_by, created_by_name
    ) values (
      v_sale.tenant_id, v_sale.order_id, v_sale.line_id, 'reversal', v_sale.product_id, v_sale.variant_id,
      v_sale.product_name, v_sale.variant_label, v_sale.quantity, v_tracked, v_sale.link_id, p_reason,
      p_actor, v_actor_name
    );

    update public.sales_channel_stock_lines set status = 'reversed', reason = null where id = v_sale.line_id;
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function private.sales_channel_reverse_order_stock(uuid, text, uuid) from public;

-- Núcleo: decide e aplica a movimentação de estoque de um pedido. Roda na
-- mesma transação da importação (sales_channel_upsert_order) e dos
-- reprocessamentos. Idempotente: pode ser chamado quantas vezes for.
create function private.sales_channel_process_order_stock(p_order_id uuid)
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
begin
  select so.* into o from public.sales_channel_orders so where so.id = p_order_id for update;
  if o.id is null then
    raise exception 'order_not_found' using errcode = 'P0002';
  end if;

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
    if o.external_status = 'paid' then
      insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
      values (o.tenant_id, o.id, 'paid_after_cancel_ignored', jsonb_build_object('external_updated_at', o.external_updated_at))
      on conflict (order_id, kind) do nothing;
    end if;
    v_review := o.stock_review_reason;
    v_reason := o.stock_reason;

  elsif o.external_status = 'cancelled' then
    v_terminal := true;
    update public.sales_channel_orders set stock_cancelled_at = now() where id = o.id;
    if not v_has_open_sale then
      v_reason := case when v_has_sale then 'reversed' else 'cancelled_without_movement' end;
    elsif not v_active then
      v_review := 'cancelled_while_paused';
      insert into public.sales_channel_stock_events (tenant_id, order_id, kind, detail)
      values (o.tenant_id, o.id, 'cancelled_while_paused', jsonb_build_object('shipment_status', o.shipment_status))
      on conflict (order_id, kind) do nothing;
    elsif o.shipment_status in ('pending', 'handling', 'ready_to_ship', 'cancelled') and o.shipment_shipped_at is null then
      perform private.sales_channel_reverse_order_stock(o.id, 'cancelled_before_shipment', null);
      v_reason := 'cancelled_before_shipment';
    elsif o.shipment_status is null then
      v_review := 'cancelled_shipment_unknown';
    else
      v_review := 'cancelled_after_shipment';
    end if;

  elsif o.external_status in ('pending_cancel', 'invalid', 'partially_refunded') then
    if v_has_open_sale then
      v_review := o.external_status;
    else
      v_reason := 'not_paid';
    end if;

  elsif o.external_status <> 'paid' then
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
    if v_has_reversal then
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
  elsif v_terminal or o.external_status <> 'paid' or v_reason is distinct from 'paused' then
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

-- ---------------------------------------------------------------------
-- Importação: mesma função, agora com data de confirmação, envio e a
-- decisão de estoque na mesma transação. Comportamento anterior mantido.
-- ---------------------------------------------------------------------
create or replace function public.sales_channel_upsert_order(p_connection_id uuid, p_order jsonb)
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
  v_shipment_known boolean := coalesce((p_order ->> 'shipment_known')::boolean, false);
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
    item_count, ordered_at, external_updated_at, last_synced_at,
    external_closed_at, shipping_id, shipment_status, shipment_shipped_at, shipment_checked_at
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
    now(),
    nullif(p_order ->> 'external_closed_at', '')::timestamptz,
    nullif(p_order ->> 'shipping_id', ''),
    case when v_shipment_known then nullif(p_order ->> 'shipment_status', '') end,
    case when v_shipment_known then nullif(p_order ->> 'shipment_shipped_at', '')::timestamptz end,
    case when v_shipment_known then now() end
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
    last_synced_at = now(),
    -- A data de confirmação não some depois de conhecida.
    external_closed_at = coalesce(excluded.external_closed_at, public.sales_channel_orders.external_closed_at),
    shipping_id = coalesce(excluded.shipping_id, public.sales_channel_orders.shipping_id),
    -- Envio só é sobrescrito quando esta importação consultou o envio.
    shipment_status = case when v_shipment_known then excluded.shipment_status else public.sales_channel_orders.shipment_status end,
    shipment_shipped_at = case when v_shipment_known then excluded.shipment_shipped_at else public.sales_channel_orders.shipment_shipped_at end,
    shipment_checked_at = case when v_shipment_known then now() else public.sales_channel_orders.shipment_checked_at end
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

  -- Estoque na mesma transação. Uma falha inesperada aqui não descarta o
  -- pedido importado: fica 'error' e pode ser reprocessado.
  begin
    perform private.sales_channel_process_order_stock(v_order_id);
  exception when others then
    update public.sales_channel_orders
       set stock_status = 'error', stock_reason = left('db_' || sqlstate, 64), stock_processed_at = now()
     where id = v_order_id;
  end;

  return case when v_inserted then 'inserted' else 'updated' end;
end;
$$;

revoke execute on function public.sales_channel_upsert_order(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.sales_channel_upsert_order(uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------
-- Funções do painel (sessão do lojista)
-- ---------------------------------------------------------------------

-- Ativa ou pausa a atualização de estoque de uma conexão.
create function public.sales_channel_set_stock_sync(p_tenant_id uuid, p_connection_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_open record;
  v_name text;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);
  if p_enabled is null then
    raise exception 'enabled flag is required' using errcode = '22023';
  end if;

  select id, tenant_id, status into v_conn
  from public.sales_channel_connections
  where id = p_connection_id and tenant_id = p_tenant_id
  for update;
  if v_conn.id is null then
    raise exception 'sales channel connection not found for this store' using errcode = 'P0002';
  end if;

  select left(coalesce(nullif(trim(p.full_name), ''), p.email), 200) into v_name
  from public.profiles p where p.id = auth.uid();

  select * into v_open from public.sales_channel_stock_activations
  where connection_id = p_connection_id and ended_at is null;

  if p_enabled then
    if v_conn.status <> 'connected' then
      raise exception 'connection must be connected to enable stock updates' using errcode = 'P0001';
    end if;
    if v_open.id is null then
      insert into public.sales_channel_stock_activations (tenant_id, connection_id, started_by, started_by_name)
      values (p_tenant_id, p_connection_id, auth.uid(), v_name)
      returning * into v_open;
      perform private.log_audit(
        p_tenant_id, 'SALES_CHANNEL_STOCK_ENABLED', 'sales_channel_connections', p_connection_id::text,
        null, jsonb_build_object('started_at', v_open.started_at)
      );
    end if;
    return jsonb_build_object('enabled', true, 'startedAt', v_open.started_at);
  end if;

  if v_open.id is not null then
    update public.sales_channel_stock_activations
       set ended_at = greatest(now(), started_at), ended_by = auth.uid(), ended_by_name = v_name
     where id = v_open.id;
    perform private.log_audit(
      p_tenant_id, 'SALES_CHANNEL_STOCK_PAUSED', 'sales_channel_connections', p_connection_id::text,
      jsonb_build_object('started_at', v_open.started_at), jsonb_build_object('ended_at', now())
    );
  end if;
  return jsonb_build_object('enabled', false, 'startedAt', null);
end;
$$;

-- Desconectar, reconectar outra conta ou trocar a conta encerra o período
-- ativo. A reconexão nunca reabre sozinha: o lojista ativa de novo, e
-- vendas do intervalo desconectado continuam fora de qualquer período.
create function private.sales_channel_close_activation_on_connection_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open public.sales_channel_stock_activations%rowtype;
begin
  if (new.status = 'disconnected' and old.status is distinct from 'disconnected')
     or new.external_account_id is distinct from old.external_account_id then
    update public.sales_channel_stock_activations
       set ended_at = greatest(now(), started_at), ended_by = null,
           ended_by_name = case when new.status = 'disconnected' then 'Conexão encerrada' else 'Conta do canal alterada' end
     where connection_id = new.id and ended_at is null
     returning * into v_open;
    if v_open.id is not null then
      perform private.log_audit(
        new.tenant_id, 'SALES_CHANNEL_STOCK_PAUSED', 'sales_channel_connections', new.id::text,
        jsonb_build_object('started_at', v_open.started_at),
        jsonb_build_object('ended_at', v_open.ended_at, 'reason', case when new.status = 'disconnected' then 'disconnected' else 'account_changed' end)
      );
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.sales_channel_close_activation_on_connection_change() from public, anon, authenticated;

create trigger sales_channel_close_stock_activation
after update of status, external_account_id on public.sales_channel_connections
for each row execute function private.sales_channel_close_activation_on_connection_change();

-- Busca no catálogo para vincular (mesmas regras de venda do PDV).
create function public.sales_channel_search_catalog(p_tenant_id uuid, p_query text)
returns table (
  product_id uuid,
  variant_id uuid,
  product_name text,
  variant_label text,
  sku text,
  barcode text,
  stock_quantity integer,
  exact_match boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_query text := trim(coalesce(p_query, ''));
  v_pattern text;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);

  if char_length(v_query) < 2 or char_length(v_query) > 100 then
    return;
  end if;

  v_pattern := '%' || replace(replace(replace(v_query, '\', '\\'), '%', '\%'), '_', '\_') || '%';

  return query
  with candidates as (
    select p.id as product_id, null::uuid as variant_id, p.name as product_name, null::text as variant_label,
           p.sku, p.barcode, inv.stock_quantity
    from public.products p
    left join public.product_inventory inv
      on inv.product_id = p.id and inv.tenant_id = p.tenant_id and inv.variant_id is null
    where p.tenant_id = p_tenant_id
      and not exists (select 1 from public.product_variants pv where pv.product_id = p.id and pv.tenant_id = p_tenant_id)
    union all
    select p.id, v.id, p.name, private.sales_channel_variant_label(v.id), v.sku, v.barcode, inv.stock_quantity
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.tenant_id = v.tenant_id
    left join public.product_inventory inv on inv.variant_id = v.id and inv.tenant_id = v.tenant_id
    where v.tenant_id = p_tenant_id
  )
  select c.product_id, c.variant_id, c.product_name, c.variant_label, c.sku, c.barcode, c.stock_quantity,
         coalesce(c.sku = v_query or c.barcode = v_query, false) as exact_match
  from candidates c
  where c.sku = v_query
     or c.barcode = v_query
     or c.product_name ilike v_pattern
     or c.sku ilike v_pattern
  order by coalesce(c.sku = v_query or c.barcode = v_query, false) desc, c.product_name, c.variant_label nulls first
  limit 40;
end;
$$;

-- Confirma (ou troca) o vínculo de uma linha importada. Os identificadores
-- externos vêm da linha gravada, nunca do navegador. Reprocessa o pedido.
create function public.sales_channel_confirm_listing_link(
  p_tenant_id uuid,
  p_line_id uuid,
  p_product_id uuid,
  p_variant_id uuid default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_line record;
  v_before record;
  v_link_id uuid;
  v_name text;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);

  select l.id, l.order_id, l.external_item_id, l.external_variation_id, o.channel, o.external_account_id
  into v_line
  from public.sales_channel_stock_lines l
  join public.sales_channel_orders o on o.id = l.order_id
  where l.id = p_line_id and l.tenant_id = p_tenant_id and o.tenant_id = p_tenant_id;
  if v_line.id is null then
    raise exception 'order line not found for this store' using errcode = 'P0002';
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
  where k.tenant_id = p_tenant_id and k.channel = v_line.channel and k.external_account_id = v_line.external_account_id
    and k.external_item_id = v_line.external_item_id and k.external_variation_id = v_line.external_variation_id;

  insert into public.sales_channel_listing_links (
    tenant_id, channel, external_account_id, external_item_id, external_variation_id,
    product_id, variant_id, confirmed_by, confirmed_by_name, confirmed_at
  ) values (
    p_tenant_id, v_line.channel, v_line.external_account_id, v_line.external_item_id, v_line.external_variation_id,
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
      'channel', v_line.channel, 'external_item_id', v_line.external_item_id,
      'external_variation_id', v_line.external_variation_id, 'product_id', p_product_id, 'variant_id', p_variant_id
    )
  );

  return private.sales_channel_process_order_stock(v_line.order_id);
end;
$$;

create function public.sales_channel_reprocess_order_stock(p_tenant_id uuid, p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);
  if not exists (select 1 from public.sales_channel_orders o where o.id = p_order_id and o.tenant_id = p_tenant_id) then
    raise exception 'sales channel order not found for this store' using errcode = 'P0002';
  end if;
  return private.sales_channel_process_order_stock(p_order_id);
end;
$$;

-- Reprocessa até 200 pedidos com pendência de ação ou erro da loja.
create function public.sales_channel_reprocess_pending_stock(p_tenant_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_count integer := 0;
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);
  for v_id in
    select o.id from public.sales_channel_orders o
    where o.tenant_id = p_tenant_id and o.stock_status in ('pending', 'error')
    order by o.ordered_at
    limit 200
  loop
    perform private.sales_channel_process_order_stock(v_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- Decisão do lojista sobre um pedido em revisão: devolver ao estoque (uma
-- única vez, na variação e quantidade da baixa original) ou manter a baixa.
create function public.sales_channel_resolve_stock_review(p_tenant_id uuid, p_order_id uuid, p_decision text)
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
  if p_decision = 'restock' and o.external_status = 'paid' then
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

-- Vínculo atual de cada linha do pedido com nomes do catálogo (leitura).
create function public.sales_channel_order_line_links(p_tenant_id uuid, p_order_id uuid)
returns table (
  line_id uuid,
  link_id uuid,
  product_id uuid,
  variant_id uuid,
  product_name text,
  variant_label text,
  sku text,
  confirmed_by_name text,
  confirmed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not private.has_permission(p_tenant_id, 'sales_channels.view') then
    raise exception 'insufficient permission to view sales channels' using errcode = '42501';
  end if;

  return query
  select l.id, k.id, k.product_id, k.variant_id, p.name,
         case when k.variant_id is not null then private.sales_channel_variant_label(k.variant_id) end,
         coalesce(v.sku, p.sku), k.confirmed_by_name, k.confirmed_at
  from public.sales_channel_stock_lines l
  join public.sales_channel_orders o on o.id = l.order_id and o.tenant_id = p_tenant_id
  join public.sales_channel_listing_links k
    on k.tenant_id = p_tenant_id and k.channel = o.channel and k.external_account_id = o.external_account_id
   and k.external_item_id = l.external_item_id and k.external_variation_id = l.external_variation_id
  join public.products p on p.id = k.product_id
  left join public.product_variants v on v.id = k.variant_id
  where l.order_id = p_order_id and l.tenant_id = p_tenant_id;
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.sales_channel_set_stock_sync(uuid, uuid, boolean)',
    'public.sales_channel_search_catalog(uuid, text)',
    'public.sales_channel_confirm_listing_link(uuid, uuid, uuid, uuid)',
    'public.sales_channel_reprocess_order_stock(uuid, uuid)',
    'public.sales_channel_reprocess_pending_stock(uuid)',
    'public.sales_channel_resolve_stock_review(uuid, uuid, text)',
    'public.sales_channel_order_line_links(uuid, uuid)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;
