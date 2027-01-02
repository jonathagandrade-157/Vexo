-- JON-222 "Meus pedidos", revisão de 90ded7e. Aditiva, só local até a
-- publicação autorizada.
--
-- 1. Espera entre códigos (60 s): começa quando o código é emitido, não
--    quando alguém pede. Antes, o contador de janela fixa era gasto já no
--    pedido: quem resolvia o Turnstile em menos de 60 s caía em "Aguarde"
--    sem código nenhum, e o mesmo com falha do banco ou limite do e-mail.
--    Agora o servidor lê quanto falta (rate_limit_cooldown_remaining, sem
--    gastar nada) e só marca o início depois de emitir
--    (rate_limit_cooldown_start). A espera conta 60 s a partir da emissão,
--    não até a virada do minuto, e a tela mostra os segundos que faltam.
--
-- 2. check_rate_limit apagava toda linha com mais de 1 hora a cada chamada.
--    A janela de 24 h (teto diário do e-mail) começa à meia-noite UTC, então
--    era apagada uma hora depois e o teto do dia virava um teto de uma hora.
--    A limpeza passa a guardar 25 horas (a maior janela em uso é de 24 h).
--    Mesma assinatura, mesmo retorno; os grants continuam.
--
-- 3. Com 25 h guardadas, a tabela cresce (logins, frete, CEP, códigos), e a
--    limpeza `window_start < agora - 25 h` roda a cada chamada. A chave
--    primária começa por `key` e não serve a esse filtro: sem índice, cada
--    chamada varreria a tabela inteira. O índice em window_start, com o
--    corte calculado numa variável (clock_timestamp() direto no filtro é
--    volátil e impede o índice), deixa a limpeza num Index Scan do trecho
--    velho. Tabela interna e pequena hoje
--    (1 h guardada), então o `create index` comum na publicação é rápido.

create index rate_limit_counters_window_start_idx on public.rate_limit_counters (window_start);

create or replace function public.check_rate_limit(
  p_key text,
  p_window_seconds integer,
  p_max_requests integer
)
returns table (allowed boolean, current_count integer, retry_after_seconds integer)
language plpgsql
set search_path = ''
as $$
declare
  v_window_start timestamptz;
  v_count integer;
  v_cutoff timestamptz;
begin
  if p_window_seconds <= 0 or p_max_requests <= 0 then
    raise exception 'check_rate_limit: p_window_seconds and p_max_requests must be positive' using errcode = '22023';
  end if;

  v_window_start := to_timestamp(floor(extract(epoch from clock_timestamp()) / p_window_seconds) * p_window_seconds);

  insert into public.rate_limit_counters (key, window_start, request_count)
  values (p_key, v_window_start, 1)
  on conflict (key, window_start)
  do update set request_count = public.rate_limit_counters.request_count + 1
  returning public.rate_limit_counters.request_count into v_count;

  -- Limpeza oportunista: 25 h cobre a maior janela em uso (24 h).
  -- Corte calculado antes: com clock_timestamp() direto no filtro (volátil), o
  -- índice não é usado e cada chamada varre a tabela inteira.
  v_cutoff := clock_timestamp() - interval '25 hours';
  delete from public.rate_limit_counters where window_start < v_cutoff;

  return query select
    v_count <= p_max_requests,
    v_count,
    greatest(0, ceil(extract(epoch from (v_window_start + (p_window_seconds || ' seconds')::interval - clock_timestamp()))))::integer;
end;
$$;

comment on function public.check_rate_limit(text, integer, integer) is
  'D15-S.2 — incrementa atomicamente o contador da janela atual para p_key e devolve se ainda está dentro do limite. Limpa janelas com mais de 25 h (JON-222: a de 24 h sobrevive). Só service_role, via lib/security/rate-limit.ts.';

-- Segundos que faltam da espera iniciada em rate_limit_cooldown_start (0 = livre). Só lê.
create function public.rate_limit_cooldown_remaining(p_key text, p_seconds integer)
returns integer
language sql
set search_path = ''
as $$
  select coalesce(max(greatest(0, ceil(extract(epoch from (c.window_start + make_interval(secs => p_seconds) - clock_timestamp())))))::integer, 0)
  from public.rate_limit_counters c
  where c.key = p_key and c.window_start > clock_timestamp() - make_interval(secs => p_seconds);
$$;

-- Marca agora como início da espera de p_key (uma linha por chave; a limpeza de check_rate_limit remove as antigas).
create function public.rate_limit_cooldown_start(p_key text)
returns void
language sql
set search_path = ''
as $$
  delete from public.rate_limit_counters where key = p_key;
  insert into public.rate_limit_counters (key, window_start, request_count) values (p_key, clock_timestamp(), 1);
$$;

comment on function public.rate_limit_cooldown_remaining(text, integer) is
  'JON-222: segundos até acabar a espera de p_key (0 = livre), sem gastar nada. Só service_role.';
comment on function public.rate_limit_cooldown_start(text) is
  'JON-222: começa a espera de p_key agora (o "Meus pedidos" chama depois de emitir o código). Só service_role.';

revoke all on function public.rate_limit_cooldown_remaining(text, integer) from public, anon, authenticated;
revoke all on function public.rate_limit_cooldown_start(text) from public, anon, authenticated;
grant execute on function public.rate_limit_cooldown_remaining(text, integer) to service_role;
grant execute on function public.rate_limit_cooldown_start(text) to service_role;
