-- JON-222 "Meus pedidos" do comprador: código por e-mail e sessão curta.
--
-- Aditiva. Duas tabelas com RLS ligada e nenhuma policy: anon e
-- authenticated não têm grant nenhum; só o servidor (service_role) lê e
-- grava. O comprador não vira usuário do Supabase Auth nem do painel.
--
-- Nada sensível fica em claro:
--   - code_hash: HMAC-SHA256 (segredo do servidor) de loja, e-mail e código;
--   - browser_hash: SHA-256 do valor aleatório de um cookie httpOnly curto,
--     então o código só vale no navegador que o pediu;
--   - token_hash: SHA-256 do segredo da sessão guardado no cookie.
-- E-mail e IP não entram em log; o IP nem entra nestas tabelas.
--
-- Código usado ou vencido é apagado; sessão vencida ou encerrada também
-- (a cada novo pedido de código, sem cron novo).
--
-- Um código por loja + e-mail + navegador (unicidade no banco). Pedir ou
-- errar código em outro navegador nunca apaga nem trava o código de quem
-- pediu: quem só sabe o e-mail de alguém não consegue tirar o acesso dela.
--
-- Conta dos palpites: cada código aceita 5 tentativas, e só existe código
-- emitido dentro da cota de emissão do servidor (features/buyer-orders/
-- limits.ts: 10 por hora e 20 por dia por e-mail e loja). Com vários
-- códigos ativos para o mesmo e-mail, o total de palpites por dia fica em
-- no máximo 20 × 5 = 100, contra 1.000.000 de códigos possíveis: chance de
-- acerto por dia de até 1 em 10.000, e cada código vale só 10 minutos e
-- só no navegador que o pediu. O limite por IP (servidor) vem antes do
-- limite por e-mail, então um único IP não esgota a cota de outra pessoa.

create table public.buyer_login_codes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and char_length(email) between 3 and 254),
  browser_hash text not null check (char_length(browser_hash) = 64),
  code_hash text not null check (char_length(code_hash) = 64),
  attempts smallint not null default 0 check (attempts between 0 and 5),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create unique index buyer_login_codes_browser_key on public.buyer_login_codes (tenant_id, email, browser_hash);
create index buyer_login_codes_expires_idx on public.buyer_login_codes (expires_at);

create table public.buyer_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and char_length(email) between 3 and 254),
  token_hash text not null check (char_length(token_hash) = 64),
  created_at timestamptz not null default now(),
  -- Prazo absoluto, sem renovação: quem usa a sessão não a estende.
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '30 days')
);

create index buyer_sessions_expires_idx on public.buyer_sessions (expires_at);

alter table public.buyer_login_codes enable row level security;
alter table public.buyer_sessions enable row level security;

revoke all on table public.buyer_login_codes from public, anon, authenticated;
revoke all on table public.buyer_sessions from public, anon, authenticated;
grant select, insert, update, delete on table public.buyer_login_codes to service_role;
grant select, insert, update, delete on table public.buyer_sessions to service_role;

comment on table public.buyer_login_codes is
  'JON-222: código de 6 dígitos de "Meus pedidos". Só hashes; vale 10 minutos, 5 tentativas, um por loja, e-mail e navegador. Só service_role.';
comment on table public.buyer_sessions is
  'JON-222: sessão do comprador em "Meus pedidos", restrita a uma loja e a um e-mail. 30 dias absolutos, revogável. Só service_role.';

-- Lista do comprador: pedidos da loja pelo e-mail normalizado, mais novos primeiro.
-- Atenção na publicação: criar este índice bloqueia gravações em orders até
-- terminar (a migration roda numa transação, sem CONCURRENTLY). Tempo
-- medido no ensaio em docs/runbooks/controlled-release.md.
create index if not exists orders_tenant_customer_email_idx
  on public.orders (tenant_id, lower(btrim(customer_email)), created_at desc);

-- Pede um código. Devolve false (e não grava nada) quando o e-mail não tem
-- pedido nesta loja; o servidor responde igual nos dois casos e só envia o
-- e-mail quando aqui volta true.
create or replace function public.buyer_login_code_issue(
  p_tenant_id uuid,
  p_email text,
  p_browser_hash text,
  p_code_hash text,
  p_ttl_seconds integer
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_email is null or p_email <> lower(btrim(p_email)) then
    raise exception 'buyer_login_code_issue: e-mail não normalizado' using errcode = '22023';
  end if;
  if p_ttl_seconds is null or p_ttl_seconds < 60 or p_ttl_seconds > 900 then
    raise exception 'buyer_login_code_issue: validade fora do intervalo' using errcode = '22023';
  end if;

  -- Limpeza em lotes pequenos, de qualquer loja.
  delete from public.buyer_login_codes
  where id in (select id from public.buyer_login_codes where expires_at < now() limit 500);
  delete from public.buyer_sessions
  where id in (
    select id from public.buyer_sessions
    where expires_at < now() or revoked_at is not null
    limit 500
  );

  if not exists (
    select 1 from public.orders o
    where o.tenant_id = p_tenant_id and lower(btrim(o.customer_email)) = p_email
  ) then
    return false;
  end if;

  -- Só o código mais recente DESTE navegador vale; os de outros navegadores ficam intactos.
  insert into public.buyer_login_codes (tenant_id, email, browser_hash, code_hash, expires_at)
  values (p_tenant_id, p_email, p_browser_hash, p_code_hash, now() + make_interval(secs => p_ttl_seconds))
  on conflict (tenant_id, email, browser_hash) do update
    set code_hash = excluded.code_hash, attempts = 0, expires_at = excluded.expires_at, created_at = now();
  return true;
end;
$$;

-- Confere o código do navegador que o pediu. Erro soma uma tentativa nesse
-- código; na 5ª, ele para de valer. Outro navegador não acha código nenhum
-- ("invalid") e não toca no alheio. No acerto, o código é apagado (uso
-- único) e a sessão nasce na mesma transação.
-- status: ok | invalid | expired | locked. O servidor mostra a mesma tela e
-- a mesma resposta para invalid, expired e locked (com ou sem pedido).
create or replace function public.buyer_login_code_verify(
  p_tenant_id uuid,
  p_email text,
  p_browser_hash text,
  p_code_hash text,
  p_session_token_hash text,
  p_session_ttl_seconds integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code public.buyer_login_codes%rowtype;
  v_session_id uuid;
begin
  if p_session_ttl_seconds is null or p_session_ttl_seconds < 60 or p_session_ttl_seconds > 30 * 24 * 60 * 60 then
    raise exception 'buyer_login_code_verify: validade da sessão fora do intervalo' using errcode = '22023';
  end if;

  select * into v_code
  from public.buyer_login_codes
  where tenant_id = p_tenant_id and email = p_email and browser_hash = p_browser_hash
  for update;

  if not found then
    return jsonb_build_object('status', 'invalid');
  end if;

  if v_code.expires_at <= now() then
    delete from public.buyer_login_codes where id = v_code.id;
    return jsonb_build_object('status', 'expired');
  end if;

  if v_code.attempts >= 5 then
    return jsonb_build_object('status', 'locked');
  end if;

  if v_code.code_hash is distinct from p_code_hash then
    update public.buyer_login_codes set attempts = attempts + 1 where id = v_code.id;
    return jsonb_build_object('status', case when v_code.attempts + 1 >= 5 then 'locked' else 'invalid' end);
  end if;

  delete from public.buyer_login_codes where id = v_code.id;

  insert into public.buyer_sessions (tenant_id, email, token_hash, expires_at)
  values (p_tenant_id, p_email, p_session_token_hash, now() + make_interval(secs => p_session_ttl_seconds))
  returning id into v_session_id;

  return jsonb_build_object('status', 'ok', 'session_id', v_session_id);
end;
$$;

-- Lista paginada dos pedidos de um e-mail numa loja. Do endereço, só cidade,
-- UF e os 5 primeiros dígitos do CEP: rua e número não saem do banco aqui.
create or replace function public.buyer_orders_page(
  p_tenant_id uuid,
  p_email text,
  p_limit integer,
  p_offset integer
) returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select o.*
    from public.orders o
    where o.tenant_id = p_tenant_id and lower(btrim(o.customer_email)) = p_email
  ),
  page as (
    select * from mine
    order by created_at desc, id desc
    limit least(greatest(coalesce(p_limit, 20), 1), 50)
    offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from mine),
    'orders', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.id,
          'order_number', p.order_number,
          'created_at', p.created_at,
          'status', p.status,
          'payment_status', p.payment_status,
          'order_source', p.order_source,
          'total', p.total,
          'city', p.shipping_address ->> 'city',
          'state', p.shipping_address ->> 'state',
          'zip_prefix', left(regexp_replace(coalesce(p.shipping_address ->> 'zip', ''), '\D', '', 'g'), 5),
          'item_count', (select coalesce(sum(i.quantity), 0) from public.order_items i where i.order_id = p.id),
          'items', coalesce((
            select jsonb_agg(jsonb_build_object('name', i.product_name, 'variant', i.variant_label, 'quantity', i.quantity) order by i.created_at, i.id)
            from (
              select * from public.order_items i2 where i2.order_id = p.id order by i2.created_at, i2.id limit 3
            ) i
          ), '[]'::jsonb),
          'fulfillment_status', (
            select f.status from public.fulfillments f
            where f.tenant_id = p.tenant_id and f.source_type = 'site_order' and f.source_id = p.id
            order by f.created_at desc limit 1
          )
        )
        order by p.created_at desc, p.id desc
      )
      from page p
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.buyer_login_code_issue(uuid, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.buyer_login_code_verify(uuid, text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.buyer_orders_page(uuid, text, integer, integer) from public, anon, authenticated;
-- Para o atendimento ao titular (exclusão ou anonimização de um comprador):
-- encerra sessões e apaga códigos desse e-mail na loja. Ainda não existe o
-- fluxo de exclusão que vai chamá-la (pendência registrada no runbook).
create or replace function public.buyer_access_forget(p_tenant_id uuid, p_email text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
  v_count integer;
begin
  delete from public.buyer_login_codes where tenant_id = p_tenant_id and email = v_email;
  with removed as (
    delete from public.buyer_sessions where tenant_id = p_tenant_id and email = v_email returning 1
  )
  select count(*) into v_count from removed;
  return v_count;
end;
$$;

grant execute on function public.buyer_login_code_issue(uuid, text, text, text, integer) to service_role;
grant execute on function public.buyer_login_code_verify(uuid, text, text, text, text, integer) to service_role;
grant execute on function public.buyer_orders_page(uuid, text, integer, integer) to service_role;
revoke all on function public.buyer_access_forget(uuid, text) from public, anon, authenticated;
grant execute on function public.buyer_access_forget(uuid, text) to service_role;
