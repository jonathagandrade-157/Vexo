-- Conector de ERP externo (JON-192).
--
-- Uma conexão por loja. Nesta etapa só existe o provedor SIMULADO: o ERP
-- piloto real depende da demanda do piloto e de conta de teste (ver
-- docs/architecture/erp-connector.md). O contrato é o mesmo para qualquer
-- ERP:
--   - catálogo: itens do ERP entram numa fila e são aplicados aqui. Produto
--     ou variação que já existe é VINCULADO (id externo ou SKU), nunca
--     duplicado. Criar e alterar só quando o catálogo é do ERP; preço só
--     quando o preço é do ERP (JON-185);
--   - vendas: pedido do site aprovado e venda do PDV viram registros de
--     saída, enviados com a chave da venda (o ERP deduplica);
--   - estoque: os movimentos locais (erp_stock_events, JON-185) viram
--     registros de saída; a resposta do ERP é o saldo oficial versionado,
--     aplicado por erp_confirm_stock;
--   - callbacks: assinados com HMAC por conexão (segredo fora do schema
--     público), deduplicados por id do evento;
--   - cada registro tem tentativas com espera crescente, erro visível e
--     reprocessamento. Nada aqui chama a rede: o worker (TypeScript) chama o
--     ERP e devolve o resultado.

-- ---------------------------------------------------------------------
-- Tabelas
-- ---------------------------------------------------------------------

create table public.erp_connections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null unique references public.tenants (id),
  provider text not null default 'simulated' check (provider in ('simulated')),
  provider_candidate text check (provider_candidate is null or char_length(provider_candidate) between 2 and 60),
  credential_ref text check (credential_ref is null or credential_ref ~ '^[a-z0-9][a-z0-9:/_.-]{2,119}$'),
  status text not null default 'active' check (status in ('active', 'paused')),
  simulate_unavailable boolean not null default false,
  simulate_lost_response boolean not null default false,
  last_sync_at timestamptz,
  last_catalog_at timestamptz,
  last_balance_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Segredo do callback: fora do schema exposto pela API.
create table private.erp_callback_secrets (
  connection_id uuid primary key references public.erp_connections (id) on delete cascade,
  secret text not null check (secret ~ '^[A-Za-z0-9_-]{32,128}$'),
  rotated_at timestamptz not null default now()
);
revoke all on private.erp_callback_secrets from public;

create table public.erp_external_ids (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.erp_connections (id) on delete cascade,
  entity text not null check (entity in ('product', 'variant', 'site_order', 'pos_sale')),
  local_id uuid not null,
  external_id text not null check (char_length(external_id) between 1 and 120),
  created_at timestamptz not null default now(),
  constraint erp_external_ids_external unique (connection_id, entity, external_id),
  constraint erp_external_ids_local unique (connection_id, entity, local_id)
);

create table public.erp_sync_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.erp_connections (id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  kind text not null check (kind in ('catalog_item', 'sale', 'stock_event')),
  source_type text check (source_type in ('site_order', 'pos_sale', 'stock_event', 'erp_item')),
  source_id uuid,
  idem_key text not null check (char_length(idem_key) between 1 and 200),
  reference text,
  payload jsonb,
  status text not null default 'pending' check (status in ('pending', 'processing', 'succeeded', 'failed', 'review', 'dead')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  external_id text,
  last_error_code text,
  last_error_message text,
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint erp_sync_records_key unique (connection_id, kind, idem_key)
);
create index erp_sync_records_due on public.erp_sync_records (connection_id, next_attempt_at) where status in ('pending', 'failed', 'processing');
create index erp_sync_records_tenant on public.erp_sync_records (tenant_id, created_at desc);

create table public.erp_callback_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  connection_id uuid not null references public.erp_connections (id) on delete cascade,
  event_id text not null check (char_length(event_id) between 1 and 120),
  kind text not null,
  outcome text,
  received_at timestamptz not null default now(),
  constraint erp_callback_events_event unique (connection_id, event_id)
);

-- ERP simulado: catálogo, saldo versionado e documentos recebidos.
create table public.erp_simulator_products (
  connection_id uuid not null references public.erp_connections (id) on delete cascade,
  external_id text not null,
  payload jsonb not null,
  version bigint not null default 1,
  primary key (connection_id, external_id)
);
create table public.erp_simulator_stock (
  connection_id uuid not null references public.erp_connections (id) on delete cascade,
  external_id text not null,
  balance integer not null default 0,
  version bigint not null default 1,
  absorbed uuid[] not null default '{}',
  primary key (connection_id, external_id)
);
create table public.erp_simulator_documents (
  connection_id uuid not null references public.erp_connections (id) on delete cascade,
  key text not null,
  external_id text not null,
  received_count integer not null default 1,
  payload jsonb not null,
  primary key (connection_id, key)
);

do $$
declare
  t text;
begin
  foreach t in array array['erp_connections', 'erp_sync_records'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function private.set_updated_at()', t);
  end loop;
  foreach t in array array['erp_connections', 'erp_external_ids', 'erp_sync_records', 'erp_callback_events'] loop
    execute format('create trigger prevent_tenant_id_change before update on public.%I for each row execute function private.prevent_tenant_id_change()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy "tenant staff with erp.view can select" on public.%I for select to authenticated
      using (private.has_permission(tenant_id, 'erp.view') or private.is_platform_admin())$p$, t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
  -- O simulador só é lido pelo worker (service_role) e pelas funções.
  foreach t in array array['erp_simulator_products', 'erp_simulator_stock', 'erp_simulator_documents'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------
-- Auxiliares
-- ---------------------------------------------------------------------

create function private.erp_authority(p_tenant_id uuid, p_domain text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select case when s.mode = 'connected' then s.authorities ->> p_domain end
                     from public.tenant_erp_settings s where s.tenant_id = p_tenant_id), 'vexo')
$$;
revoke all on function private.erp_authority(uuid, text) from public;

create function private.erp_active_connection(p_tenant_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select id from public.erp_connections where tenant_id = p_tenant_id and status = 'active'
$$;
revoke all on function private.erp_active_connection(uuid) from public;

-- Autoridade (JON-185) aplicada no banco: com catálogo ou preço no ERP, o
-- painel não cria, apaga nem altera esses campos. Só o conector, que liga
-- vexo.erp_catalog_apply na própria transação.
create function private.erp_guard_catalog()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid := coalesce(new.tenant_id, old.tenant_id);
  v_new jsonb;
  v_old jsonb;
  v_catalog_cols text[];
begin
  if coalesce(current_setting('vexo.erp_catalog_apply', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  if tg_op in ('INSERT', 'DELETE') then
    if private.erp_authority(v_tenant, 'catalog') = 'erp' then
      raise exception 'catalog_controlled_by_erp' using errcode = 'P0001';
    end if;
    return coalesce(new, old);
  end if;
  v_new := to_jsonb(new);
  v_old := to_jsonb(old);
  v_catalog_cols := case when tg_table_name = 'products'
                         then array['name', 'description', 'sku', 'barcode', 'status']
                         else array['sku', 'barcode', 'option_value_ids', 'is_active'] end;
  if private.erp_authority(v_tenant, 'catalog') = 'erp'
     and exists (select 1 from unnest(v_catalog_cols) c where v_new -> c is distinct from v_old -> c) then
    raise exception 'catalog_controlled_by_erp' using errcode = 'P0001';
  end if;
  if private.erp_authority(v_tenant, 'price') = 'erp'
     and (v_new -> 'price' is distinct from v_old -> 'price' or v_new -> 'promotional_price' is distinct from v_old -> 'promotional_price') then
    raise exception 'price_controlled_by_erp' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function private.erp_guard_catalog() from public;
create trigger erp_guard_catalog before insert or update or delete on public.products
  for each row execute function private.erp_guard_catalog();
create trigger erp_guard_catalog before insert or update or delete on public.product_variants
  for each row execute function private.erp_guard_catalog();

-- ---------------------------------------------------------------------
-- Fila de saída: venda do site, venda do PDV, movimento de estoque
-- ---------------------------------------------------------------------

create function private.erp_enqueue(p_tenant_id uuid, p_kind text, p_source_type text, p_source_id uuid, p_key text, p_reference text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn uuid := private.erp_active_connection(p_tenant_id);
begin
  if v_conn is null then
    return;
  end if;
  insert into public.erp_sync_records (tenant_id, connection_id, direction, kind, source_type, source_id, idem_key, reference)
  values (p_tenant_id, v_conn, 'outbound', p_kind, p_source_type, p_source_id, p_key, p_reference)
  on conflict (connection_id, kind, idem_key) do nothing;
end;
$$;
revoke all on function private.erp_enqueue(uuid, text, text, uuid, text, text) from public;

create function private.erp_enqueue_site_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.payment_status = 'APPROVED' and (tg_op = 'INSERT' or old.payment_status is distinct from 'APPROVED') then
    perform private.erp_enqueue(new.tenant_id, 'sale', 'site_order', new.id, 'site_order:' || new.id, new.order_number);
  end if;
  return null;
end;
$$;
revoke all on function private.erp_enqueue_site_order() from public;
create trigger erp_enqueue_site_order after insert or update of payment_status on public.orders
  for each row execute function private.erp_enqueue_site_order();

create function private.erp_enqueue_pos_sale()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.erp_enqueue(new.tenant_id, 'sale', 'pos_sale', new.id, 'pos_sale:' || new.id, new.sale_number);
  return null;
end;
$$;
revoke all on function private.erp_enqueue_pos_sale() from public;
create trigger erp_enqueue_pos_sale after insert on public.pos_sales
  for each row execute function private.erp_enqueue_pos_sale();

create function private.erp_enqueue_stock_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.erp_enqueue(new.tenant_id, 'stock_event', 'stock_event', new.id, new.id::text, null);
  return null;
end;
$$;
revoke all on function private.erp_enqueue_stock_event() from public;
create trigger erp_enqueue_stock_event after insert on public.erp_stock_events
  for each row execute function private.erp_enqueue_stock_event();

-- Id externo de um item de estoque (variação, ou produto sem variação).
create function private.erp_stock_unit_external(p_connection uuid, p_product uuid, p_variant uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case when p_variant is not null
    then (select external_id from public.erp_external_ids where connection_id = p_connection and entity = 'variant' and local_id = p_variant)
    else (select external_id from public.erp_external_ids where connection_id = p_connection and entity = 'product' and local_id = p_product) end
$$;
revoke all on function private.erp_stock_unit_external(uuid, uuid, uuid) from public;

-- Documento de venda enviado ao ERP. O estoque já foi movido na VEXO e vai
-- ao ERP pelos movimentos (stock_event): a venda não movimenta estoque lá.
create function private.erp_sale_document(p_record public.erp_sync_records)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v jsonb;
begin
  if p_record.source_type = 'site_order' then
    select jsonb_build_object(
      'key', p_record.idem_key, 'origin', 'site', 'number', o.order_number, 'date', o.created_at,
      'customer_name', o.customer_name, 'total_cents', round(o.total * 100)::bigint, 'moves_stock', false,
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'external_id', private.erp_stock_unit_external(p_record.connection_id, i.product_id, i.variant_id),
          'sku', coalesce(i.variant_sku, (select p.sku from public.products p where p.id = i.product_id)),
          'name', i.product_name || coalesce(' · ' || i.variant_label, ''),
          'quantity', i.quantity, 'unit_price_cents', round(i.unit_price * 100)::bigint) order by i.created_at)
        from public.order_items i where i.order_id = o.id), '[]'::jsonb))
      into v from public.orders o where o.id = p_record.source_id;
  elsif p_record.source_type = 'pos_sale' then
    select jsonb_build_object(
      'key', p_record.idem_key, 'origin', 'pos', 'number', s.sale_number, 'date', s.created_at,
      'customer_name', null, 'total_cents', round(s.total * 100)::bigint, 'moves_stock', false,
      'items', coalesce((select jsonb_agg(jsonb_build_object(
          'external_id', private.erp_stock_unit_external(p_record.connection_id, i.product_id, i.variant_id),
          'sku', i.sku, 'name', i.product_name || coalesce(' · ' || i.variant_label, ''),
          'quantity', i.quantity, 'unit_price_cents', round(i.unit_price * 100)::bigint) order by i.position)
        from public.pos_sale_items i where i.sale_id = s.id), '[]'::jsonb))
      into v from public.pos_sales s where s.id = p_record.source_id;
  end if;
  return v;
end;
$$;
revoke all on function private.erp_sale_document(public.erp_sync_records) from public;

-- ---------------------------------------------------------------------
-- Worker (service_role): pegar, concluir, aplicar
-- ---------------------------------------------------------------------

-- Pega registros vencidos (pendentes, falhos com espera vencida ou presos
-- com o prazo expirado). Cada um sai com o documento pronto e o número da
-- tentativa, que precisa voltar em erp_finish_record.
create function public.erp_claim_records(p_connection_id uuid, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec public.erp_sync_records;
  v_out jsonb := '[]'::jsonb;
  v_doc jsonb;
  v_event record;
  v_ext text;
begin
  if not exists (select 1 from public.erp_connections where id = p_connection_id and status = 'active') then
    return v_out;
  end if;
  for v_rec in
    select * from public.erp_sync_records
     where connection_id = p_connection_id
       and ((status in ('pending', 'failed') and next_attempt_at <= now()) or (status = 'processing' and lease_until < now()))
     -- Na mesma transação (venda + baixa), o documento vai antes do movimento.
     order by created_at, case kind when 'catalog_item' then 0 when 'sale' then 1 else 2 end, id
     limit least(greatest(coalesce(p_limit, 20), 1), 100)
     for update skip locked
  loop
    v_doc := null;
    if v_rec.kind = 'sale' then
      v_doc := private.erp_sale_document(v_rec);
      if v_doc is null then
        update public.erp_sync_records set status = 'review', last_error_code = 'source_missing', last_error_message = 'A venda de origem não existe mais.' where id = v_rec.id;
        continue;
      end if;
    elsif v_rec.kind = 'stock_event' then
      select e.id, e.product_id, e.variant_id, e.delta, e.absorbed_at into v_event from public.erp_stock_events e where e.id = v_rec.source_id;
      if v_event.id is null or v_event.absorbed_at is not null then
        update public.erp_sync_records set status = 'succeeded', result = jsonb_build_object('note', 'already_absorbed') where id = v_rec.id;
        continue;
      end if;
      v_ext := private.erp_stock_unit_external(p_connection_id, v_event.product_id, v_event.variant_id);
      if v_ext is null then
        update public.erp_sync_records set status = 'review', last_error_code = 'item_not_linked',
               last_error_message = 'Item sem vínculo com o ERP. Importe o catálogo e reprocesse.' where id = v_rec.id;
        continue;
      end if;
      v_doc := jsonb_build_object('event_id', v_event.id, 'external_id', v_ext, 'delta', v_event.delta);
    else
      v_doc := v_rec.payload;
    end if;
    update public.erp_sync_records
       set status = 'processing', attempts = attempts + 1, lease_until = now() + interval '2 minutes'
     where id = v_rec.id;
    v_out := v_out || jsonb_build_object('id', v_rec.id, 'kind', v_rec.kind, 'key', v_rec.idem_key, 'attempt', v_rec.attempts + 1, 'document', v_doc);
  end loop;
  return v_out;
end;
$$;

-- Resultado de uma tentativa. 'retry' agenda com espera crescente
-- (1, 5, 15, 60, 240 min); na 6ª falha o registro para ('dead'). 'release'
-- devolve sem contar tentativa.
-- Tentativa velha (outro worker já pegou de novo) é ignorada.
create function public.erp_finish_record(p_record_id uuid, p_attempt integer, p_outcome text, p_external_id text, p_error_code text, p_error_message text, p_result jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec public.erp_sync_records;
  v_backoff integer[] := array[1, 5, 15, 60, 240];
begin
  select * into v_rec from public.erp_sync_records where id = p_record_id for update;
  if v_rec.id is null or v_rec.status <> 'processing' or v_rec.attempts <> p_attempt then
    return 'stale';
  end if;
  if p_outcome = 'succeeded' then
    update public.erp_sync_records
       set status = 'succeeded', external_id = left(p_external_id, 120), lease_until = null, result = p_result,
           last_error_code = null, last_error_message = null
     where id = p_record_id;
    if v_rec.kind = 'sale' and p_external_id is not null then
      insert into public.erp_external_ids (tenant_id, connection_id, entity, local_id, external_id)
      values (v_rec.tenant_id, v_rec.connection_id, v_rec.source_type, v_rec.source_id, left(p_external_id, 120))
      on conflict do nothing;
    end if;
  elsif p_outcome = 'retry' then
    update public.erp_sync_records
       set status = case when v_rec.attempts >= 6 then 'dead' else 'failed' end,
           next_attempt_at = now() + make_interval(mins => v_backoff[least(v_rec.attempts, 5)]),
           lease_until = null, last_error_code = left(p_error_code, 60), last_error_message = left(p_error_message, 300)
     where id = p_record_id;
  elsif p_outcome = 'release' then
    -- Devolvido sem processar (o ERP caiu antes): não conta tentativa.
    update public.erp_sync_records
       set status = case when v_rec.attempts - 1 = 0 then 'pending' else 'failed' end, attempts = attempts - 1, lease_until = null
     where id = p_record_id;
  elsif p_outcome = 'review' then
    update public.erp_sync_records
       set status = 'review', lease_until = null, last_error_code = left(p_error_code, 60), last_error_message = left(p_error_message, 300), result = p_result
     where id = p_record_id;
  else
    raise exception 'invalid outcome' using errcode = '22023';
  end if;
  return 'recorded';
end;
$$;

-- Catálogo vindo do ERP: um registro por item e versão. Reimportar a mesma
-- versão não cria registro novo.
create function public.erp_enqueue_catalog(p_connection_id uuid, p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn public.erp_connections;
  v_item jsonb;
  v_new integer := 0;
  v_same integer := 0;
begin
  select * into v_conn from public.erp_connections where id = p_connection_id;
  if v_conn.id is null then
    raise exception 'connection not found' using errcode = 'P0002';
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) > 500 then
    raise exception 'invalid catalog page' using errcode = '22023';
  end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    if coalesce(v_item ->> 'external_id', '') = '' then
      continue;
    end if;
    insert into public.erp_sync_records (tenant_id, connection_id, direction, kind, source_type, idem_key, reference, payload)
    values (v_conn.tenant_id, v_conn.id, 'inbound', 'catalog_item', 'erp_item',
            (v_item ->> 'external_id') || '@' || coalesce(v_item ->> 'version', md5(v_item::text)),
            left(coalesce(v_item ->> 'name', v_item ->> 'external_id'), 120), v_item)
    on conflict (connection_id, kind, idem_key) do nothing;
    if found then v_new := v_new + 1; else v_same := v_same + 1; end if;
  end loop;
  update public.erp_connections set last_catalog_at = now() where id = v_conn.id;
  return jsonb_build_object('queued', v_new, 'unchanged', v_same);
end;
$$;

create function private.erp_slug(p_name text, p_external text)
returns text
language sql
immutable
set search_path = ''
as $$
  select trim(both '-' from regexp_replace(
           lower(translate(coalesce(p_name, 'produto'), 'ÁÀÂÃÄáàâãäÉÈÊËéèêëÍÌÎÏíìîïÓÒÔÕÖóòôõöÚÙÛÜúùûüÇçÑñ', 'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuCcNn')),
           '[^a-z0-9]+', '-', 'g'))
         || '-' || left(md5(p_external), 6)
$$;

create function private.erp_link(p_conn public.erp_connections, p_entity text, p_local uuid, p_external text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_existing text;
begin
  select external_id into v_existing from public.erp_external_ids where connection_id = p_conn.id and entity = p_entity and local_id = p_local;
  if v_existing is not null then
    return case when v_existing = p_external then 'kept' else 'conflict' end;
  end if;
  if exists (select 1 from public.erp_external_ids where connection_id = p_conn.id and entity = p_entity and external_id = p_external) then
    return 'conflict';
  end if;
  insert into public.erp_external_ids (tenant_id, connection_id, entity, local_id, external_id) values (p_conn.tenant_id, p_conn.id, p_entity, p_local, p_external);
  return 'linked';
end;
$$;
revoke all on function private.erp_link(public.erp_connections, text, uuid, text) from public;

-- Aplica um item de catálogo (registro em 'processing') e conclui o registro.
create function public.erp_apply_catalog_item(p_record_id uuid, p_attempt integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec public.erp_sync_records;
  v_conn public.erp_connections;
  v_item jsonb;
  v_catalog text;
  v_price text;
  v_pid uuid;
  v_vid uuid;
  v_count integer;
  v_action text;
  v_variant jsonb;
  v_attr record;
  v_opt uuid;
  v_val uuid;
  v_values uuid[];
  v_linked integer := 0;
  v_created integer := 0;
  v_missing text[] := '{}';
  v_link text;
  v_result jsonb;
begin
  select * into v_rec from public.erp_sync_records where id = p_record_id for update;
  if v_rec.id is null or v_rec.kind <> 'catalog_item' or v_rec.status <> 'processing' or v_rec.attempts <> p_attempt then
    return jsonb_build_object('status', 'stale');
  end if;
  select * into v_conn from public.erp_connections where id = v_rec.connection_id;
  v_item := v_rec.payload;
  v_catalog := private.erp_authority(v_rec.tenant_id, 'catalog');
  v_price := private.erp_authority(v_rec.tenant_id, 'price');
  if coalesce(trim(v_item ->> 'name'), '') = '' or (v_item ? 'price' and (v_item ->> 'price') !~ '^[0-9]+(\.[0-9]{1,2})?$') then
    perform public.erp_finish_record(p_record_id, p_attempt, 'review', null, 'invalid_item', 'Item do ERP sem nome ou com preço inválido.', null);
    return jsonb_build_object('status', 'review', 'reason', 'invalid_item');
  end if;
  perform set_config('vexo.erp_catalog_apply', 'on', true);

  -- 1. Produto: vínculo existente, SKU do produto ou SKU de uma variação.
  select local_id into v_pid from public.erp_external_ids where connection_id = v_conn.id and entity = 'product' and external_id = v_item ->> 'external_id';
  v_action := case when v_pid is null then null else 'updated' end;
  if v_pid is null and coalesce(v_item ->> 'sku', '') <> '' then
    select count(*), min(id::text)::uuid into v_count, v_pid from public.products where tenant_id = v_rec.tenant_id and sku = v_item ->> 'sku';
    if v_count > 1 then
      perform set_config('vexo.erp_catalog_apply', 'off', true);
      perform public.erp_finish_record(p_record_id, p_attempt, 'review', null, 'ambiguous_match', 'Mais de um produto com o SKU ' || (v_item ->> 'sku') || '.', null);
      return jsonb_build_object('status', 'review', 'reason', 'ambiguous_match');
    end if;
  end if;
  if v_pid is null and jsonb_typeof(v_item -> 'variants') = 'array' then
    select count(distinct pv.product_id), min(pv.product_id::text)::uuid into v_count, v_pid
      from public.product_variants pv
     where pv.tenant_id = v_rec.tenant_id and pv.sku in (select x ->> 'sku' from jsonb_array_elements(v_item -> 'variants') x);
    if v_count > 1 then
      perform set_config('vexo.erp_catalog_apply', 'off', true);
      perform public.erp_finish_record(p_record_id, p_attempt, 'review', null, 'ambiguous_match', 'As variações do item estão em produtos diferentes na VEXO.', null);
      return jsonb_build_object('status', 'review', 'reason', 'ambiguous_match');
    end if;
  end if;

  if v_pid is null then
    if v_catalog <> 'erp' then
      perform set_config('vexo.erp_catalog_apply', 'off', true);
      perform public.erp_finish_record(p_record_id, p_attempt, 'review', null, 'not_found_local',
        'Produto não encontrado na VEXO. Com o catálogo controlado pela VEXO, o conector só vincula itens existentes.', null);
      return jsonb_build_object('status', 'review', 'reason', 'not_found_local');
    end if;
    insert into public.products (tenant_id, name, slug, description, price, sku, barcode, status)
    values (v_rec.tenant_id, left(trim(v_item ->> 'name'), 200), private.erp_slug(v_item ->> 'name', v_conn.id || (v_item ->> 'external_id')),
            v_item ->> 'description', coalesce((v_item ->> 'price')::numeric, 0), nullif(v_item ->> 'sku', ''), nullif(v_item ->> 'barcode', ''),
            case when v_item ->> 'status' = 'inactive' then 'inactive' else 'active' end)
    returning id into v_pid;
    v_action := 'created';
  else
    v_action := coalesce(v_action, 'linked');
    if v_catalog = 'erp' then
      update public.products
         set name = left(trim(v_item ->> 'name'), 200),
             description = coalesce(v_item ->> 'description', description),
             status = case when v_item ->> 'status' = 'inactive' then 'inactive' else 'active' end
       where id = v_pid
         and (name is distinct from left(trim(v_item ->> 'name'), 200) or (v_item ? 'description' and description is distinct from v_item ->> 'description')
              or status is distinct from case when v_item ->> 'status' = 'inactive' then 'inactive' else 'active' end);
    end if;
    if v_price = 'erp' and v_item ? 'price' then
      update public.products set price = (v_item ->> 'price')::numeric where id = v_pid and price is distinct from (v_item ->> 'price')::numeric;
    end if;
  end if;
  v_link := private.erp_link(v_conn, 'product', v_pid, v_item ->> 'external_id');
  if v_link = 'conflict' then
    perform set_config('vexo.erp_catalog_apply', 'off', true);
    perform public.erp_finish_record(p_record_id, p_attempt, 'review', null, 'already_linked', 'O produto já está vinculado a outro item do ERP.', null);
    return jsonb_build_object('status', 'review', 'reason', 'already_linked');
  end if;

  -- 2. Variações.
  if jsonb_typeof(v_item -> 'variants') = 'array' and jsonb_array_length(v_item -> 'variants') > 0 then
    for v_variant in select * from jsonb_array_elements(v_item -> 'variants') loop
      v_vid := null;
      select local_id into v_vid from public.erp_external_ids where connection_id = v_conn.id and entity = 'variant' and external_id = v_variant ->> 'external_id';
      if v_vid is null and coalesce(v_variant ->> 'sku', '') <> '' then
        select id into v_vid from public.product_variants where tenant_id = v_rec.tenant_id and product_id = v_pid and sku = v_variant ->> 'sku';
      end if;
      if v_vid is null then
        if v_catalog <> 'erp' then
          v_missing := v_missing || coalesce(v_variant ->> 'sku', v_variant ->> 'external_id');
          continue;
        end if;
        v_values := '{}';
        for v_attr in select key, value from jsonb_each_text(coalesce(v_variant -> 'attributes', '{}'::jsonb)) order by key loop
          select id into v_opt from public.product_options where product_id = v_pid and name = v_attr.key;
          if v_opt is null then
            insert into public.product_options (tenant_id, product_id, name, position)
            values (v_rec.tenant_id, v_pid, left(v_attr.key, 60), (select count(*) from public.product_options where product_id = v_pid))
            returning id into v_opt;
          end if;
          select id into v_val from public.product_option_values where product_option_id = v_opt and value = v_attr.value;
          if v_val is null then
            insert into public.product_option_values (tenant_id, product_option_id, value, position)
            values (v_rec.tenant_id, v_opt, left(v_attr.value, 60), (select count(*) from public.product_option_values where product_option_id = v_opt))
            returning id into v_val;
          end if;
          v_values := v_values || v_val;
          v_opt := null;
          v_val := null;
        end loop;
        insert into public.product_variants (tenant_id, product_id, sku, barcode, price, option_value_ids, is_active)
        values (v_rec.tenant_id, v_pid, nullif(v_variant ->> 'sku', ''), nullif(v_variant ->> 'barcode', ''),
                coalesce((v_variant ->> 'price')::numeric, (v_item ->> 'price')::numeric, 0), v_values, true)
        returning id into v_vid;
        insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values (v_rec.tenant_id, v_pid, v_vid, 0)
        on conflict do nothing;
        v_created := v_created + 1;
      else
        v_linked := v_linked + 1;
        if v_price = 'erp' and v_variant ? 'price' then
          update public.product_variants set price = (v_variant ->> 'price')::numeric where id = v_vid and price is distinct from (v_variant ->> 'price')::numeric;
        end if;
      end if;
      if private.erp_link(v_conn, 'variant', v_vid, v_variant ->> 'external_id') = 'conflict' then
        v_missing := v_missing || coalesce(v_variant ->> 'sku', v_variant ->> 'external_id');
      end if;
    end loop;
  elsif v_action = 'created' then
    insert into public.product_inventory (tenant_id, product_id, variant_id, stock_quantity) values (v_rec.tenant_id, v_pid, null, 0)
    on conflict do nothing;
  end if;
  perform set_config('vexo.erp_catalog_apply', 'off', true);

  v_result := jsonb_build_object('action', v_action, 'product_id', v_pid, 'variants_linked', v_linked, 'variants_created', v_created, 'variants_missing', to_jsonb(v_missing));
  if cardinality(v_missing) > 0 then
    perform public.erp_finish_record(p_record_id, p_attempt, 'review', v_item ->> 'external_id', 'variants_missing',
      'Variações sem correspondência na VEXO: ' || array_to_string(v_missing, ', ') || '.', v_result);
    return v_result || jsonb_build_object('status', 'review');
  end if;
  perform public.erp_finish_record(p_record_id, p_attempt, 'succeeded', v_item ->> 'external_id', null, null, v_result);
  return v_result || jsonb_build_object('status', 'succeeded');
end;
$$;

-- Saldo oficial do ERP para um item vinculado (callback ou leitura).
create function public.erp_confirm_balance(p_connection_id uuid, p_external_id text, p_balance integer, p_version bigint, p_absorbed uuid[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn public.erp_connections;
  v_pid uuid;
  v_vid uuid;
begin
  select * into v_conn from public.erp_connections where id = p_connection_id;
  if v_conn.id is null then
    raise exception 'connection not found' using errcode = 'P0002';
  end if;
  if not private.erp_controls_stock(v_conn.tenant_id) then
    return jsonb_build_object('status', 'not_authority');
  end if;
  select v.product_id, v.id into v_pid, v_vid
    from public.erp_external_ids x join public.product_variants v on v.id = x.local_id
   where x.connection_id = p_connection_id and x.entity = 'variant' and x.external_id = p_external_id;
  if v_pid is null then
    select x.local_id into v_pid from public.erp_external_ids x
     where x.connection_id = p_connection_id and x.entity = 'product' and x.external_id = p_external_id
       and exists (select 1 from public.product_inventory i where i.product_id = x.local_id and i.variant_id is null);
  end if;
  if v_pid is null then
    return jsonb_build_object('status', 'not_linked');
  end if;
  update public.erp_connections set last_balance_at = now() where id = p_connection_id;
  return public.erp_confirm_stock(v_conn.tenant_id, v_pid, v_vid, p_balance, p_version, p_absorbed);
end;
$$;

create function public.erp_linked_stock_units(p_connection_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.external_id order by x.external_id), '[]'::jsonb)
    from public.erp_external_ids x
   where x.connection_id = p_connection_id
     and (x.entity = 'variant'
          or (x.entity = 'product' and exists (select 1 from public.product_inventory i where i.product_id = x.local_id and i.variant_id is null)))
$$;

-- Segredo para verificar a assinatura do callback (só o servidor).
create function public.erp_callback_context(p_connection_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('tenant_id', c.tenant_id, 'status', c.status, 'secret', s.secret)
    from public.erp_connections c join private.erp_callback_secrets s on s.connection_id = c.id
   where c.id = p_connection_id
$$;

-- Registra o evento do callback; 'duplicate' se o id já chegou antes.
create function public.erp_record_callback(p_connection_id uuid, p_event_id text, p_kind text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.erp_callback_events (tenant_id, connection_id, event_id, kind)
  select c.tenant_id, c.id, left(p_event_id, 120), left(p_kind, 40) from public.erp_connections c where c.id = p_connection_id
  on conflict (connection_id, event_id) do nothing;
  return case when found then 'new' else 'duplicate' end;
end;
$$;

create function public.erp_finish_callback(p_connection_id uuid, p_event_id text, p_outcome text)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.erp_callback_events set outcome = left(p_outcome, 60) where connection_id = p_connection_id and event_id = p_event_id
$$;

-- Venda aceita depois (ERP que confirma de forma assíncrona).
create function public.erp_sale_accepted(p_connection_id uuid, p_key text, p_external_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec public.erp_sync_records;
begin
  select * into v_rec from public.erp_sync_records where connection_id = p_connection_id and kind = 'sale' and idem_key = p_key for update;
  if v_rec.id is null then
    return 'unknown';
  end if;
  if v_rec.status = 'succeeded' then
    return 'duplicate';
  end if;
  update public.erp_sync_records set status = 'succeeded', external_id = left(p_external_id, 120), lease_until = null, last_error_code = null, last_error_message = null where id = v_rec.id;
  insert into public.erp_external_ids (tenant_id, connection_id, entity, local_id, external_id)
  values (v_rec.tenant_id, v_rec.connection_id, v_rec.source_type, v_rec.source_id, left(p_external_id, 120)) on conflict do nothing;
  return 'applied';
end;
$$;

create function public.erp_mark_synced(p_connection_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.erp_connections set last_sync_at = now() where id = p_connection_id
$$;

create function public.erp_active_connections(p_limit integer)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'tenant_id', c.tenant_id, 'provider', c.provider) order by c.last_sync_at nulls first), '[]'::jsonb)
    from (select * from public.erp_connections where status = 'active' order by last_sync_at nulls first limit least(greatest(coalesce(p_limit, 10), 1), 50)) c
$$;

-- ---------------------------------------------------------------------
-- ERP simulado (service_role)
-- ---------------------------------------------------------------------

create function public.erp_simulator(p_connection_id uuid, p_op text, p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conn public.erp_connections;
  v_doc public.erp_simulator_documents;
  v_stock public.erp_simulator_stock;
  v_ext text;
  v_variant jsonb;
begin
  select * into v_conn from public.erp_connections where id = p_connection_id;
  if v_conn.id is null or v_conn.provider <> 'simulated' then
    raise exception 'simulator not available for this connection' using errcode = 'P0001';
  end if;
  if p_op in ('seed_product', 'set_balance') then
    null; -- preparação do cenário: não depende da disponibilidade.
  elsif v_conn.simulate_unavailable then
    raise exception 'erp_simulator_unavailable' using errcode = 'P0001';
  end if;

  if p_op = 'seed_product' then
    insert into public.erp_simulator_products (connection_id, external_id, payload)
    values (p_connection_id, p_payload ->> 'external_id', p_payload)
    on conflict (connection_id, external_id) do update set payload = excluded.payload, version = public.erp_simulator_products.version + 1;
    for v_ext in
      select x ->> 'external_id' from jsonb_array_elements(case when jsonb_typeof(p_payload -> 'variants') = 'array' and jsonb_array_length(p_payload -> 'variants') > 0
                                                               then p_payload -> 'variants' else jsonb_build_array(p_payload) end) x
    loop
      insert into public.erp_simulator_stock (connection_id, external_id) values (p_connection_id, v_ext) on conflict do nothing;
    end loop;
    return jsonb_build_object('status', 'ok');
  elsif p_op = 'set_balance' then
    insert into public.erp_simulator_stock (connection_id, external_id, balance) values (p_connection_id, p_payload ->> 'external_id', (p_payload ->> 'balance')::integer)
    on conflict (connection_id, external_id) do update set balance = excluded.balance, version = public.erp_simulator_stock.version + 1;
    return jsonb_build_object('status', 'ok');
  elsif p_op = 'list_catalog' then
    return coalesce((select jsonb_agg(p.payload || jsonb_build_object('version', p.version::text) order by p.external_id) from public.erp_simulator_products p where p.connection_id = p_connection_id), '[]'::jsonb);
  elsif p_op = 'post_sale' then
    select * into v_doc from public.erp_simulator_documents where connection_id = p_connection_id and key = p_payload ->> 'key' for update;
    if v_doc.key is not null then
      update public.erp_simulator_documents set received_count = received_count + 1 where connection_id = p_connection_id and key = v_doc.key;
      return jsonb_build_object('external_id', v_doc.external_id, 'duplicate', true, 'lost', v_conn.simulate_lost_response);
    end if;
    if jsonb_typeof(p_payload -> 'items') <> 'array' or jsonb_array_length(p_payload -> 'items') = 0 then
      return jsonb_build_object('rejected', true, 'code', 'SIM-422', 'message', 'Venda sem itens.');
    end if;
    v_ext := 'PV-' || lpad(((select count(*) from public.erp_simulator_documents where connection_id = p_connection_id) + 1)::text, 6, '0');
    insert into public.erp_simulator_documents (connection_id, key, external_id, payload) values (p_connection_id, p_payload ->> 'key', v_ext, p_payload);
    return jsonb_build_object('external_id', v_ext, 'duplicate', false, 'lost', v_conn.simulate_lost_response);
  elsif p_op = 'push_stock_event' then
    select * into v_stock from public.erp_simulator_stock where connection_id = p_connection_id and external_id = p_payload ->> 'external_id' for update;
    if v_stock.external_id is null then
      return jsonb_build_object('rejected', true, 'code', 'SIM-404', 'message', 'Item desconhecido no ERP.');
    end if;
    if not ((p_payload ->> 'event_id')::uuid = any(v_stock.absorbed)) then
      update public.erp_simulator_stock
         set balance = greatest(balance + (p_payload ->> 'delta')::integer, 0), version = version + 1,
             absorbed = absorbed || (p_payload ->> 'event_id')::uuid
       where connection_id = p_connection_id and external_id = v_stock.external_id
       returning * into v_stock;
    end if;
    return jsonb_build_object('external_id', v_stock.external_id, 'balance', v_stock.balance, 'version', v_stock.version, 'absorbed', to_jsonb(v_stock.absorbed), 'lost', v_conn.simulate_lost_response);
  elsif p_op = 'get_balances' then
    return coalesce((select jsonb_agg(jsonb_build_object('external_id', s.external_id, 'balance', s.balance, 'version', s.version, 'absorbed', to_jsonb(s.absorbed)))
                       from public.erp_simulator_stock s
                      where s.connection_id = p_connection_id and s.external_id in (select jsonb_array_elements_text(p_payload -> 'external_ids'))), '[]'::jsonb);
  end if;
  raise exception 'invalid simulator operation' using errcode = '22023';
end;
$$;

-- ---------------------------------------------------------------------
-- Painel (erp.view / erp.manage)
-- ---------------------------------------------------------------------

create function public.erp_connect(p_tenant_id uuid, p_provider_candidate text, p_credential_ref text, p_secret text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.erp_require(p_tenant_id, 'erp.manage');
  if p_secret is null or p_secret !~ '^[A-Za-z0-9_-]{32,128}$' then
    raise exception 'invalid secret' using errcode = '22023';
  end if;
  if exists (select 1 from public.erp_connections where tenant_id = p_tenant_id) then
    raise exception 'store already has an erp connection' using errcode = 'P0001';
  end if;
  insert into public.erp_connections (tenant_id, provider, provider_candidate, credential_ref, created_by)
  values (p_tenant_id, 'simulated', nullif(trim(p_provider_candidate), ''), nullif(trim(p_credential_ref), ''), auth.uid())
  returning id into v_id;
  insert into private.erp_callback_secrets (connection_id, secret) values (v_id, p_secret);
  -- Movimentos já registrados (modo conectado ligado antes da conexão).
  insert into public.erp_sync_records (tenant_id, connection_id, direction, kind, source_type, source_id, idem_key)
  select p_tenant_id, v_id, 'outbound', 'stock_event', 'stock_event', e.id, e.id::text
    from public.erp_stock_events e where e.tenant_id = p_tenant_id and e.absorbed_at is null
  on conflict do nothing;
  perform private.log_audit(p_tenant_id, 'ERP_CONNECTED', 'erp_connection', v_id::text, null, jsonb_build_object('provider', 'simulated', 'candidate', p_provider_candidate));
  return v_id;
end;
$$;

create function public.erp_rotate_secret(p_tenant_id uuid, p_secret text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.erp_require(p_tenant_id, 'erp.manage');
  if p_secret is null or p_secret !~ '^[A-Za-z0-9_-]{32,128}$' then
    raise exception 'invalid secret' using errcode = '22023';
  end if;
  select id into v_id from public.erp_connections where tenant_id = p_tenant_id;
  if v_id is null then
    raise exception 'no erp connection' using errcode = 'P0002';
  end if;
  update private.erp_callback_secrets set secret = p_secret, rotated_at = now() where connection_id = v_id;
  perform private.log_audit(p_tenant_id, 'ERP_SECRET_ROTATED', 'erp_connection', v_id::text, null, null);
end;
$$;

create function public.erp_update_connection(p_tenant_id uuid, p_status text, p_simulate_unavailable boolean, p_simulate_lost_response boolean, p_provider_candidate text, p_credential_ref text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old public.erp_connections;
begin
  perform private.erp_require(p_tenant_id, 'erp.manage');
  select * into v_old from public.erp_connections where tenant_id = p_tenant_id for update;
  if v_old.id is null then
    raise exception 'no erp connection' using errcode = 'P0002';
  end if;
  if p_status not in ('active', 'paused') then
    raise exception 'invalid status' using errcode = '22023';
  end if;
  update public.erp_connections
     set status = p_status, simulate_unavailable = coalesce(p_simulate_unavailable, false), simulate_lost_response = coalesce(p_simulate_lost_response, false),
         provider_candidate = nullif(trim(p_provider_candidate), ''), credential_ref = nullif(trim(p_credential_ref), '')
   where id = v_old.id;
  perform private.log_audit(p_tenant_id, 'ERP_CONNECTION_UPDATED', 'erp_connection', v_old.id::text,
    jsonb_build_object('status', v_old.status, 'simulate_unavailable', v_old.simulate_unavailable, 'simulate_lost_response', v_old.simulate_lost_response),
    jsonb_build_object('status', p_status, 'simulate_unavailable', p_simulate_unavailable, 'simulate_lost_response', p_simulate_lost_response));
end;
$$;

-- Reprocessar: volta para a fila agora, com as tentativas zeradas.
create function public.erp_reprocess_record(p_tenant_id uuid, p_record_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  perform private.erp_require(p_tenant_id, 'erp.manage');
  select status into v_status from public.erp_sync_records where id = p_record_id and tenant_id = p_tenant_id for update;
  if v_status is null then
    raise exception 'record not found for this store' using errcode = 'P0002';
  end if;
  if v_status not in ('failed', 'review', 'dead') then
    return 'not_needed';
  end if;
  update public.erp_sync_records set status = 'pending', attempts = 0, next_attempt_at = now(), lease_until = null where id = p_record_id;
  perform private.log_audit(p_tenant_id, 'ERP_RECORD_REPROCESSED', 'erp_sync_record', p_record_id::text, jsonb_build_object('status', v_status), null);
  return 'queued';
end;
$$;

-- Conciliação de estoque: local x saldo oficial do ERP + movimentos ainda
-- não absorvidos.
create function public.erp_stock_reconciliation(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_conn uuid;
begin
  perform private.erp_require(p_tenant_id, 'erp.view');
  select id into v_conn from public.erp_connections where tenant_id = p_tenant_id;
  if v_conn is null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(r order by r ->> 'label')
    from (
      select jsonb_build_object(
        'external_id', private.erp_stock_unit_external(v_conn, i.product_id, i.variant_id),
        'label', p.name || coalesce(' · ' || private.sales_channel_variant_label(i.variant_id), ''),
        'local', i.stock_quantity, 'erp_balance', st.erp_balance, 'erp_version', st.erp_version, 'confirmed_at', st.confirmed_at,
        'pending', coalesce((select sum(e.delta) from public.erp_stock_events e where e.inventory_id = i.id and e.absorbed_at is null), 0),
        'difference', case when st.erp_balance is null then null
                           else i.stock_quantity - greatest(st.erp_balance + coalesce((select sum(e.delta) from public.erp_stock_events e where e.inventory_id = i.id and e.absorbed_at is null), 0), 0) end) as r
      from public.product_inventory i
      join public.products p on p.id = i.product_id
      left join public.erp_stock_state st on st.inventory_id = i.id
      where i.tenant_id = p_tenant_id and private.erp_stock_unit_external(v_conn, i.product_id, i.variant_id) is not null
    ) s), '[]'::jsonb);
end;
$$;

-- ---------------------------------------------------------------------
-- Permissões das funções
-- ---------------------------------------------------------------------

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.erp_claim_records(uuid, integer)',
    'public.erp_finish_record(uuid, integer, text, text, text, text, jsonb)',
    'public.erp_enqueue_catalog(uuid, jsonb)',
    'public.erp_apply_catalog_item(uuid, integer)',
    'public.erp_confirm_balance(uuid, text, integer, bigint, uuid[])',
    'public.erp_linked_stock_units(uuid)',
    'public.erp_callback_context(uuid)',
    'public.erp_record_callback(uuid, text, text)',
    'public.erp_finish_callback(uuid, text, text)',
    'public.erp_sale_accepted(uuid, text, text)',
    'public.erp_mark_synced(uuid)',
    'public.erp_active_connections(integer)',
    'public.erp_simulator(uuid, text, jsonb)'
  ] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array[
    'public.erp_connect(uuid, text, text, text)',
    'public.erp_rotate_secret(uuid, text)',
    'public.erp_update_connection(uuid, text, boolean, boolean, text, text)',
    'public.erp_reprocess_record(uuid, uuid)',
    'public.erp_stock_reconciliation(uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end;
$$;
revoke all on function private.erp_slug(text, text) from public;
