-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- F-1a (JON-266, "Ordem F-1"): entrega própria por REGIÃO. Hoje a entrega própria é um preço fixo único e o checkout não confere o
-- endereço: um cliente de outro estado pode escolher "Entrega própria" e gerar um pedido que a loja não entrega.
--
-- O que este SQL faz:
--   1. `own_delivery_zones`: zonas da loja (nome, preço, prazo, pedido mínimo, frete grátis acima de um valor), cada uma definida
--      por faixas de CEP e/ou bairros de uma cidade. Uma faixa de CEP ou um bairro não pode estar em duas zonas ativas.
--   2. `cep_lookup_cache`: cidade/UF/bairro de um CEP, gravados SÓ pelo servidor (service_role), depois de consultar a fonte
--      pública. É o que o banco usa para conferir bairro sem confiar no que o cliente digitou no formulário.
--   3. `public.own_delivery_quote(tenant, cep, subtotal)`: a conta única (zona, preço, frete grátis, mínimo). A vitrine mostra o
--      que ela responde e o checkout cobra o que ela responde.
--   4. `apply_shipping_to_order` (mesma assinatura): para `own_delivery`, RECUSA o CEP fora da área e cobra o preço da zona, não o
--      de `shipping_methods.price`. É o portão final, dentro de `checkout_cart_secure`: vale mesmo com o formulário adulterado ou
--      chamando o servidor direto. Registra a zona no pedido (`shipping_zone_id`, `shipping_zone_name`).
--   5. `public.save_own_delivery_zones(...)`: ÚNICO caminho de escrita. O lojista (`settings.update`) e o MASTER (motivo
--      obrigatório) usam a MESMA função, com a sessão de quem pede (sem chave de serviço): a auditoria (`audit_logs`, antes e
--      depois, sem dado pessoal) e a regra de quem pode ficam no banco.
--   6. Chave `own_delivery_zones` na matriz de planos (Master → Planos → Recursos liberados): o MASTER liga e desliga por plano.
--   7. `get_order_confirmation` passa a devolver `shippingZone` (mesma assinatura).
--
-- Fail-closed: sem este arquivo a entrega própria continua como está hoje (preço fixo, sem conferir CEP), e o código novo só
-- chama o que existe depois dele. Com o arquivo aplicado, uma loja SEM zona cadastrada deixa de oferecer a entrega própria até
-- cadastrar a área atendida (a área é obrigatória para ativar); o painel avisa isso na tela.
--
-- Acesso: RLS ligada e forçada. Leitura das zonas: membro da loja ou administrador da plataforma. Escrita: só pela função acima.
-- `anon` não lê tabela nenhuma; só executa `own_delivery_quote` (mostra o que a vitrine mostra de qualquer jeito).
-- Idempotente de propósito (o e2e aplica num banco descartável, uma vez por perfil).
-- Para virar migration: copiar para supabase/migrations/ com a data da janela, atualizar as contagens em
-- docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'own_delivery_zones', 'Entrega própria por região', 'Zonas de entrega própria por faixa de CEP e bairro, com preço, prazo, mínimo e frete grátis por zona.', 'operations'
where not exists (select 1 from public.features where key = 'own_delivery_zones');

insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'own_delivery_zones'
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);

-- Minúsculas, sem acento, espaços colapsados: a mesma regra de `normalizeText` (features/shipping/own-delivery-zones.ts).
create or replace function private.own_delivery_norm(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select btrim(regexp_replace(
    translate(lower(coalesce(p_text, '')),
      'áàâãäåéèêëíìîïóòôõöúùûüçñýÿ',
      'aaaaaaeeeeiiiiooooouuuucnyy'),
    '\s+', ' ', 'g'));
$$;

create table if not exists public.own_delivery_zones (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  price numeric(10, 2) not null check (price >= 0 and price <= 99999.99),
  estimated_days integer check (estimated_days is null or estimated_days between 0 and 60),
  min_order numeric(10, 2) check (min_order is null or (min_order > 0 and min_order <= 99999.99)),
  free_above numeric(10, 2) check (free_above is null or (free_above > 0 and free_above <= 99999.99)),
  -- [{"from": 1000000, "to": 1999999}, ...]: CEP de 8 dígitos como número, limites inclusivos.
  zip_ranges jsonb not null default '[]'::jsonb check (jsonb_typeof(zip_ranges) = 'array' and jsonb_array_length(zip_ranges) <= 30),
  -- Bairros já normalizados (private.own_delivery_norm). Só valem junto de city + state.
  neighborhoods text[] not null default '{}' check (cardinality(neighborhoods) <= 100),
  city text check (city is null or char_length(btrim(city)) between 1 and 120),
  state text check (state is null or state ~ '^[A-Za-z]{2}$'),
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint own_delivery_zones_area_chk check (jsonb_array_length(zip_ranges) > 0 or cardinality(neighborhoods) > 0),
  constraint own_delivery_zones_neighborhood_city_chk check (cardinality(neighborhoods) = 0 or (city is not null and state is not null))
);

create index if not exists own_delivery_zones_tenant_idx on public.own_delivery_zones (tenant_id, sort_order, created_at);

alter table public.own_delivery_zones enable row level security;
alter table public.own_delivery_zones force row level security;

drop policy if exists "members read own_delivery_zones" on public.own_delivery_zones;
create policy "members read own_delivery_zones" on public.own_delivery_zones
  for select to authenticated
  using (private.is_tenant_member(tenant_id) or private.is_platform_admin());

revoke all on public.own_delivery_zones from public, anon, authenticated, service_role;
grant select on public.own_delivery_zones to authenticated;
grant select, insert, update, delete on public.own_delivery_zones to service_role;

-- Cidade, UF e bairro de um CEP (dado público de endereço, sem pessoa). Só o servidor escreve, depois de consultar a fonte.
create table if not exists public.cep_lookup_cache (
  cep text primary key check (cep ~ '^[0-9]{8}$'),
  state text not null check (state ~ '^[A-Za-z]{2}$'),
  city text not null check (char_length(btrim(city)) between 1 and 120),
  neighborhood text check (neighborhood is null or char_length(btrim(neighborhood)) between 1 and 120),
  fetched_at timestamptz not null default now()
);

alter table public.cep_lookup_cache enable row level security;
alter table public.cep_lookup_cache force row level security;
revoke all on public.cep_lookup_cache from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.cep_lookup_cache to service_role;

alter table public.orders
  add column if not exists shipping_zone_id uuid references public.own_delivery_zones (id) on delete set null,
  add column if not exists shipping_zone_name text check (shipping_zone_name is null or char_length(shipping_zone_name) <= 80);

-- A loja pode usar zonas? (plano com a chave + assinatura ativa ou em teste). Mesma forma de abandoned_cart_recovery_enabled.
create or replace function public.own_delivery_zones_enabled(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(private.tenant_commercial_status(p_tenant_id) in ('ACTIVE', 'TRIALING'), false)
    and exists (
      select 1
      from public.subscriptions s
      join public.plan_features pf on pf.plan_id = s.plan_id
      join public.features f on f.id = pf.feature_id
      where s.tenant_id = p_tenant_id and f.key = 'own_delivery_zones' and f.is_active
    );
$$;

revoke all on function public.own_delivery_zones_enabled(uuid) from public;
grant execute on function public.own_delivery_zones_enabled(uuid) to anon, authenticated, service_role;

-- Zona que atende o CEP. A faixa de CEP decide primeiro; o bairro só vale com cidade/UF/bairro conhecidos pelo servidor (cache).
create or replace function private.own_delivery_zone_for(p_tenant_id uuid, p_zip text)
returns public.own_delivery_zones
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_zip integer;
  v_zone public.own_delivery_zones;
  v_cache public.cep_lookup_cache;
begin
  if p_zip is null or p_zip !~ '^[0-9]{8}$' then
    return null;
  end if;
  v_zip := p_zip::integer;

  select z.* into v_zone
  from public.own_delivery_zones z
  where z.tenant_id = p_tenant_id and z.active
    and exists (
      select 1 from jsonb_array_elements(z.zip_ranges) r
      where v_zip between (r ->> 'from')::integer and (r ->> 'to')::integer
    )
  order by z.sort_order, z.created_at
  limit 1;
  if v_zone.id is not null then
    return v_zone;
  end if;

  select c.* into v_cache from public.cep_lookup_cache c where c.cep = p_zip;
  if v_cache.cep is null or v_cache.neighborhood is null then
    return null;
  end if;

  select z.* into v_zone
  from public.own_delivery_zones z
  where z.tenant_id = p_tenant_id and z.active
    and z.city is not null and z.state is not null
    and private.own_delivery_norm(z.city) = private.own_delivery_norm(v_cache.city)
    and lower(z.state) = lower(v_cache.state)
    and private.own_delivery_norm(v_cache.neighborhood) = any (z.neighborhoods)
  order by z.sort_order, z.created_at
  limit 1;
  if v_zone.id is not null then
    return v_zone;
  end if;
  return null;
end;
$$;

revoke all on function private.own_delivery_zone_for(uuid, text) from public, anon, authenticated;
grant execute on function private.own_delivery_zone_for(uuid, text) to service_role;

-- A conta única: status `ok` (com zona, preço, prazo, frete grátis, quanto falta, mínimo), `out_of_area`, `disabled`, `invalid_zip`.
create or replace function public.own_delivery_quote(p_tenant_id uuid, p_zip text, p_subtotal numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_zip text := regexp_replace(coalesce(p_zip, ''), '\D', '', 'g');
  v_zone public.own_delivery_zones;
  v_sub numeric := coalesce(p_subtotal, 0);
  v_free boolean;
begin
  if not public.own_delivery_zones_enabled(p_tenant_id) then
    return jsonb_build_object('status', 'disabled');
  end if;
  if v_zip !~ '^[0-9]{8}$' then
    return jsonb_build_object('status', 'invalid_zip');
  end if;

  v_zone := private.own_delivery_zone_for(p_tenant_id, v_zip);
  if v_zone.id is null then
    return jsonb_build_object('status', 'out_of_area');
  end if;

  v_free := v_zone.free_above is not null and round(v_sub * 100) >= round(v_zone.free_above * 100);
  return jsonb_build_object(
    'status', 'ok',
    'zoneId', v_zone.id,
    'zoneName', v_zone.name,
    'price', case when v_free then 0 else v_zone.price end,
    'estimatedDays', v_zone.estimated_days,
    'free', v_free,
    'missingForFree', case when v_zone.free_above is not null and not v_free then (round(v_zone.free_above * 100) - round(v_sub * 100)) / 100 else null end,
    'minOrder', v_zone.min_order,
    'belowMinimum', v_zone.min_order is not null and round(v_sub * 100) < round(v_zone.min_order * 100)
  );
end;
$$;

revoke all on function public.own_delivery_quote(uuid, text, numeric) from public;
grant execute on function public.own_delivery_quote(uuid, text, numeric) to anon, authenticated, service_role;

-- O servidor precisa consultar a fonte de CEP? Só quando a loja tem zona por bairro e o CEP não caiu em nenhuma faixa nem está no cache.
create or replace function public.own_delivery_cep_lookup_needed(p_tenant_id uuid, p_zip text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_zip ~ '^[0-9]{8}$'
    and public.own_delivery_zones_enabled(p_tenant_id)
    and exists (select 1 from public.own_delivery_zones z where z.tenant_id = p_tenant_id and z.active and cardinality(z.neighborhoods) > 0)
    and (select (private.own_delivery_zone_for(p_tenant_id, p_zip)).id) is null
    and not exists (select 1 from public.cep_lookup_cache c where c.cep = p_zip and c.fetched_at > now() - interval '90 days');
$$;

revoke all on function public.own_delivery_cep_lookup_needed(uuid, text) from public, anon, authenticated;
grant execute on function public.own_delivery_cep_lookup_needed(uuid, text) to service_role;

-- O portão final no checkout. Mesma assinatura e mesma regra de antes para qualquer modalidade que não seja `own_delivery`.
create or replace function public.apply_shipping_to_order(p_tenant_id uuid, p_order_id uuid, p_shipping_method_id uuid, p_expected_price numeric)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_order public.orders;
  v_method public.shipping_methods;
  v_price numeric;
  v_days integer;
  v_zone_id uuid;
  v_zone_name text;
  v_quote jsonb;
begin
  select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if v_order.id is null then
    raise exception 'order not found for this store' using errcode = 'P0002';
  end if;
  if v_order.status <> 'PENDING' then
    raise exception 'order can no longer be changed' using errcode = 'P0002';
  end if;

  select * into v_method
  from public.shipping_methods
  where id = p_shipping_method_id and tenant_id = p_tenant_id and status = 'active';
  if v_method.id is null then
    raise exception 'shipping method not available' using errcode = 'P0002';
  end if;

  if v_method.type <> 'pickup' and v_order.shipping_address is null then
    raise exception 'order has no shipping address for this method' using errcode = 'P0002';
  end if;

  v_price := v_method.price;
  v_days := v_method.estimated_days;

  if v_method.type = 'own_delivery' then
    -- Zona e preço vêm SÓ do banco, a partir do CEP congelado no pedido (nunca do formulário nem do preço que o cliente viu).
    v_quote := public.own_delivery_quote(p_tenant_id, v_order.shipping_address ->> 'zip', v_order.subtotal);
    if v_quote ->> 'status' = 'out_of_area' then
      raise exception 'own delivery out of area' using errcode = 'P0002';
    elsif v_quote ->> 'status' <> 'ok' then
      raise exception 'shipping method not available' using errcode = 'P0002';
    end if;
    if (v_quote ->> 'belowMinimum')::boolean then
      raise exception 'own delivery below minimum order' using errcode = 'P0002';
    end if;
    v_price := (v_quote ->> 'price')::numeric;
    v_days := coalesce((v_quote ->> 'estimatedDays')::integer, v_method.estimated_days);
    v_zone_id := (v_quote ->> 'zoneId')::uuid;
    v_zone_name := v_quote ->> 'zoneName';
  end if;

  if abs(v_price - p_expected_price) > 0.01 then
    raise exception 'shipping price has changed' using errcode = 'P0002';
  end if;

  update public.orders
  set shipping_total = v_price,
      shipping_method = v_method.name,
      shipping_provider = v_method.type,
      shipping_estimated_days = v_days,
      shipping_reference = v_method.id::text,
      shipping_zone_id = v_zone_id,
      shipping_zone_name = v_zone_name,
      shipping_address = case when v_method.type = 'pickup' then null else v_order.shipping_address end,
      total = v_order.subtotal + v_price - v_order.discount_total
  where id = p_order_id and tenant_id = p_tenant_id;
end;
$function$;

-- Grava a lista de zonas da loja de uma vez: cria, altera e apaga. Lojista (settings.update) ou MASTER (motivo obrigatório).
-- `p_zones`: [{id?, name, price, estimatedDays, minOrder, freeAbove, zipRanges:[{from,to}], neighborhoods:[...], city, state, active}]
create or replace function public.save_own_delivery_zones(p_tenant_id uuid, p_zones jsonb, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_is_master boolean;
  v_is_member boolean;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_before jsonb;
  v_after jsonb;
  v_item jsonb;
  v_pos integer := 0;
  v_id uuid;
  v_keep uuid[] := '{}';
  v_ranges jsonb;
  v_hoods text[];
  v_a record;
  v_b record;
begin
  if v_uid is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  v_is_master := exists (select 1 from public.platform_admins pa where pa.user_id = v_uid and pa.role = 'MASTER');
  v_is_member := private.has_permission(p_tenant_id, 'settings.update');
  if not (v_is_master or v_is_member) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_is_master and not v_is_member and (v_reason is null or char_length(v_reason) < 5) then
    raise exception 'reason required' using errcode = 'P0001';
  end if;
  if not public.own_delivery_zones_enabled(p_tenant_id) then
    raise exception 'feature disabled' using errcode = 'P0001';
  end if;
  if p_zones is null or jsonb_typeof(p_zones) <> 'array' or jsonb_array_length(p_zones) > 20 then
    raise exception 'invalid zones' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', z.id, 'name', z.name, 'price', z.price, 'estimatedDays', z.estimated_days, 'minOrder', z.min_order,
    'freeAbove', z.free_above, 'zipRanges', z.zip_ranges, 'neighborhoods', to_jsonb(z.neighborhoods),
    'city', z.city, 'state', z.state, 'active', z.active) order by z.sort_order, z.created_at), '[]'::jsonb)
  into v_before
  from public.own_delivery_zones z where z.tenant_id = p_tenant_id;

  for v_item in select * from jsonb_array_elements(p_zones) loop
    v_ranges := coalesce(v_item -> 'zipRanges', '[]'::jsonb);
    select coalesce(array_agg(distinct private.own_delivery_norm(h)) filter (where private.own_delivery_norm(h) <> ''), '{}')
    into v_hoods
    from jsonb_array_elements_text(coalesce(v_item -> 'neighborhoods', '[]'::jsonb)) h;
    v_id := nullif(v_item ->> 'id', '')::uuid;

    if v_id is not null and exists (select 1 from public.own_delivery_zones z where z.id = v_id and z.tenant_id = p_tenant_id) then
      update public.own_delivery_zones z set
        name = btrim(v_item ->> 'name'),
        price = (v_item ->> 'price')::numeric,
        estimated_days = nullif(v_item ->> 'estimatedDays', '')::integer,
        min_order = nullif(v_item ->> 'minOrder', '')::numeric,
        free_above = nullif(v_item ->> 'freeAbove', '')::numeric,
        zip_ranges = v_ranges,
        neighborhoods = v_hoods,
        city = nullif(btrim(coalesce(v_item ->> 'city', '')), ''),
        state = nullif(upper(btrim(coalesce(v_item ->> 'state', ''))), ''),
        active = coalesce((v_item ->> 'active')::boolean, true),
        sort_order = v_pos,
        updated_at = now()
      where z.id = v_id and z.tenant_id = p_tenant_id;
    else
      insert into public.own_delivery_zones (tenant_id, name, price, estimated_days, min_order, free_above, zip_ranges, neighborhoods, city, state, active, sort_order)
      values (
        p_tenant_id, btrim(v_item ->> 'name'), (v_item ->> 'price')::numeric, nullif(v_item ->> 'estimatedDays', '')::integer,
        nullif(v_item ->> 'minOrder', '')::numeric, nullif(v_item ->> 'freeAbove', '')::numeric, v_ranges, v_hoods,
        nullif(btrim(coalesce(v_item ->> 'city', '')), ''), nullif(upper(btrim(coalesce(v_item ->> 'state', ''))), ''),
        coalesce((v_item ->> 'active')::boolean, true), v_pos)
      returning id into v_id;
    end if;
    v_keep := v_keep || v_id;
    v_pos := v_pos + 1;
  end loop;

  delete from public.own_delivery_zones z where z.tenant_id = p_tenant_id and not (z.id = any (v_keep));

  -- Sobreposição entre zonas ATIVAS: faixa de CEP ou bairro (na mesma cidade/UF) em duas zonas.
  for v_a in select z.id, z.name, z.zip_ranges, z.neighborhoods, z.city, z.state from public.own_delivery_zones z where z.tenant_id = p_tenant_id and z.active loop
    for v_b in select z.id, z.name, z.zip_ranges, z.neighborhoods, z.city, z.state from public.own_delivery_zones z where z.tenant_id = p_tenant_id and z.active and z.id > v_a.id loop
      if exists (
        select 1 from jsonb_array_elements(v_a.zip_ranges) ra, jsonb_array_elements(v_b.zip_ranges) rb
        where (ra ->> 'from')::integer <= (rb ->> 'to')::integer and (rb ->> 'from')::integer <= (ra ->> 'to')::integer
      ) then
        raise exception 'zones overlap by zip range' using errcode = 'P0001';
      end if;
      if private.own_delivery_norm(v_a.city) = private.own_delivery_norm(v_b.city)
         and lower(coalesce(v_a.state, '')) = lower(coalesce(v_b.state, ''))
         and v_a.neighborhoods && v_b.neighborhoods then
        raise exception 'zones overlap by neighborhood' using errcode = 'P0001';
      end if;
    end loop;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', z.id, 'name', z.name, 'price', z.price, 'estimatedDays', z.estimated_days, 'minOrder', z.min_order,
    'freeAbove', z.free_above, 'zipRanges', z.zip_ranges, 'neighborhoods', to_jsonb(z.neighborhoods),
    'city', z.city, 'state', z.state, 'active', z.active) order by z.sort_order, z.created_at), '[]'::jsonb)
  into v_after
  from public.own_delivery_zones z where z.tenant_id = p_tenant_id;

  -- Quem, quando, antes e depois: só configuração da loja, nenhum dado de cliente. O ator vem de auth.uid().
  if v_before is distinct from v_after then
    perform private.log_audit(p_tenant_id, 'OWN_DELIVERY_ZONES_UPDATED', 'tenant', p_tenant_id::text, v_before, v_after, v_reason, '{}'::jsonb);
  end if;

  return jsonb_build_object('zones', v_after, 'byMaster', v_is_master and not v_is_member);
end;
$$;

revoke all on function public.save_own_delivery_zones(uuid, jsonb, text) from public, anon;
grant execute on function public.save_own_delivery_zones(uuid, jsonb, text) to authenticated, service_role;

-- "Ajustado pela plataforma em <data>": a última gravação feita pelo MASTER, se nenhuma do lojista veio depois.
create or replace function public.own_delivery_platform_adjustment(p_tenant_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case when l.actor_type = 'master' then l.created_at end
  from public.audit_logs l
  where l.tenant_id = p_tenant_id and l.action = 'OWN_DELIVERY_ZONES_UPDATED'
    and (private.is_tenant_member(p_tenant_id) or private.is_platform_admin())
  order by l.created_at desc
  limit 1;
$$;

revoke all on function public.own_delivery_platform_adjustment(uuid) from public, anon;
grant execute on function public.own_delivery_platform_adjustment(uuid) to authenticated, service_role;

-- Confirmação do pedido: mesma assinatura; acrescenta `shippingZone`.
create or replace function public.get_order_confirmation(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_items jsonb;
begin
  select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if v_order.id is null then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'productName', oi.product_name,
    'productSlug', oi.product_slug,
    'quantity', oi.quantity,
    'unitPrice', oi.unit_price,
    'subtotal', oi.subtotal,
    'variantId', oi.variant_id,
    'variantSku', oi.variant_sku,
    'variantLabel', oi.variant_label,
    'variantOptions', oi.variant_options
  ) order by oi.created_at), '[]'::jsonb)
  into v_items
  from public.order_items oi
  where oi.order_id = p_order_id;

  return jsonb_build_object(
    'orderNumber', v_order.order_number,
    'status', v_order.status,
    'paymentStatus', v_order.payment_status,
    'orderSource', v_order.order_source,
    'requestedPaymentMethod', v_order.requested_payment_method,
    'cashChangeFor', v_order.cash_change_for,
    'customerName', v_order.customer_name,
    'shippingAddress', v_order.shipping_address,
    'shippingMethod', v_order.shipping_method,
    'shippingProvider', v_order.shipping_provider,
    'shippingEstimatedDays', v_order.shipping_estimated_days,
    'shippingZone', v_order.shipping_zone_name,
    'subtotal', v_order.subtotal,
    'shippingTotal', v_order.shipping_total,
    'discountTotal', v_order.discount_total,
    'total', v_order.total,
    'createdAt', v_order.created_at,
    'items', v_items
  );
end;
$$;
