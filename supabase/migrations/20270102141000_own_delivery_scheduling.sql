-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- F-1b (JON-266, "Ordem F-1"): agendamento da entrega própria — o cliente escolhe o DIA e a FAIXA DE HORÁRIO no checkout.
-- DEPENDE de own-delivery-zones.sql (F-1a) aplicado ANTES: redefine `apply_shipping_to_order` e `get_order_confirmation` a partir
-- da versão da F-1a, com os acréscimos abaixo. Aplicar na ordem da lista `E2E_SQL_DRAFTS`.
--
-- O que este SQL faz:
--   1. `own_delivery_schedule`: uma linha por loja (ligado?, antecedência mínima, até quantos dias à frente, dias da semana,
--      faixas de horário com limite de pedidos por faixa e por dia). Sem linha = a loja não agenda.
--   2. `own_delivery_platform_limits`: linha única da PLATAFORMA — tetos que o lojista não passa (dias à frente, faixas, pedidos por
--      faixa, antecedência) e os padrões para loja nova (antecedência, dias, dias da semana, faixas sugeridas). Só o MASTER escreve.
--   3. `orders.delivery_date/delivery_slot_id/delivery_slot_start/delivery_slot_end`: o que o cliente escolheu, gravado com o
--      horário que valia (editar a faixa depois não muda pedido já feito).
--   4. `apply_shipping_to_order` (mesma assinatura): com a loja agendando, a entrega própria EXIGE dia e faixa (vêm no endereço
--      congelado do pedido: `scheduledDate`, `scheduledSlot`), confere dia da semana, janela, antecedência, horário passado e
--      LOTAÇÃO (com trava por loja+dia+faixa), grava nas colunas e tira as duas chaves do endereço. É o portão final, dentro de
--      `checkout_cart_secure_v2`: vale com o formulário adulterado ou chamando o servidor direto.
--   5. `own_delivery_schedule_public(tenant, de, até)`: o que a vitrine precisa (faixas sem o limite exato + quais faixas já lotaram).
--   6. `save_own_delivery_schedule(...)`: ÚNICO caminho de escrita da loja; lojista (`settings.update`) e MASTER (motivo
--      obrigatório) usam a MESMA função, com a sessão de quem pede; auditoria antes/depois sem dado de cliente.
--   7. `save_own_delivery_platform_limits(...)`: só MASTER, motivo obrigatório, auditoria (sem loja).
--   8. Chave `own_delivery_scheduling` na matriz de planos; `get_order_confirmation` devolve `deliverySchedule`.
--
-- Fail-closed/compatível: sem este arquivo nada muda (a loja não agenda). Com ele aplicado, a loja SÓ agenda se ligar no painel
-- (ou o MASTER ligar); pedidos antigos ficam sem dia/faixa. Baixar um teto da plataforma não altera lojas já configuradas: vale
-- na próxima gravação de cada loja.
--
-- Acesso: RLS ligada e forçada; leitura da configuração da loja: membro ou administrador da plataforma; escrita só pelas funções.
-- Idempotente de propósito (o e2e aplica num banco descartável, uma vez por perfil).
-- Para virar migration: copiar para supabase/migrations/ com a data da janela DEPOIS de own-delivery-zones, atualizar as contagens
-- em docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'own_delivery_scheduling', 'Agendamento da entrega própria', 'O cliente escolhe o dia e a faixa de horário da entrega própria no checkout, com limite de pedidos por faixa.', 'operations'
where not exists (select 1 from public.features where key = 'own_delivery_scheduling');

insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'own_delivery_scheduling'
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);

alter table public.orders
  add column if not exists delivery_date date,
  add column if not exists delivery_slot_id text check (delivery_slot_id is null or char_length(delivery_slot_id) <= 24),
  add column if not exists delivery_slot_start time,
  add column if not exists delivery_slot_end time;

create index if not exists orders_delivery_slot_idx on public.orders (tenant_id, delivery_date, delivery_slot_id) where delivery_date is not null;

-- Configuração da loja.
create table if not exists public.own_delivery_schedule (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  enabled boolean not null default false,
  lead_hours integer not null default 2 check (lead_hours between 0 and 168),
  max_days_ahead integer not null default 7 check (max_days_ahead between 1 and 90),
  weekdays integer[] not null default '{1,2,3,4,5,6}',
  slots jsonb not null default '[]'::jsonb check (jsonb_typeof(slots) = 'array'),
  updated_at timestamptz not null default now()
);

alter table public.own_delivery_schedule enable row level security;
alter table public.own_delivery_schedule force row level security;

drop policy if exists "members read own_delivery_schedule" on public.own_delivery_schedule;
create policy "members read own_delivery_schedule" on public.own_delivery_schedule
  for select to authenticated
  using (private.is_tenant_member(tenant_id) or private.is_platform_admin());

revoke all on public.own_delivery_schedule from public, anon, authenticated, service_role;
grant select on public.own_delivery_schedule to authenticated;
grant select, insert, update, delete on public.own_delivery_schedule to service_role;

-- Tetos e padrões da PLATAFORMA (linha única).
create table if not exists public.own_delivery_platform_limits (
  id boolean primary key default true check (id),
  max_days_ahead integer not null default 30 check (max_days_ahead between 1 and 90),
  max_slots integer not null default 8 check (max_slots between 1 and 12),
  max_capacity integer not null default 200 check (max_capacity between 1 and 1000),
  max_lead_hours integer not null default 72 check (max_lead_hours between 0 and 168),
  default_lead_hours integer not null default 2,
  default_max_days_ahead integer not null default 7,
  default_weekdays integer[] not null default '{1,2,3,4,5,6}',
  suggested_slots jsonb not null default '[{"start":"09:00","end":"12:00"},{"start":"13:00","end":"18:00"}]'::jsonb,
  updated_at timestamptz not null default now()
);

insert into public.own_delivery_platform_limits (id) values (true) on conflict (id) do nothing;

alter table public.own_delivery_platform_limits enable row level security;
alter table public.own_delivery_platform_limits force row level security;

drop policy if exists "authenticated read own_delivery_platform_limits" on public.own_delivery_platform_limits;
create policy "authenticated read own_delivery_platform_limits" on public.own_delivery_platform_limits
  for select to authenticated using (true);

revoke all on public.own_delivery_platform_limits from public, anon, authenticated, service_role;
grant select on public.own_delivery_platform_limits to authenticated;
grant select on public.own_delivery_platform_limits to service_role;

-- A loja pode agendar? (plano com a chave + assinatura ativa ou em teste).
create or replace function public.own_delivery_scheduling_enabled(p_tenant_id uuid)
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
      where s.tenant_id = p_tenant_id and f.key = 'own_delivery_scheduling' and f.is_active
    );
$$;

revoke all on function public.own_delivery_scheduling_enabled(uuid) from public;
grant execute on function public.own_delivery_scheduling_enabled(uuid) to anon, authenticated, service_role;

-- A loja agenda AGORA? (chave do plano + ligado na configuração).
create or replace function private.own_delivery_schedule_on(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.own_delivery_scheduling_enabled(p_tenant_id)
    and coalesce((select s.enabled from public.own_delivery_schedule s where s.tenant_id = p_tenant_id), false);
$$;

revoke all on function private.own_delivery_schedule_on(uuid) from public, anon, authenticated;
grant execute on function private.own_delivery_schedule_on(uuid) to service_role;

-- Confere a escolha do cliente (mesma conta de features/shipping/delivery-schedule.ts). Devolve a faixa ({id,start,end}) ou levanta
-- um erro com o motivo. Trava por loja+dia+faixa para a contagem de lotação não furar com dois pedidos ao mesmo tempo.
create or replace function private.own_delivery_schedule_check(p_tenant_id uuid, p_date text, p_slot_id text, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg public.own_delivery_schedule;
  v_date date;
  v_today date;
  v_minutes integer;
  v_offset integer;
  v_slot jsonb;
  v_start integer;
  v_end integer;
  v_taken integer;
  v_now timestamp := now() at time zone 'America/Sao_Paulo';
begin
  select * into v_cfg from public.own_delivery_schedule s where s.tenant_id = p_tenant_id;
  if v_cfg.tenant_id is null or not v_cfg.enabled then
    raise exception 'delivery schedule not enabled' using errcode = 'P0002';
  end if;
  if p_date !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'delivery schedule bad date' using errcode = 'P0002';
  end if;
  begin
    v_date := p_date::date;
  exception when others then
    raise exception 'delivery schedule bad date' using errcode = 'P0002';
  end;
  if to_char(v_date, 'YYYY-MM-DD') <> p_date then
    raise exception 'delivery schedule bad date' using errcode = 'P0002';
  end if;

  v_today := v_now::date;
  v_minutes := extract(hour from v_now)::integer * 60 + extract(minute from v_now)::integer;
  v_offset := v_date - v_today;
  if v_offset < 0 or v_offset > v_cfg.max_days_ahead then
    raise exception 'delivery schedule out of window' using errcode = 'P0002';
  end if;
  if not (extract(dow from v_date)::integer = any (v_cfg.weekdays)) then
    raise exception 'delivery schedule day not served' using errcode = 'P0002';
  end if;

  select s into v_slot from jsonb_array_elements(v_cfg.slots) s where s ->> 'id' = p_slot_id limit 1;
  if v_slot is null then
    raise exception 'delivery schedule slot unknown' using errcode = 'P0002';
  end if;
  v_start := v_offset * 1440 + split_part(v_slot ->> 'start', ':', 1)::integer * 60 + split_part(v_slot ->> 'start', ':', 2)::integer;
  v_end := v_offset * 1440 + split_part(v_slot ->> 'end', ':', 1)::integer * 60 + split_part(v_slot ->> 'end', ':', 2)::integer;
  if v_end <= v_minutes then
    raise exception 'delivery schedule slot past' using errcode = 'P0002';
  end if;
  if v_start < v_minutes + v_cfg.lead_hours * 60 then
    raise exception 'delivery schedule slot too soon' using errcode = 'P0002';
  end if;

  if nullif(v_slot ->> 'capacity', '') is not null then
    perform pg_advisory_xact_lock(hashtextextended('ods:' || p_tenant_id::text || ':' || p_date || ':' || p_slot_id, 0));
    select count(*) into v_taken
    from public.orders o
    where o.tenant_id = p_tenant_id and o.delivery_date = v_date and o.delivery_slot_id = p_slot_id
      and o.status <> 'CANCELLED' and o.id <> p_order_id;
    if v_taken >= (v_slot ->> 'capacity')::integer then
      raise exception 'delivery schedule slot full' using errcode = 'P0002';
    end if;
  end if;

  return jsonb_build_object('id', v_slot ->> 'id', 'start', v_slot ->> 'start', 'end', v_slot ->> 'end');
end;
$$;

revoke all on function private.own_delivery_schedule_check(uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function private.own_delivery_schedule_check(uuid, text, text, uuid) to service_role;

-- O que a vitrine precisa para montar o seletor: as faixas (SEM o limite exato) e quais dia+faixa já lotaram.
create or replace function public.own_delivery_schedule_public(p_tenant_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cfg public.own_delivery_schedule;
  v_full jsonb;
begin
  if not private.own_delivery_schedule_on(p_tenant_id) then
    return jsonb_build_object('enabled', false);
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then
    return jsonb_build_object('enabled', false);
  end if;
  select * into v_cfg from public.own_delivery_schedule s where s.tenant_id = p_tenant_id;

  select coalesce(jsonb_agg(to_char(c.delivery_date, 'YYYY-MM-DD') || '|' || c.delivery_slot_id), '[]'::jsonb)
  into v_full
  from (
    select o.delivery_date, o.delivery_slot_id, count(*) as n
    from public.orders o
    where o.tenant_id = p_tenant_id and o.delivery_date between p_from and p_to and o.status <> 'CANCELLED'
    group by o.delivery_date, o.delivery_slot_id
  ) c
  join lateral (select s ->> 'capacity' as capacity from jsonb_array_elements(v_cfg.slots) s where s ->> 'id' = c.delivery_slot_id limit 1) cap on true
  where cap.capacity is not null and c.n >= cap.capacity::integer;

  return jsonb_build_object(
    'enabled', true,
    'leadHours', v_cfg.lead_hours,
    'maxDaysAhead', v_cfg.max_days_ahead,
    'weekdays', to_jsonb(v_cfg.weekdays),
    'slots', (select coalesce(jsonb_agg(jsonb_build_object('id', s ->> 'id', 'start', s ->> 'start', 'end', s ->> 'end')), '[]'::jsonb) from jsonb_array_elements(v_cfg.slots) s),
    'full', v_full
  );
end;
$$;

revoke all on function public.own_delivery_schedule_public(uuid, date, date) from public;
grant execute on function public.own_delivery_schedule_public(uuid, date, date) to anon, authenticated, service_role;

-- Valida a configuração contra os tetos da plataforma; levanta 'invalid schedule: <motivo>'.
create or replace function private.own_delivery_schedule_validate(p_lead integer, p_days integer, p_weekdays integer[], p_slots jsonb)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lim public.own_delivery_platform_limits;
  v_a jsonb;
  v_b jsonb;
  v_ids text[] := '{}';
  v_id text;
  v_count integer;
begin
  select * into v_lim from public.own_delivery_platform_limits where id;
  if p_lead is null or p_lead < 0 or p_lead > v_lim.max_lead_hours then
    raise exception 'invalid schedule: lead' using errcode = 'P0001';
  end if;
  if p_days is null or p_days < 1 or p_days > v_lim.max_days_ahead then
    raise exception 'invalid schedule: days ahead' using errcode = 'P0001';
  end if;
  if p_weekdays is null or cardinality(p_weekdays) = 0 or exists (select 1 from unnest(p_weekdays) d where d < 0 or d > 6)
     or (select count(distinct d) from unnest(p_weekdays) d) <> cardinality(p_weekdays) then
    raise exception 'invalid schedule: weekdays' using errcode = 'P0001';
  end if;
  if p_slots is null or jsonb_typeof(p_slots) <> 'array' then
    raise exception 'invalid schedule: slots' using errcode = 'P0001';
  end if;
  v_count := jsonb_array_length(p_slots);
  if v_count < 1 or v_count > v_lim.max_slots then
    raise exception 'invalid schedule: slot count' using errcode = 'P0001';
  end if;
  for v_a in select * from jsonb_array_elements(p_slots) loop
    v_id := v_a ->> 'id';
    if v_id is null or v_id !~ '^[a-z0-9][a-z0-9-]{0,23}$' or v_id = any (v_ids) then
      raise exception 'invalid schedule: slot id' using errcode = 'P0001';
    end if;
    v_ids := v_ids || v_id;
    if coalesce(v_a ->> 'start', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or coalesce(v_a ->> 'end', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
       or (v_a ->> 'start') >= (v_a ->> 'end') then
      raise exception 'invalid schedule: slot time' using errcode = 'P0001';
    end if;
    if nullif(v_a ->> 'capacity', '') is not null and (
         coalesce(v_a ->> 'capacity', '') !~ '^\d{1,4}$' or (v_a ->> 'capacity')::integer < 1 or (v_a ->> 'capacity')::integer > v_lim.max_capacity) then
      raise exception 'invalid schedule: capacity' using errcode = 'P0001';
    end if;
  end loop;
  for v_a in select * from jsonb_array_elements(p_slots) loop
    for v_b in select * from jsonb_array_elements(p_slots) loop
      if (v_a ->> 'id') < (v_b ->> 'id') and (v_a ->> 'start') < (v_b ->> 'end') and (v_b ->> 'start') < (v_a ->> 'end') then
        raise exception 'invalid schedule: slots overlap' using errcode = 'P0001';
      end if;
    end loop;
  end loop;
end;
$$;

revoke all on function private.own_delivery_schedule_validate(integer, integer, integer[], jsonb) from public, anon, authenticated;
grant execute on function private.own_delivery_schedule_validate(integer, integer, integer[], jsonb) to service_role;

-- Grava a configuração da loja. Lojista (settings.update) ou MASTER (motivo obrigatório). `p_config`:
-- {enabled, leadHours, maxDaysAhead, weekdays:[0-6], slots:[{id,start,end,capacity|null}]}
create or replace function public.save_own_delivery_schedule(p_tenant_id uuid, p_config jsonb, p_reason text default null)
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
  v_lead integer;
  v_days integer;
  v_weekdays integer[];
  v_slots jsonb;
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
  if not public.own_delivery_scheduling_enabled(p_tenant_id) then
    raise exception 'feature disabled' using errcode = 'P0001';
  end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then
    raise exception 'invalid schedule: shape' using errcode = 'P0001';
  end if;

  v_enabled := coalesce((p_config ->> 'enabled')::boolean, false);
  v_lead := (p_config ->> 'leadHours')::integer;
  v_days := (p_config ->> 'maxDaysAhead')::integer;
  select coalesce(array_agg(d::integer order by d::integer), '{}') into v_weekdays from jsonb_array_elements_text(coalesce(p_config -> 'weekdays', '[]'::jsonb)) d;
  v_slots := coalesce(p_config -> 'slots', '[]'::jsonb);
  perform private.own_delivery_schedule_validate(v_lead, v_days, v_weekdays, v_slots);

  select jsonb_build_object('enabled', s.enabled, 'leadHours', s.lead_hours, 'maxDaysAhead', s.max_days_ahead, 'weekdays', to_jsonb(s.weekdays), 'slots', s.slots)
  into v_before from public.own_delivery_schedule s where s.tenant_id = p_tenant_id;

  insert into public.own_delivery_schedule (tenant_id, enabled, lead_hours, max_days_ahead, weekdays, slots, updated_at)
  values (p_tenant_id, v_enabled, v_lead, v_days, v_weekdays, v_slots, now())
  on conflict (tenant_id) do update
    set enabled = excluded.enabled, lead_hours = excluded.lead_hours, max_days_ahead = excluded.max_days_ahead,
        weekdays = excluded.weekdays, slots = excluded.slots, updated_at = now();

  v_after := jsonb_build_object('enabled', v_enabled, 'leadHours', v_lead, 'maxDaysAhead', v_days, 'weekdays', to_jsonb(v_weekdays), 'slots', v_slots);

  if v_before is distinct from v_after then
    perform private.log_audit(p_tenant_id, 'OWN_DELIVERY_SCHEDULE_UPDATED', 'tenant', p_tenant_id::text, v_before, v_after, v_reason, '{}'::jsonb);
  end if;

  return jsonb_build_object('config', v_after, 'byMaster', v_is_master and not v_is_member);
end;
$$;

revoke all on function public.save_own_delivery_schedule(uuid, jsonb, text) from public, anon;
grant execute on function public.save_own_delivery_schedule(uuid, jsonb, text) to authenticated, service_role;

-- "Ajustado pela plataforma em <data>": a última gravação do agendamento feita pelo MASTER, se nenhuma do lojista veio depois.
create or replace function public.own_delivery_schedule_adjustment(p_tenant_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select case when l.actor_type = 'master' then l.created_at end
  from public.audit_logs l
  where l.tenant_id = p_tenant_id and l.action = 'OWN_DELIVERY_SCHEDULE_UPDATED'
    and (private.is_tenant_member(p_tenant_id) or private.is_platform_admin())
  order by l.created_at desc
  limit 1;
$$;

revoke all on function public.own_delivery_schedule_adjustment(uuid) from public, anon;
grant execute on function public.own_delivery_schedule_adjustment(uuid) to authenticated, service_role;

-- Tetos e padrões da plataforma: SÓ o MASTER grava, motivo obrigatório, auditoria sem loja.
-- `p_values`: {maxDaysAhead, maxSlots, maxCapacity, maxLeadHours, defaultLeadHours, defaultMaxDaysAhead, defaultWeekdays, suggestedSlots:[{start,end}]}
create or replace function public.save_own_delivery_platform_limits(p_values jsonb, p_reason text)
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
  v_max_days integer;
  v_max_slots integer;
  v_max_cap integer;
  v_max_lead integer;
  v_def_lead integer;
  v_def_days integer;
  v_def_weekdays integer[];
  v_slots jsonb;
  v_slot jsonb;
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

  v_max_days := (p_values ->> 'maxDaysAhead')::integer;
  v_max_slots := (p_values ->> 'maxSlots')::integer;
  v_max_cap := (p_values ->> 'maxCapacity')::integer;
  v_max_lead := (p_values ->> 'maxLeadHours')::integer;
  v_def_lead := (p_values ->> 'defaultLeadHours')::integer;
  v_def_days := (p_values ->> 'defaultMaxDaysAhead')::integer;
  select coalesce(array_agg(d::integer order by d::integer), '{}') into v_def_weekdays from jsonb_array_elements_text(coalesce(p_values -> 'defaultWeekdays', '[]'::jsonb)) d;
  v_slots := coalesce(p_values -> 'suggestedSlots', '[]'::jsonb);

  if v_max_days is null or v_max_days not between 1 and 90 or v_max_slots is null or v_max_slots not between 1 and 12
     or v_max_cap is null or v_max_cap not between 1 and 1000 or v_max_lead is null or v_max_lead not between 0 and 168
     or v_def_lead is null or v_def_lead not between 0 and v_max_lead or v_def_days is null or v_def_days not between 1 and v_max_days
     or cardinality(v_def_weekdays) = 0 or exists (select 1 from unnest(v_def_weekdays) d where d < 0 or d > 6)
     or (select count(distinct d) from unnest(v_def_weekdays) d) <> cardinality(v_def_weekdays)
     or jsonb_typeof(v_slots) <> 'array' or jsonb_array_length(v_slots) > v_max_slots then
    raise exception 'invalid limits' using errcode = 'P0001';
  end if;
  for v_slot in select * from jsonb_array_elements(v_slots) loop
    if coalesce(v_slot ->> 'start', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or coalesce(v_slot ->> 'end', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
       or (v_slot ->> 'start') >= (v_slot ->> 'end') then
      raise exception 'invalid limits' using errcode = 'P0001';
    end if;
  end loop;

  select jsonb_build_object('maxDaysAhead', max_days_ahead, 'maxSlots', max_slots, 'maxCapacity', max_capacity, 'maxLeadHours', max_lead_hours,
    'defaultLeadHours', default_lead_hours, 'defaultMaxDaysAhead', default_max_days_ahead, 'defaultWeekdays', to_jsonb(default_weekdays), 'suggestedSlots', suggested_slots)
  into v_before from public.own_delivery_platform_limits where id;

  update public.own_delivery_platform_limits
  set max_days_ahead = v_max_days, max_slots = v_max_slots, max_capacity = v_max_cap, max_lead_hours = v_max_lead,
      default_lead_hours = v_def_lead, default_max_days_ahead = v_def_days, default_weekdays = v_def_weekdays,
      suggested_slots = v_slots, updated_at = now()
  where id;

  v_after := jsonb_build_object('maxDaysAhead', v_max_days, 'maxSlots', v_max_slots, 'maxCapacity', v_max_cap, 'maxLeadHours', v_max_lead,
    'defaultLeadHours', v_def_lead, 'defaultMaxDaysAhead', v_def_days, 'defaultWeekdays', to_jsonb(v_def_weekdays), 'suggestedSlots', v_slots);

  if v_before is distinct from v_after then
    perform private.log_audit(null, 'OWN_DELIVERY_PLATFORM_LIMITS_UPDATED', 'platform', 'own_delivery_platform_limits', v_before, v_after, v_reason, '{}'::jsonb);
  end if;
  return v_after;
end;
$$;

revoke all on function public.save_own_delivery_platform_limits(jsonb, text) from public, anon;
grant execute on function public.save_own_delivery_platform_limits(jsonb, text) to authenticated, service_role;

-- Portão final do frete (F-1a + agendamento da F-1b). Mesma assinatura.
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
  v_sched_date text;
  v_sched_slot text;
  v_slot jsonb;
  v_address jsonb;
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

    -- F-1b: dia e faixa escolhidos vêm DENTRO do endereço congelado no pedido e são conferidos aqui, no portão final.
    if private.own_delivery_schedule_on(p_tenant_id) then
      -- Reaplicar num pedido já agendado (repetição do checkout): vale a escolha já gravada, pois as chaves saíram do endereço.
      v_sched_date := coalesce(nullif(btrim(coalesce(v_order.shipping_address ->> 'scheduledDate', '')), ''), to_char(v_order.delivery_date, 'YYYY-MM-DD'));
      v_sched_slot := coalesce(nullif(btrim(coalesce(v_order.shipping_address ->> 'scheduledSlot', '')), ''), v_order.delivery_slot_id);
      if v_sched_date is null or v_sched_slot is null then
        raise exception 'delivery schedule required' using errcode = 'P0002';
      end if;
      v_slot := private.own_delivery_schedule_check(p_tenant_id, v_sched_date, v_sched_slot, p_order_id);
    end if;
  end if;

  if abs(v_price - p_expected_price) > 0.01 then
    raise exception 'shipping price has changed' using errcode = 'P0002';
  end if;

  -- As chaves do agendamento nunca ficam no endereço (nem para retirada, frete fixo ou quando a loja não agenda).
  v_address := case when v_method.type = 'pickup' then null else v_order.shipping_address - 'scheduledDate' - 'scheduledSlot' end;

  update public.orders
  set shipping_total = v_price,
      shipping_method = v_method.name,
      shipping_provider = v_method.type,
      shipping_estimated_days = v_days,
      shipping_reference = v_method.id::text,
      shipping_zone_id = v_zone_id,
      shipping_zone_name = v_zone_name,
      shipping_address = v_address,
      delivery_date = case when v_slot is null then null else (v_sched_date)::date end,
      delivery_slot_id = v_slot ->> 'id',
      delivery_slot_start = (v_slot ->> 'start')::time,
      delivery_slot_end = (v_slot ->> 'end')::time,
      total = v_order.subtotal + v_price - v_order.discount_total
  where id = p_order_id and tenant_id = p_tenant_id;
end;
$function$;

-- Confirmação do pedido (F-1a + `deliverySchedule`). Mesma assinatura.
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
    'deliverySchedule', case when v_order.delivery_date is null then null else jsonb_build_object(
      'date', v_order.delivery_date, 'slotId', v_order.delivery_slot_id,
      'start', to_char(v_order.delivery_slot_start, 'HH24:MI'), 'end', to_char(v_order.delivery_slot_end, 'HH24:MI')) end,
    'subtotal', v_order.subtotal,
    'shippingTotal', v_order.shipping_total,
    'discountTotal', v_order.discount_total,
    'total', v_order.total,
    'createdAt', v_order.created_at,
    'items', v_items
  );
end;
$$;
