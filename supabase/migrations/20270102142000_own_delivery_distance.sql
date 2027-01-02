-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- F-1d (JON-266, "Ordem F-1", opção A decidida pelo CEO): preço da entrega própria por DISTÂNCIA, só ENTRE CIDADES.
--
-- Por que só entre cidades: a fonte gratuita de coordenadas (BrasilAPI v2, `location.coordinates`, sem chave, cadastro nem cobrança)
-- devolve a coordenada da CIDADE, não a do CEP nem a do endereço (medido: CEPs diferentes da mesma cidade voltam com o mesmo ponto).
-- Dentro da cidade da loja continua valendo a zona por CEP/bairro da F-1a; não há preço por km dentro da mesma cidade.
--
-- Depende de supabase/migrations/20270102140000_own_delivery_zones.sql (aplicar ANTES). Independe do agendamento (F-1b): `apply_shipping_to_order` não muda,
-- ele já chama `public.own_delivery_quote`, que é o que este arquivo redefine.
--
-- O que este SQL faz:
--   1. `cep_lookup_cache` ganha `latitude`/`longitude` (da cidade do CEP; faixa do Brasil: lat −35..6, lng −75..−30).
--   2. `own_delivery_distance`: configuração da loja (preço base que inclui X km, R$ por km extra, raio máximo, fator de rota,
--      arredondamento R$ 1 / R$ 0,50 / nenhum, frete mínimo e máximo, prazo).
--   3. `own_delivery_distance_limits`: linha única da PLATAFORMA (raio máximo e faixa do fator de rota que o lojista não passa).
--   4. `private.own_delivery_distance_quote`: a conta (Haversine × fator de rota, arredondando para CIMA, depois mínimo/máximo) feita
--      no banco, a partir do CEP congelado no pedido e das coordenadas do cache — nunca de distância enviada pelo cliente.
--   5. `public.own_delivery_quote` (mesma assinatura): primeiro a zona explícita da loja (faixa de CEP/bairro); se nenhuma zona
--      atende e o destino é OUTRA cidade, com coordenadas conhecidas e dentro do raio, vale o preço por distância. Sem coordenada
--      (fonte não conhece o CEP, erro, timeout) ou fora do raio: cai na zona; sem zona, a modalidade não aparece. Nada é inventado.
--   6. `own_delivery_cep_lookup_needed` (mesma assinatura) e `own_delivery_origin_zip_needed`: dizem ao servidor quando consultar a fonte.
--   7. `save_own_delivery_distance(...)` e `save_own_delivery_distance_limits(...)`: ÚNICOS caminhos de escrita; lojista
--      (`settings.update`) e MASTER (motivo obrigatório) usam a MESMA função com a sessão de quem pede; auditoria sem dado de cliente.
--   8. Chave `own_delivery_distance` na matriz de planos (o MASTER liga e desliga por plano).
--
-- Fail-closed/compatível: sem este arquivo nada muda. Com ele aplicado, a loja SÓ usa preço por distância se ligar (ou o MASTER ligar)
-- e se o plano tiver a chave. Pedidos antigos ficam como estão.
-- Acesso: RLS ligada e forçada; leitura da configuração: membro da loja ou administrador da plataforma; escrita só pelas funções.
-- Idempotente de propósito (o e2e aplica num banco descartável, uma vez por perfil).
-- Para virar migration: copiar para supabase/migrations/ com a data da janela DEPOIS de own-delivery-zones, atualizar as contagens em
-- docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'own_delivery_distance', 'Entrega própria por distância entre cidades', 'Preço da entrega própria por distância para outras cidades (base + por km), com raio máximo, arredondamento, mínimo e máximo.', 'operations'
where not exists (select 1 from public.features where key = 'own_delivery_distance');

insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'own_delivery_distance'
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);

-- Coordenada da CIDADE do CEP (a fonte não dá a do endereço). Só o servidor escreve (service_role), como o resto do cache.
alter table public.cep_lookup_cache
  add column if not exists latitude numeric(9, 6),
  add column if not exists longitude numeric(9, 6);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cep_lookup_cache_coordinates_check' and conrelid = 'public.cep_lookup_cache'::regclass) then
    alter table public.cep_lookup_cache
      add constraint cep_lookup_cache_coordinates_check check (
        (latitude is null and longitude is null)
        or (latitude is not null and longitude is not null and latitude between -35 and 6 and longitude between -75 and -30)
      );
  end if;
end $$;

-- Configuração da loja.
create table if not exists public.own_delivery_distance (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  enabled boolean not null default false,
  base_km numeric(6, 2) not null default 5 check (base_km >= 0),
  base_price numeric(8, 2) not null default 0 check (base_price >= 0),
  per_km_price numeric(8, 2) not null default 0 check (per_km_price >= 0),
  max_radius_km numeric(6, 2) not null default 30 check (max_radius_km > 0),
  route_factor numeric(4, 2) not null default 1.30 check (route_factor >= 1),
  rounding smallint not null default 0 check (rounding in (0, 50, 100)),
  min_price numeric(8, 2) check (min_price is null or min_price >= 0),
  max_price numeric(8, 2) check (max_price is null or max_price >= 0),
  estimated_days integer check (estimated_days is null or estimated_days between 0 and 30),
  updated_at timestamptz not null default now(),
  check (min_price is null or max_price is null or min_price <= max_price),
  check (base_km <= max_radius_km)
);

alter table public.own_delivery_distance enable row level security;
alter table public.own_delivery_distance force row level security;

drop policy if exists "members read own_delivery_distance" on public.own_delivery_distance;
create policy "members read own_delivery_distance" on public.own_delivery_distance
  for select to authenticated
  using (private.is_tenant_member(tenant_id) or private.is_platform_admin());

revoke all on public.own_delivery_distance from public, anon, authenticated, service_role;
grant select on public.own_delivery_distance to authenticated;
grant select, insert, update, delete on public.own_delivery_distance to service_role;

-- Tetos da PLATAFORMA (linha única).
create table if not exists public.own_delivery_distance_limits (
  id boolean primary key default true check (id),
  max_radius_km integer not null default 50 check (max_radius_km between 1 and 300),
  min_route_factor numeric(4, 2) not null default 1.00 check (min_route_factor >= 1),
  max_route_factor numeric(4, 2) not null default 2.50 check (max_route_factor <= 5),
  default_route_factor numeric(4, 2) not null default 1.30,
  updated_at timestamptz not null default now(),
  check (min_route_factor <= default_route_factor and default_route_factor <= max_route_factor)
);

insert into public.own_delivery_distance_limits (id) values (true) on conflict (id) do nothing;

alter table public.own_delivery_distance_limits enable row level security;
alter table public.own_delivery_distance_limits force row level security;

drop policy if exists "authenticated read own_delivery_distance_limits" on public.own_delivery_distance_limits;
create policy "authenticated read own_delivery_distance_limits" on public.own_delivery_distance_limits
  for select to authenticated using (true);

revoke all on public.own_delivery_distance_limits from public, anon, authenticated, service_role;
grant select on public.own_delivery_distance_limits to authenticated;
grant select, update on public.own_delivery_distance_limits to service_role;

-- A loja pode usar preço por distância? (plano com a chave + assinatura ativa ou em teste.)
create or replace function public.own_delivery_distance_enabled(p_tenant_id uuid)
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
      where s.tenant_id = p_tenant_id and f.key = 'own_delivery_distance' and f.is_active
    );
$$;

revoke all on function public.own_delivery_distance_enabled(uuid) from public;
grant execute on function public.own_delivery_distance_enabled(uuid) to anon, authenticated, service_role;

-- A conta por distância. Status: `off` (desligado), `same_city` (mesma cidade da loja: vale a zona), `no_coordinates`, `out_of_radius`, `ok`.
-- Mesma decisão de `quoteInterCity` (features/shipping/distance-source.ts). Dinheiro em centavos inteiros; arredonda PARA CIMA ao degrau.
create or replace function private.own_delivery_distance_quote(p_tenant_id uuid, p_zip text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cfg public.own_delivery_distance;
  v_dest public.cep_lookup_cache;
  v_origin public.cep_lookup_cache;
  v_store_zip text;
  v_store_city text;
  v_store_state text;
  h double precision;
  straight double precision;
  route double precision;
  extra double precision;
  cents bigint;
begin
  if p_zip is null or p_zip !~ '^[0-9]{8}$' or not public.own_delivery_distance_enabled(p_tenant_id) then
    return jsonb_build_object('status', 'off');
  end if;
  select * into v_cfg from public.own_delivery_distance d where d.tenant_id = p_tenant_id;
  if v_cfg.tenant_id is null or not v_cfg.enabled then
    return jsonb_build_object('status', 'off');
  end if;

  select t.address_zip, t.address_city, t.address_state into v_store_zip, v_store_city, v_store_state from public.tenants t where t.id = p_tenant_id;
  select * into v_dest from public.cep_lookup_cache c where c.cep = p_zip;
  if v_dest.cep is null or btrim(coalesce(v_store_city, '')) = '' or btrim(coalesce(v_store_state, '')) = '' or btrim(v_dest.city) = '' then
    return jsonb_build_object('status', 'no_coordinates');
  end if;
  if private.own_delivery_norm(v_store_city) = private.own_delivery_norm(v_dest.city)
     and private.own_delivery_norm(v_store_state) = private.own_delivery_norm(v_dest.state) then
    return jsonb_build_object('status', 'same_city');
  end if;

  select * into v_origin from public.cep_lookup_cache c where c.cep = regexp_replace(coalesce(v_store_zip, ''), '\D', '', 'g');
  if v_origin.cep is null or v_origin.latitude is null or v_dest.latitude is null then
    return jsonb_build_object('status', 'no_coordinates');
  end if;

  h := power(sin(radians((v_dest.latitude - v_origin.latitude)::double precision) / 2), 2)
     + cos(radians(v_origin.latitude::double precision)) * cos(radians(v_dest.latitude::double precision))
       * power(sin(radians((v_dest.longitude - v_origin.longitude)::double precision) / 2), 2);
  straight := 2 * 6371.0088 * asin(least(1, sqrt(h)));
  route := straight * v_cfg.route_factor::double precision;
  if route > v_cfg.max_radius_km::double precision then
    return jsonb_build_object('status', 'out_of_radius', 'routeKm', route);
  end if;

  extra := greatest(0, route - v_cfg.base_km::double precision);
  -- floor(x + 0.5) = Math.round do TypeScript (o round do Postgres arredonda o meio para o par).
  cents := (v_cfg.base_price * 100)::bigint + floor(extra * ((v_cfg.per_km_price * 100)::bigint)::double precision + 0.5)::bigint;
  if v_cfg.rounding > 0 then
    cents := ceil(cents::numeric / v_cfg.rounding)::bigint * v_cfg.rounding;
  end if;
  if v_cfg.min_price is not null then cents := greatest(cents, (v_cfg.min_price * 100)::bigint); end if;
  if v_cfg.max_price is not null then cents := least(cents, (v_cfg.max_price * 100)::bigint); end if;

  return jsonb_build_object('status', 'ok', 'priceCents', cents, 'routeKm', route, 'straightKm', straight,
    'city', v_dest.city, 'state', upper(v_dest.state), 'estimatedDays', v_cfg.estimated_days);
end;
$$;

revoke all on function private.own_delivery_distance_quote(uuid, text) from public, anon, authenticated;
grant execute on function private.own_delivery_distance_quote(uuid, text) to service_role;

-- A conta única (redefine a da F-1a; mesma assinatura). Zona explícita primeiro; depois o preço por distância para OUTRA cidade.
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
  v_dist jsonb;
begin
  if not public.own_delivery_zones_enabled(p_tenant_id) then
    return jsonb_build_object('status', 'disabled');
  end if;
  if v_zip !~ '^[0-9]{8}$' then
    return jsonb_build_object('status', 'invalid_zip');
  end if;

  v_zone := private.own_delivery_zone_for(p_tenant_id, v_zip);
  if v_zone.id is null then
    v_dist := private.own_delivery_distance_quote(p_tenant_id, v_zip);
    if v_dist ->> 'status' = 'ok' then
      return jsonb_build_object(
        'status', 'ok',
        'source', 'distance',
        'zoneId', null,
        'zoneName', left((v_dist ->> 'city') || '/' || (v_dist ->> 'state'), 80),
        'price', ((v_dist ->> 'priceCents')::bigint)::numeric / 100,
        'estimatedDays', (v_dist ->> 'estimatedDays')::integer,
        'free', false,
        'missingForFree', null,
        'minOrder', null,
        'belowMinimum', false
      );
    end if;
    return jsonb_build_object('status', 'out_of_area');
  end if;

  v_free := v_zone.free_above is not null and round(v_sub * 100) >= round(v_zone.free_above * 100);
  return jsonb_build_object(
    'status', 'ok',
    'source', 'zone',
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

-- O servidor precisa consultar a fonte de CEP para ESTE destino? Só quando nenhuma zona atende e a loja usa bairro ou distância, e o cache
-- falta, passou de 90 dias, ou (com distância ligada) está sem coordenada há mais de 1 dia (tenta de novo no máximo uma vez por dia).
create or replace function public.own_delivery_cep_lookup_needed(p_tenant_id uuid, p_zip text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_zip ~ '^[0-9]{8}$'
    and public.own_delivery_zones_enabled(p_tenant_id)
    and (
      exists (select 1 from public.own_delivery_zones z where z.tenant_id = p_tenant_id and z.active and cardinality(z.neighborhoods) > 0)
      or exists (select 1 from public.own_delivery_distance d where d.tenant_id = p_tenant_id and d.enabled and public.own_delivery_distance_enabled(p_tenant_id))
    )
    and (select (private.own_delivery_zone_for(p_tenant_id, p_zip)).id) is null
    and not exists (
      select 1 from public.cep_lookup_cache c
      where c.cep = p_zip and c.fetched_at > now() - interval '90 days'
        and (
          c.latitude is not null or c.fetched_at > now() - interval '1 day'
          or not exists (select 1 from public.own_delivery_distance d where d.tenant_id = p_tenant_id and d.enabled)
        )
    );
$$;

revoke all on function public.own_delivery_cep_lookup_needed(uuid, text) from public, anon, authenticated;
grant execute on function public.own_delivery_cep_lookup_needed(uuid, text) to service_role;

-- A origem (CEP da loja) precisa entrar no cache? Devolve o CEP da loja quando o preço por distância está ligado e falta a coordenada.
create or replace function public.own_delivery_origin_zip_needed(p_tenant_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select z.zip
  from (select regexp_replace(coalesce(t.address_zip, ''), '\D', '', 'g') as zip from public.tenants t where t.id = p_tenant_id) z
  where z.zip ~ '^[0-9]{8}$'
    and public.own_delivery_distance_enabled(p_tenant_id)
    and exists (select 1 from public.own_delivery_distance d where d.tenant_id = p_tenant_id and d.enabled)
    and not exists (
      select 1 from public.cep_lookup_cache c
      where c.cep = z.zip and c.fetched_at > now() - interval '90 days' and (c.latitude is not null or c.fetched_at > now() - interval '1 day')
    );
$$;

revoke all on function public.own_delivery_origin_zip_needed(uuid) from public, anon, authenticated;
grant execute on function public.own_delivery_origin_zip_needed(uuid) to service_role;

-- Validação de uma configuração (mesmas regras de `validateDistanceConfig`, com os tetos da plataforma).
create or replace function private.own_delivery_distance_validate(p_cfg jsonb)
returns void
language plpgsql
stable
set search_path = ''
as $$
declare
  v_lim public.own_delivery_distance_limits;
  v_base_km numeric;
  v_base numeric;
  v_per numeric;
  v_radius numeric;
  v_factor numeric;
  v_round integer;
  v_min numeric;
  v_max numeric;
  v_days integer;
begin
  select * into v_lim from public.own_delivery_distance_limits where id;
  v_base_km := (p_cfg ->> 'baseKm')::numeric;
  v_base := (p_cfg ->> 'basePrice')::numeric;
  v_per := (p_cfg ->> 'perKmPrice')::numeric;
  v_radius := (p_cfg ->> 'maxRadiusKm')::numeric;
  v_factor := (p_cfg ->> 'routeFactor')::numeric;
  v_round := (p_cfg ->> 'rounding')::integer;
  v_min := (p_cfg ->> 'minPrice')::numeric;
  v_max := (p_cfg ->> 'maxPrice')::numeric;
  v_days := (p_cfg ->> 'estimatedDays')::integer;

  if v_base_km is null or v_base_km < 0 or v_base_km > 9999 then raise exception 'invalid distance: base km' using errcode = 'P0001'; end if;
  if v_base is null or v_base < 0 or v_base > 99999.99 or v_base <> round(v_base, 2) then raise exception 'invalid distance: base price' using errcode = 'P0001'; end if;
  if v_per is null or v_per < 0 or v_per > 99999.99 or v_per <> round(v_per, 2) then raise exception 'invalid distance: per km' using errcode = 'P0001'; end if;
  if v_radius is null or v_radius <= 0 then raise exception 'invalid distance: radius' using errcode = 'P0001'; end if;
  if v_radius > v_lim.max_radius_km then raise exception 'invalid distance: radius above limit' using errcode = 'P0001'; end if;
  if v_factor is null or v_factor < v_lim.min_route_factor or v_factor > v_lim.max_route_factor then raise exception 'invalid distance: route factor' using errcode = 'P0001'; end if;
  if v_round is null or v_round not in (0, 50, 100) then raise exception 'invalid distance: rounding' using errcode = 'P0001'; end if;
  if v_min is not null and (v_min < 0 or v_min > 99999.99 or v_min <> round(v_min, 2)) then raise exception 'invalid distance: min price' using errcode = 'P0001'; end if;
  if v_max is not null and (v_max < 0 or v_max > 99999.99 or v_max <> round(v_max, 2)) then raise exception 'invalid distance: max price' using errcode = 'P0001'; end if;
  if v_min is not null and v_max is not null and v_min > v_max then raise exception 'invalid distance: min above max' using errcode = 'P0001'; end if;
  if v_base_km > v_radius then raise exception 'invalid distance: base km above radius' using errcode = 'P0001'; end if;
  if v_days is not null and v_days not between 0 and 30 then raise exception 'invalid distance: days' using errcode = 'P0001'; end if;
end;
$$;

revoke all on function private.own_delivery_distance_validate(jsonb) from public, anon, authenticated;
grant execute on function private.own_delivery_distance_validate(jsonb) to service_role;

-- ÚNICO caminho de escrita da configuração da loja (lojista com `settings.update`, ou MASTER com motivo).
create or replace function public.save_own_delivery_distance(p_tenant_id uuid, p_config jsonb, p_reason text default null)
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
  v_enabled boolean;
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
  if not public.own_delivery_distance_enabled(p_tenant_id) then
    raise exception 'feature disabled' using errcode = 'P0001';
  end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then
    raise exception 'invalid distance: shape' using errcode = 'P0001';
  end if;

  v_enabled := coalesce((p_config ->> 'enabled')::boolean, false);
  perform private.own_delivery_distance_validate(p_config);
  if v_enabled and not exists (
    select 1 from public.tenants t
    where t.id = p_tenant_id and regexp_replace(coalesce(t.address_zip, ''), '\D', '', 'g') ~ '^[0-9]{8}$'
      and btrim(coalesce(t.address_city, '')) <> '' and btrim(coalesce(t.address_state, '')) <> ''
  ) then
    raise exception 'store address required' using errcode = 'P0001';
  end if;

  select jsonb_build_object('enabled', d.enabled, 'baseKm', d.base_km, 'basePrice', d.base_price, 'perKmPrice', d.per_km_price, 'maxRadiusKm', d.max_radius_km,
    'routeFactor', d.route_factor, 'rounding', d.rounding, 'minPrice', d.min_price, 'maxPrice', d.max_price, 'estimatedDays', d.estimated_days)
  into v_before from public.own_delivery_distance d where d.tenant_id = p_tenant_id;

  insert into public.own_delivery_distance (tenant_id, enabled, base_km, base_price, per_km_price, max_radius_km, route_factor, rounding, min_price, max_price, estimated_days, updated_at)
  values (p_tenant_id, v_enabled, (p_config ->> 'baseKm')::numeric, (p_config ->> 'basePrice')::numeric, (p_config ->> 'perKmPrice')::numeric,
    (p_config ->> 'maxRadiusKm')::numeric, (p_config ->> 'routeFactor')::numeric, (p_config ->> 'rounding')::smallint,
    (p_config ->> 'minPrice')::numeric, (p_config ->> 'maxPrice')::numeric, (p_config ->> 'estimatedDays')::integer, now())
  on conflict (tenant_id) do update
    set enabled = excluded.enabled, base_km = excluded.base_km, base_price = excluded.base_price, per_km_price = excluded.per_km_price,
        max_radius_km = excluded.max_radius_km, route_factor = excluded.route_factor, rounding = excluded.rounding,
        min_price = excluded.min_price, max_price = excluded.max_price, estimated_days = excluded.estimated_days, updated_at = now();

  select jsonb_build_object('enabled', d.enabled, 'baseKm', d.base_km, 'basePrice', d.base_price, 'perKmPrice', d.per_km_price, 'maxRadiusKm', d.max_radius_km,
    'routeFactor', d.route_factor, 'rounding', d.rounding, 'minPrice', d.min_price, 'maxPrice', d.max_price, 'estimatedDays', d.estimated_days)
  into v_after from public.own_delivery_distance d where d.tenant_id = p_tenant_id;

  if v_before is distinct from v_after then
    perform private.log_audit(p_tenant_id, 'OWN_DELIVERY_DISTANCE_UPDATED', 'tenant', p_tenant_id::text, v_before, v_after, v_reason, '{}'::jsonb);
  end if;

  return jsonb_build_object('config', v_after, 'byMaster', v_is_master and not v_is_member);
end;
$$;

revoke all on function public.save_own_delivery_distance(uuid, jsonb, text) from public, anon;
grant execute on function public.save_own_delivery_distance(uuid, jsonb, text) to authenticated, service_role;

-- "Ajustado pela plataforma em <data>".
create or replace function public.own_delivery_distance_adjustment(p_tenant_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case when l.actor_type = 'master' then l.created_at end
  from public.audit_logs l
  where l.tenant_id = p_tenant_id and l.action = 'OWN_DELIVERY_DISTANCE_UPDATED'
    and (private.is_tenant_member(p_tenant_id) or private.is_platform_admin())
  order by l.created_at desc
  limit 1;
$$;

revoke all on function public.own_delivery_distance_adjustment(uuid) from public, anon;
grant execute on function public.own_delivery_distance_adjustment(uuid) to authenticated, service_role;

-- Tetos da plataforma: SÓ o MASTER grava, motivo obrigatório, auditoria sem loja.
-- `p_values`: {maxRadiusKm, minRouteFactor, maxRouteFactor, defaultRouteFactor}
create or replace function public.save_own_delivery_distance_limits(p_values jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_before jsonb;
  v_after jsonb;
  v_radius integer;
  v_min numeric;
  v_max numeric;
  v_def numeric;
begin
  if v_uid is null or not exists (select 1 from public.platform_admins pa where pa.user_id = v_uid and pa.role = 'MASTER') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if v_reason is null or char_length(v_reason) < 5 then
    raise exception 'reason required' using errcode = 'P0001';
  end if;
  if p_values is null or jsonb_typeof(p_values) <> 'object' then
    raise exception 'invalid limits' using errcode = 'P0001';
  end if;

  v_radius := (p_values ->> 'maxRadiusKm')::integer;
  v_min := (p_values ->> 'minRouteFactor')::numeric;
  v_max := (p_values ->> 'maxRouteFactor')::numeric;
  v_def := (p_values ->> 'defaultRouteFactor')::numeric;
  if v_radius is null or v_radius not between 1 and 300 or v_min is null or v_min < 1 or v_max is null or v_max > 5
     or v_def is null or v_min > v_def or v_def > v_max or v_min <> round(v_min, 2) or v_max <> round(v_max, 2) or v_def <> round(v_def, 2) then
    raise exception 'invalid limits' using errcode = 'P0001';
  end if;

  select jsonb_build_object('maxRadiusKm', max_radius_km, 'minRouteFactor', min_route_factor, 'maxRouteFactor', max_route_factor, 'defaultRouteFactor', default_route_factor)
  into v_before from public.own_delivery_distance_limits where id;

  update public.own_delivery_distance_limits
  set max_radius_km = v_radius, min_route_factor = v_min, max_route_factor = v_max, default_route_factor = v_def, updated_at = now()
  where id;

  v_after := jsonb_build_object('maxRadiusKm', v_radius, 'minRouteFactor', v_min, 'maxRouteFactor', v_max, 'defaultRouteFactor', v_def);
  if v_before is distinct from v_after then
    perform private.log_audit(null, 'OWN_DELIVERY_DISTANCE_LIMITS_UPDATED', 'platform', 'own_delivery_distance_limits', v_before, v_after, v_reason, '{}'::jsonb);
  end if;
  return v_after;
end;
$$;

revoke all on function public.save_own_delivery_distance_limits(jsonb, text) from public, anon;
grant execute on function public.save_own_delivery_distance_limits(jsonb, text) to authenticated, service_role;
