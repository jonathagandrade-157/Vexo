-- Publicar anúncios dos canais na loja VEXO (JON-177).
--
-- O lojista escolhe um anúncio lido do canal e a VEXO cria (ou reaproveita)
-- o produto da vitrine, com título, descrição, variações, preço inicial e o
-- estoque lido do canal como saldo inicial. Regras:
--   - nunca duplica página: se o anúncio (ou outro canal) já está vinculado
--     a um produto, ou se o SKU já existe num produto, vincula a ele sem
--     mexer em preço, descrição ou saldo da loja;
--   - correspondência ambígua (SKU em vários produtos, variações que não
--     batem, mesmo nome sem SKU, dados faltando) vai para revisão, sem criar;
--   - pausar o anúncio no canal tira o produto da vitrine só se nenhum outro
--     anúncio ativo sustentar a publicação e o lojista não tiver decidido
--     manter o produto publicado;
--   - adesão por loja e canal para os anúncios novos (desligada por padrão).
--
-- Os detalhes do anúncio (descrição, preços, opções) chegam como rascunho
-- montado no servidor a partir da API do canal; quantidade e identidade das
-- variações vêm sempre do catálogo já gravado, nunca do rascunho.

alter table public.sales_channel_connections
  add column publish_new_listings boolean not null default false,
  add column publish_new_listings_since timestamptz;

create table public.sales_channel_listing_imports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.sales_channel_connections (id) on delete cascade,
  channel text not null check (channel in ('mercadolivre', 'shopee', 'tiktokshop')),
  external_item_id text not null check (char_length(external_item_id) between 1 and 64),
  product_id uuid references public.products (id) on delete set null,
  status text not null check (status in ('imported', 'linked', 'review')),
  reason text check (reason is null or char_length(reason) <= 64),
  source text not null check (source in ('manual', 'auto')),
  -- O produto acompanha a situação dos anúncios (sai da vitrine se todos
  -- pausarem). false = o lojista decidiu manter publicado.
  follow_channel_status boolean not null default true,
  paused_by_channel boolean not null default false,
  created_by uuid references auth.users (id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sales_channel_listing_imports_unique unique (connection_id, external_item_id)
);
create index sales_channel_listing_imports_product on public.sales_channel_listing_imports (product_id) where product_id is not null;
create index sales_channel_listing_imports_tenant on public.sales_channel_listing_imports (tenant_id, updated_at desc);

create trigger set_updated_at before update on public.sales_channel_listing_imports
  for each row execute function private.set_updated_at();
create trigger prevent_tenant_id_change before update on public.sales_channel_listing_imports
  for each row execute function private.prevent_tenant_id_change();

alter table public.sales_channel_listing_imports enable row level security;
create policy "tenant staff with sales_channels.view can select" on public.sales_channel_listing_imports
  for select to authenticated
  using (private.has_permission(tenant_id, 'sales_channels.view') or private.is_platform_admin());
revoke all on public.sales_channel_listing_imports from anon, authenticated;
grant select on public.sales_channel_listing_imports to authenticated;

-- Situação de anúncio que conta como "à venda" no canal.
create function private.sales_channel_listing_active(p_status text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select upper(coalesce(p_status, '')) in ('NORMAL', 'ACTIVATE', 'ACTIVE', 'LIVE');
$$;

create function private.sales_channel_slug(p_title text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(nullif(left(trim(both '-' from regexp_replace(
    translate(lower(coalesce(p_title, '')), 'áàâãäåéèêëíìîïóòôõöúùûüçñý', 'aaaaaaeeeeiiiiooooouuuucny'),
    '[^a-z0-9]+', '-', 'g')), 80), ''), 'produto');
$$;

-- ---------------------------------------------------------------------
-- Plano de importação (sem escrita): o que vai acontecer com o anúncio.
-- action: create | link | already | review. Para review, reason explica.
-- ---------------------------------------------------------------------
create function private.sales_channel_plan_import(p_tenant_id uuid, p_connection_id uuid, p_item text, p_draft jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_rows jsonb;
  v_count integer;
  v_missing integer;
  v_products uuid[];
  v_product record;
  v_unmapped integer;
  v_title text := left(trim(coalesce(p_draft ->> 'title', '')), 150);
  v_option_sets integer;
  v_combos integer;
  v_no_price integer;
  v_no_options integer;
begin
  select id, tenant_id, channel, external_account_id, status into v_conn
  from public.sales_channel_connections where id = p_connection_id and tenant_id = p_tenant_id;
  if v_conn.id is null then
    raise exception 'sales channel connection not found for this store' using errcode = 'P0002';
  end if;
  if v_conn.status <> 'connected' then
    raise exception 'connection_not_active' using errcode = 'P0001';
  end if;
  if p_draft is null or jsonb_typeof(p_draft) <> 'object' or jsonb_typeof(coalesce(p_draft -> 'variations', '[]'::jsonb)) <> 'array' then
    raise exception 'invalid_draft' using errcode = '22023';
  end if;

  -- Variações do catálogo gravado + dados do rascunho + vínculo + candidato por SKU.
  with listing as (
    select l.external_variation_id, l.title, l.variation_label, l.channel_stock,
           coalesce(nullif(l.variation_sku, ''), nullif(l.item_sku, '')) as listing_sku
    from public.sales_channel_listings l
    where l.connection_id = p_connection_id and l.external_item_id = p_item and l.present
  ), draft as (
    select coalesce(d ->> 'external_variation_id', '') as external_variation_id,
           case when jsonb_typeof(d -> 'price') = 'number' then round((d ->> 'price')::numeric, 2) end as price,
           nullif(left(trim(coalesce(d ->> 'sku', '')), 100), '') as sku,
           coalesce(d -> 'options', '[]'::jsonb) as options
    from jsonb_array_elements(p_draft -> 'variations') d
    where jsonb_typeof(d) = 'object'
  ), joined as (
    select li.external_variation_id, li.variation_label, li.channel_stock,
           coalesce(dr.sku, li.listing_sku) as sku, dr.price, coalesce(dr.options, '[]'::jsonb) as options,
           dr.external_variation_id is not null as has_draft,
           k.product_id as linked_product, k.variant_id as linked_variant
    from listing li
    left join draft dr on dr.external_variation_id = li.external_variation_id
    left join public.sales_channel_listing_links k
      on k.tenant_id = p_tenant_id and k.channel = v_conn.channel and k.external_account_id = v_conn.external_account_id
     and k.external_item_id = p_item and k.external_variation_id = li.external_variation_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'external_variation_id', j.external_variation_id,
           'label', j.variation_label,
           'channel_stock', j.channel_stock,
           'sku', j.sku,
           'price', j.price,
           'options', j.options,
           'has_draft', j.has_draft,
           'linked_product', j.linked_product,
           'linked_variant', j.linked_variant
         ) order by j.external_variation_id), '[]'::jsonb)
  into v_rows
  from joined j;

  v_count := jsonb_array_length(v_rows);
  if v_count = 0 then
    raise exception 'listing not found for this store' using errcode = 'P0002';
  end if;

  select count(*) filter (where not (r ->> 'has_draft')::boolean) into v_missing from jsonb_array_elements(v_rows) r;

  -- 1) Já vinculado (por este ou outro caminho): reaproveita o produto.
  select array_agg(distinct (r ->> 'linked_product')::uuid) filter (where r ->> 'linked_product' is not null)
  into v_products from jsonb_array_elements(v_rows) r;

  if coalesce(array_length(v_products, 1), 0) = 0 then
    -- 2) Mesmo SKU já cadastrado na loja (outro canal ou cadastro manual).
    select array_agg(distinct x.product_id) into v_products
    from (
      select v.product_id from public.product_variants v
      where v.tenant_id = p_tenant_id and v.sku in (select r ->> 'sku' from jsonb_array_elements(v_rows) r)
      union
      select p.id from public.products p
      where p.tenant_id = p_tenant_id and p.sku in (select r ->> 'sku' from jsonb_array_elements(v_rows) r)
    ) x;
  end if;

  if coalesce(array_length(v_products, 1), 0) > 1 then
    return jsonb_build_object('action', 'review', 'reason', 'several_products', 'variations', v_rows);
  end if;

  if coalesce(array_length(v_products, 1), 0) = 1 then
    select p.id, p.name, p.slug, p.status, exists (select 1 from public.product_variants v where v.product_id = p.id) as has_variants
    into v_product from public.products p where p.id = v_products[1];

    -- Cada variação do anúncio precisa de um destino único no produto.
    with mapped as (
      select r,
             case
               when r ->> 'linked_product' is not null then coalesce(r ->> 'linked_variant', 'none')
               when not v_product.has_variants and v_count = 1 then 'none'
               else (
                 select min(v.id::text) from public.product_variants v
                 where v.product_id = v_product.id and v.sku is not null and v.sku = r ->> 'sku'
               )
             end as target
      from jsonb_array_elements(v_rows) r
    )
    select count(*) filter (where target is null), coalesce(jsonb_agg(r || jsonb_build_object('target_variant', nullif(target, 'none'))), '[]'::jsonb)
    into v_unmapped, v_rows
    from mapped;

    if v_unmapped > 0 or (select count(distinct r ->> 'target_variant') from jsonb_array_elements(v_rows) r) < (
      select count(*) from jsonb_array_elements(v_rows) r where r ->> 'target_variant' is not null
    ) then
      return jsonb_build_object('action', 'review', 'reason', 'variation_mismatch', 'product_id', v_product.id,
        'product_name', v_product.name, 'product_slug', v_product.slug, 'variations', v_rows);
    end if;

    return jsonb_build_object(
      'action', case when (select bool_and(r ->> 'linked_product' is not null) from jsonb_array_elements(v_rows) r) then 'already' else 'link' end,
      'product_id', v_product.id, 'product_name', v_product.name, 'product_slug', v_product.slug,
      'product_status', v_product.status, 'variations', v_rows);
  end if;

  -- 3) Produto novo: confere os requisitos da vitrine.
  if v_title = '' or v_missing > 0 then
    return jsonb_build_object('action', 'review', 'reason', 'missing_data', 'variations', v_rows);
  end if;
  select count(*) filter (where coalesce((r ->> 'price')::numeric, 0) <= 0) into v_no_price from jsonb_array_elements(v_rows) r;
  if v_no_price > 0 then
    return jsonb_build_object('action', 'review', 'reason', 'missing_price', 'variations', v_rows);
  end if;
  if exists (select 1 from public.products p where p.tenant_id = p_tenant_id and lower(p.name) = lower(v_title)) then
    return jsonb_build_object('action', 'review', 'reason', 'same_name_exists', 'variations', v_rows);
  end if;

  if v_count > 1 then
    -- Toda variação precisa de opções com nome e valor, o mesmo conjunto de
    -- nomes em todas, e combinações diferentes entre si.
    select count(*) filter (where jsonb_typeof(r -> 'options') <> 'array' or jsonb_array_length(r -> 'options') = 0
             or exists (select 1 from jsonb_array_elements(r -> 'options') o
                        where trim(coalesce(o ->> 'name', '')) = '' or trim(coalesce(o ->> 'value', '')) = ''))
    into v_no_options from jsonb_array_elements(v_rows) r;
    if v_no_options > 0 then
      return jsonb_build_object('action', 'review', 'reason', 'missing_variation_data', 'variations', v_rows);
    end if;
    select count(distinct (select string_agg(lower(trim(o ->> 'name')), '|' order by lower(trim(o ->> 'name'))) from jsonb_array_elements(r -> 'options') o)),
           count(distinct (select string_agg(lower(trim(o ->> 'name')) || '=' || lower(trim(o ->> 'value')), '|' order by lower(trim(o ->> 'name'))) from jsonb_array_elements(r -> 'options') o))
    into v_option_sets, v_combos
    from jsonb_array_elements(v_rows) r;
    if v_option_sets <> 1 or v_combos <> v_count then
      return jsonb_build_object('action', 'review', 'reason', 'missing_variation_data', 'variations', v_rows);
    end if;
  end if;

  return jsonb_build_object('action', 'create', 'variations', v_rows);
end;
$$;
revoke all on function private.sales_channel_plan_import(uuid, uuid, text, jsonb) from public;

-- ---------------------------------------------------------------------
-- Execução (cria ou vincula) — chamada pelas funções públicas abaixo.
-- ---------------------------------------------------------------------
create function private.sales_channel_execute_import(
  p_tenant_id uuid, p_connection_id uuid, p_item text, p_draft jsonb, p_actor uuid, p_source text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
  v_plan jsonb;
  v_action text;
  v_product_id uuid;
  v_slug text;
  v_base text;
  v_title text := left(trim(coalesce(p_draft ->> 'title', '')), 150);
  v_name text;
  v_row jsonb;
  v_opt jsonb;
  v_option_id uuid;
  v_value_id uuid;
  v_value_ids uuid[];
  v_variant_id uuid;
  v_option_names text[];
  v_i integer;
  v_sku text;
  v_order uuid;
  v_status text;
begin
  -- Uma importação por loja de cada vez: evita dois canais criarem o mesmo produto.
  perform pg_advisory_xact_lock(hashtextextended('sales_channel_import:' || p_tenant_id::text, 0));

  select id, channel, external_account_id into v_conn
  from public.sales_channel_connections where id = p_connection_id and tenant_id = p_tenant_id;

  v_plan := private.sales_channel_plan_import(p_tenant_id, p_connection_id, p_item, p_draft);
  v_action := v_plan ->> 'action';
  if p_actor is not null then
    select left(coalesce(nullif(trim(pr.full_name), ''), pr.email), 200) into v_name from public.profiles pr where pr.id = p_actor;
  end if;

  if v_action = 'review' then
    insert into public.sales_channel_listing_imports (tenant_id, connection_id, channel, external_item_id, product_id, status, reason, source, created_by, created_by_name)
    values (p_tenant_id, p_connection_id, v_conn.channel, p_item, (v_plan ->> 'product_id')::uuid, 'review', v_plan ->> 'reason', p_source, p_actor, v_name)
    on conflict (connection_id, external_item_id) do update set
      status = case when public.sales_channel_listing_imports.status = 'review' then 'review' else public.sales_channel_listing_imports.status end,
      reason = case when public.sales_channel_listing_imports.status = 'review' then excluded.reason else public.sales_channel_listing_imports.reason end;
    return v_plan;
  end if;

  if v_action = 'create' then
    v_base := private.sales_channel_slug(v_title);
    v_slug := v_base;
    v_i := 1;
    while exists (select 1 from public.products p where p.tenant_id = p_tenant_id and p.slug = v_slug) loop
      v_i := v_i + 1;
      v_slug := v_base || '-' || v_i;
    end loop;

    insert into public.products (tenant_id, name, slug, description, price, sku, status)
    values (
      p_tenant_id, v_title, v_slug, nullif(left(trim(coalesce(p_draft ->> 'description', '')), 5000), ''),
      (select min((r ->> 'price')::numeric) from jsonb_array_elements(v_plan -> 'variations') r),
      case when jsonb_array_length(v_plan -> 'variations') = 1 then v_plan -> 'variations' -> 0 ->> 'sku' end,
      'active'
    )
    returning id into v_product_id;

    if jsonb_array_length(v_plan -> 'variations') = 1 then
      insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity)
      values (p_tenant_id, v_product_id, null, greatest(coalesce((v_plan -> 'variations' -> 0 ->> 'channel_stock')::integer, 0), 0));
      v_plan := jsonb_set(v_plan, '{variations,0,target_variant}', 'null'::jsonb);
    else
      -- Opções na ordem em que aparecem na primeira variação.
      select array_agg(trim(o ->> 'name') order by ord) into v_option_names
      from jsonb_array_elements(v_plan -> 'variations' -> 0 -> 'options') with ordinality as t(o, ord);
      for v_i in 1 .. coalesce(array_length(v_option_names, 1), 0) loop
        insert into public.product_options (tenant_id, product_id, name, position)
        values (p_tenant_id, v_product_id, v_option_names[v_i], v_i - 1) returning id into v_option_id;
        insert into public.product_option_values (tenant_id, product_option_id, value, position)
        select p_tenant_id, v_option_id, x.value, (row_number() over (order by x.first_seen)) - 1
        from (
          select trim(o ->> 'value') as value, min(r_ord * 100 + o_ord) as first_seen
          from jsonb_array_elements(v_plan -> 'variations') with ordinality as rv(r, r_ord),
               jsonb_array_elements(r -> 'options') with ordinality as ov(o, o_ord)
          where lower(trim(o ->> 'name')) = lower(v_option_names[v_i])
          group by trim(o ->> 'value')
        ) x;
      end loop;

      for v_i in 0 .. jsonb_array_length(v_plan -> 'variations') - 1 loop
        v_row := v_plan -> 'variations' -> v_i;
        select array_agg(ov.id order by ov.id) into v_value_ids
        from jsonb_array_elements(v_row -> 'options') o
        join public.product_options po on po.product_id = v_product_id and lower(po.name) = lower(trim(o ->> 'name'))
        join public.product_option_values ov on ov.product_option_id = po.id and ov.value = trim(o ->> 'value');
        v_sku := v_row ->> 'sku';
        if v_sku is not null and exists (select 1 from public.product_variants v where v.tenant_id = p_tenant_id and v.sku = v_sku) then
          v_sku := null; -- SKU repetido dentro do próprio anúncio: fica sem SKU.
        end if;
        insert into public.product_variants (tenant_id, product_id, sku, price, option_value_ids, is_active)
        values (p_tenant_id, v_product_id, v_sku, (v_row ->> 'price')::numeric, v_value_ids, true)
        returning id into v_variant_id;
        insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity)
        values (p_tenant_id, v_product_id, v_variant_id, greatest(coalesce((v_row ->> 'channel_stock')::integer, 0), 0));
        v_plan := jsonb_set(v_plan, array['variations', v_i::text, 'target_variant'], to_jsonb(v_variant_id::text));
      end loop;
    end if;
    v_plan := v_plan || jsonb_build_object('product_id', v_product_id, 'product_slug', v_slug, 'product_name', v_title);
    v_status := 'imported';
  else
    v_product_id := (v_plan ->> 'product_id')::uuid;
    v_status := 'linked';
  end if;

  -- Vínculos (os já existentes ficam como estão).
  insert into public.sales_channel_listing_links (
    tenant_id, channel, external_account_id, external_item_id, external_variation_id,
    product_id, variant_id, confirmed_by, confirmed_by_name, confirmed_at
  )
  select p_tenant_id, v_conn.channel, v_conn.external_account_id, p_item, r ->> 'external_variation_id',
         v_product_id, (r ->> 'target_variant')::uuid, p_actor, coalesce(v_name, 'Importação automática'), now()
  from jsonb_array_elements(v_plan -> 'variations') r
  where r ->> 'linked_product' is null
  on conflict (tenant_id, channel, external_account_id, external_item_id, external_variation_id) do nothing;

  insert into public.sales_channel_listing_imports (tenant_id, connection_id, channel, external_item_id, product_id, status, reason, source, created_by, created_by_name)
  values (p_tenant_id, p_connection_id, v_conn.channel, p_item, v_product_id, v_status, null, p_source, p_actor, v_name)
  on conflict (connection_id, external_item_id) do update set
    product_id = excluded.product_id,
    -- Repetir a publicação não apaga a origem: quem criou continua "imported".
    status = case when public.sales_channel_listing_imports.status = 'imported'
                   and public.sales_channel_listing_imports.product_id = excluded.product_id
                  then 'imported' else excluded.status end,
    reason = null;

  if v_action = 'already' then
    return v_plan;
  end if;

  perform private.log_audit(
    p_tenant_id, 'SALES_CHANNEL_LISTING_IMPORTED', 'products', v_product_id::text, null,
    jsonb_build_object('channel', v_conn.channel, 'external_item_id', p_item, 'action', v_action, 'source', p_source)
  );

  -- Pedidos que esperavam vínculo seguem agora.
  for v_order in
    select distinct o.id
    from public.sales_channel_stock_lines l
    join public.sales_channel_orders o on o.id = l.order_id
    where o.tenant_id = p_tenant_id and o.channel = v_conn.channel and o.external_account_id = v_conn.external_account_id
      and l.external_item_id = p_item and l.status = 'pending'
    limit 200
  loop
    perform private.sales_channel_process_order_stock(v_order);
  end loop;

  return v_plan;
end;
$$;
revoke all on function private.sales_channel_execute_import(uuid, uuid, text, jsonb, uuid, text) from public;

create function private.sales_channel_require_importer(p_tenant_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.sales_channel_require_stock_manager(p_tenant_id);
  if not private.has_permission(p_tenant_id, 'products.create') then
    raise exception 'insufficient permission to create products' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.sales_channel_require_importer(uuid) from public;

create function public.sales_channel_preview_listing_import(p_tenant_id uuid, p_connection_id uuid, p_item text, p_draft jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.sales_channel_require_importer(p_tenant_id);
  return private.sales_channel_plan_import(p_tenant_id, p_connection_id, p_item, p_draft);
end;
$$;
revoke execute on function public.sales_channel_preview_listing_import(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.sales_channel_preview_listing_import(uuid, uuid, text, jsonb) to authenticated;

create function public.sales_channel_import_listing(p_tenant_id uuid, p_connection_id uuid, p_item text, p_draft jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.sales_channel_require_importer(p_tenant_id);
  return private.sales_channel_execute_import(p_tenant_id, p_connection_id, p_item, p_draft, auth.uid(), 'manual');
end;
$$;
revoke execute on function public.sales_channel_import_listing(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.sales_channel_import_listing(uuid, uuid, text, jsonb) to authenticated;

-- Importação automática dos anúncios novos (servidor). Só com a adesão ligada.
create function public.sales_channel_auto_import_listing(p_connection_id uuid, p_item text, p_draft jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
begin
  select id, tenant_id, publish_new_listings into v_conn from public.sales_channel_connections where id = p_connection_id;
  if v_conn.id is null or not v_conn.publish_new_listings then
    raise exception 'publish_new_listings_disabled' using errcode = 'P0001';
  end if;
  return private.sales_channel_execute_import(v_conn.tenant_id, p_connection_id, p_item, p_draft, null, 'auto');
end;
$$;
revoke execute on function public.sales_channel_auto_import_listing(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.sales_channel_auto_import_listing(uuid, text, jsonb) to service_role;

-- Anúncios novos (lidos depois da adesão), sem vínculo e sem decisão anterior.
create function public.sales_channel_auto_import_candidates(p_limit integer)
returns table (connection_id uuid, channel text, external_item_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select distinct on (l.connection_id, l.external_item_id) l.connection_id, l.channel, l.external_item_id
  from public.sales_channel_connections c
  join public.sales_channel_listings l on l.connection_id = c.id and l.present
  where c.publish_new_listings and c.status = 'connected'
    and l.created_at >= c.publish_new_listings_since
    and private.sales_channel_listing_active(l.item_status)
    and not exists (
      select 1 from public.sales_channel_listing_links k
      where k.tenant_id = c.tenant_id and k.channel = c.channel and k.external_account_id = c.external_account_id
        and k.external_item_id = l.external_item_id
    )
    and not exists (
      select 1 from public.sales_channel_listing_imports i
      where i.connection_id = c.id and i.external_item_id = l.external_item_id
    )
  order by l.connection_id, l.external_item_id
  limit least(greatest(coalesce(p_limit, 10), 1), 50);
$$;
revoke execute on function public.sales_channel_auto_import_candidates(integer) from public, anon, authenticated;
grant execute on function public.sales_channel_auto_import_candidates(integer) to service_role;

create function public.sales_channel_set_publish_new_listings(p_tenant_id uuid, p_connection_id uuid, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn record;
begin
  perform private.sales_channel_require_importer(p_tenant_id);
  select id, status, publish_new_listings into v_conn
  from public.sales_channel_connections where id = p_connection_id and tenant_id = p_tenant_id for update;
  if v_conn.id is null then
    raise exception 'sales channel connection not found for this store' using errcode = 'P0002';
  end if;
  if coalesce(p_enabled, false) and v_conn.status <> 'connected' then
    raise exception 'connection_not_active' using errcode = 'P0001';
  end if;
  update public.sales_channel_connections
     set publish_new_listings = coalesce(p_enabled, false),
         publish_new_listings_since = case when coalesce(p_enabled, false) and not v_conn.publish_new_listings then now()
                                           else publish_new_listings_since end
   where id = p_connection_id;
  perform private.log_audit(
    p_tenant_id, case when coalesce(p_enabled, false) then 'SALES_CHANNEL_PUBLISH_NEW_ENABLED' else 'SALES_CHANNEL_PUBLISH_NEW_DISABLED' end,
    'sales_channel_connections', p_connection_id::text, null, null
  );
  return coalesce(p_enabled, false);
end;
$$;
revoke execute on function public.sales_channel_set_publish_new_listings(uuid, uuid, boolean) from public, anon;
grant execute on function public.sales_channel_set_publish_new_listings(uuid, uuid, boolean) to authenticated;

-- "Manter publicado mesmo se o anúncio pausar no canal".
create function public.sales_channel_set_import_follow(p_tenant_id uuid, p_import_id uuid, p_follow boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.sales_channel_require_importer(p_tenant_id);
  update public.sales_channel_listing_imports
     set follow_channel_status = coalesce(p_follow, true),
         paused_by_channel = case when coalesce(p_follow, true) then paused_by_channel else false end
   where id = p_import_id and tenant_id = p_tenant_id;
  if not found then
    raise exception 'import not found for this store' using errcode = 'P0002';
  end if;
end;
$$;
revoke execute on function public.sales_channel_set_import_follow(uuid, uuid, boolean) from public, anon;
grant execute on function public.sales_channel_set_import_follow(uuid, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- Situação na vitrine acompanha os anúncios (todos os canais).
-- ---------------------------------------------------------------------
create function private.sales_channel_sync_import_visibility(p_tenant_id uuid, p_product_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_follow boolean;
  v_paused boolean;
  v_active boolean;
begin
  select bool_and(i.follow_channel_status), bool_or(i.paused_by_channel)
  into v_follow, v_paused
  from public.sales_channel_listing_imports i
  where i.tenant_id = p_tenant_id and i.product_id = p_product_id and i.status in ('imported', 'linked');
  if v_follow is null or not v_follow then
    return; -- sem importação, ou o lojista decidiu manter publicado.
  end if;

  select exists (
    select 1
    from public.sales_channel_listing_links k
    join public.sales_channel_listings l
      on l.tenant_id = k.tenant_id and l.channel = k.channel and l.external_account_id = k.external_account_id
     and l.external_item_id = k.external_item_id and l.external_variation_id = k.external_variation_id
    where k.tenant_id = p_tenant_id and k.product_id = p_product_id and l.present
      and private.sales_channel_listing_active(l.item_status)
  ) into v_active;

  if not v_active then
    update public.products set status = 'inactive' where id = p_product_id and status = 'active';
    if found then
      update public.sales_channel_listing_imports set paused_by_channel = true
       where tenant_id = p_tenant_id and product_id = p_product_id;
    end if;
  elsif v_paused then
    -- Só reativa o que a VEXO pausou; uma desativação do lojista fica.
    update public.products set status = 'active' where id = p_product_id and status = 'inactive';
    update public.sales_channel_listing_imports set paused_by_channel = false
     where tenant_id = p_tenant_id and product_id = p_product_id;
  end if;
end;
$$;
revoke all on function private.sales_channel_sync_import_visibility(uuid, uuid) from public;

create function private.sales_channel_listing_status_changed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_product uuid;
begin
  if tg_op = 'UPDATE' and new.item_status is not distinct from old.item_status and new.present = old.present then
    return null;
  end if;
  for v_product in
    select distinct k.product_id from public.sales_channel_listing_links k
    where k.tenant_id = new.tenant_id and k.channel = new.channel and k.external_account_id = new.external_account_id
      and k.external_item_id = new.external_item_id and k.external_variation_id = new.external_variation_id
      and exists (select 1 from public.sales_channel_listing_imports i where i.product_id = k.product_id)
  loop
    perform private.sales_channel_sync_import_visibility(new.tenant_id, v_product);
  end loop;
  return null;
end;
$$;
revoke all on function private.sales_channel_listing_status_changed() from public;

create trigger sales_channel_listing_status_changed
  after update of item_status, present on public.sales_channel_listings
  for each row execute function private.sales_channel_listing_status_changed();

-- Painel: anúncios importados/vinculados/em revisão de uma conexão.
create function public.sales_channel_list_listing_imports(p_tenant_id uuid, p_connection_id uuid)
returns table (
  id uuid, external_item_id text, title text, status text, reason text, source text,
  follow_channel_status boolean, paused_by_channel boolean,
  product_id uuid, product_name text, product_slug text, product_status text,
  created_by_name text, updated_at timestamptz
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
  select i.id, i.external_item_id,
         (select l.title from public.sales_channel_listings l where l.connection_id = i.connection_id and l.external_item_id = i.external_item_id limit 1),
         i.status, i.reason, i.source, i.follow_channel_status, i.paused_by_channel,
         p.id, p.name, p.slug, p.status, i.created_by_name, i.updated_at
  from public.sales_channel_listing_imports i
  left join public.products p on p.id = i.product_id
  where i.tenant_id = p_tenant_id and i.connection_id = p_connection_id
  order by i.updated_at desc
  limit 200;
end;
$$;
revoke execute on function public.sales_channel_list_listing_imports(uuid, uuid) from public, anon;
grant execute on function public.sales_channel_list_listing_imports(uuid, uuid) to authenticated;
