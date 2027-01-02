-- K0 (JON-266) — rascunho para a janela. Promovido para supabase/migrations na janela 2 (02/01/2027); ainda NÃO aplicado em produção (exige o GO do dono).
--
-- O que o código faz hoje SEM este SQL (features/auth/lockout/store.ts): usa só
-- check_rate_limit, rate_limit_cooldown_remaining e rate_limit_cooldown_start. Funciona, com
-- três aproximações que este SQL fecha:
--   1. "acerto zera" e "desbloquear" gravam uma marca de horário em vez de apagar linhas, e o
--      estado compara as marcas (resolução de ~1 s). Aqui: uma linha por conta, UPDATE exato.
--   2. a falha conta numa janela fixa de 24 h (alinhada à meia-noite UTC), não em "seguidas".
--   3. ler o estado de uma conta custa 5 chamadas; a lista do master lê 20 contas por página.
--      Aqui: uma chamada, com vários e-mails.
-- E dois recursos que o código não consegue sem migration:
--   4. registro em audit_logs (a tabela só aceita escrita por private.log_audit()).
--   5. (fora desta migration) os números ajustáveis pelo master: dependem de `platform_settings`, ver o comentário abaixo.
--
-- Conferir antes de aplicar: nenhum e-mail em claro em nenhuma coluna (a chave é o HMAC que o
-- app calcula, `authEmailKey`); só service_role executa; RLS ligada e forçada, sem policy.

create table public.auth_lockouts (
  email_key text primary key,                       -- HMAC do e-mail, nunca o e-mail
  failures integer not null default 0 check (failures >= 0),
  failures_started_at timestamptz,
  level integer not null default 0 check (level >= 0),
  level_started_at timestamptz,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.auth_lockouts enable row level security;
alter table public.auth_lockouts force row level security;
-- Sem policy e sem GRANT de tabela: o acesso é só pelas funções abaixo (security definer).

-- `platform_settings` NÃO é criada aqui. O rascunho original a criava (value jsonb, sem restrições), mas a migration
-- 20270102121000_platform_settings é a dona da tabela (value text, chaves conhecidas e forma do valor conferidas por
-- CHECK, escrita só do MASTER, auditoria): como esta roda antes, um `create table` aqui faria a outra virar no-op e a
-- tabela ficaria sem as restrições que ela testa. O bloqueio não lê nem grava `platform_settings` hoje (os números
-- ficam no código, features/auth/lockout/policy.ts). Tornar os números ajustáveis pelo master (chaves auth.lockout.*)
-- será uma migration própria que amplie a lista de chaves conhecidas e o tipo do valor.

-- Conta a tentativa ANTES de conferir a senha. Devolve a contagem e, se a conta já está
-- bloqueada, quanto falta. Atômico (uma linha, for update implícito no upsert).
create function public.auth_lockout_begin(p_email_key text, p_max integer, p_window_seconds integer)
returns table (attempt integer, locked_seconds integer)
language plpgsql security definer set search_path = '' as $$
declare v_row public.auth_lockouts; v_now timestamptz := clock_timestamp();
begin
  insert into public.auth_lockouts as l (email_key, failures, failures_started_at)
  values (p_email_key, 1, v_now)
  on conflict (email_key) do update set
    failures = case when l.failures_started_at is null or l.failures_started_at < v_now - make_interval(secs => p_window_seconds) then 1 else l.failures + 1 end,
    failures_started_at = case when l.failures_started_at is null or l.failures_started_at < v_now - make_interval(secs => p_window_seconds) then v_now else l.failures_started_at end,
    updated_at = v_now
  returning * into v_row;
  return query select v_row.failures, greatest(0, ceil(extract(epoch from (coalesce(v_row.locked_until, v_now) - v_now))))::integer;
end; $$;

-- Acerto: zera a contagem (não a escalada, que só zera por tempo ou por desbloqueio).
create function public.auth_lockout_success(p_email_key text) returns void
language sql security definer set search_path = '' as $$
  update public.auth_lockouts set failures = 0, failures_started_at = null, updated_at = now() where email_key = p_email_key;
$$;

-- 3ª falha: bloqueia. p_steps = durações em segundos por nível (lojista ou master); a escalada
-- esquece depois de p_escalation_seconds sem bloqueio novo.
create function public.auth_lockout_lock(p_email_key text, p_steps integer[], p_escalation_seconds integer)
returns table (level integer, seconds integer)
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz := clock_timestamp(); v_level integer; v_seconds integer;
begin
  insert into public.auth_lockouts as l (email_key) values (p_email_key) on conflict (email_key) do nothing;
  select case when level_started_at is null or level_started_at < v_now - make_interval(secs => p_escalation_seconds) then 1 else level + 1 end
    into v_level from public.auth_lockouts where email_key = p_email_key for update;
  v_seconds := p_steps[least(v_level, array_length(p_steps, 1))];
  update public.auth_lockouts set level = v_level, level_started_at = v_now, locked_until = v_now + make_interval(secs => v_seconds),
    failures = 0, failures_started_at = null, updated_at = v_now where email_key = p_email_key;
  return query select v_level, v_seconds;
end; $$;

-- Desbloquear (redefinição concluída ou botão do master).
create function public.auth_lockout_unlock(p_email_key text) returns void
language sql security definer set search_path = '' as $$
  update public.auth_lockouts set failures = 0, failures_started_at = null, level = 0, level_started_at = null, locked_until = null, updated_at = now()
  where email_key = p_email_key;
$$;

-- Estado de várias contas de uma vez (lista do master).
create function public.auth_lockout_status(p_email_keys text[])
returns table (email_key text, locked_seconds integer)
language sql stable security definer set search_path = '' as $$
  select l.email_key, ceil(extract(epoch from (l.locked_until - clock_timestamp())))::integer
  from public.auth_lockouts l where l.email_key = any (p_email_keys) and l.locked_until > clock_timestamp();
$$;

-- Registro em audit_logs. Falha de login não tem sessão: service_role. O desbloqueio do master
-- chama com a sessão dele (auth.uid() vira o ator). p_tenant_id pode ser nulo (conta de master).
-- ATENÇÃO: private.log_audit recusa tenant que não é do chamador, salvo service_role.
create function public.auth_lockout_record(p_tenant_id uuid, p_action text, p_metadata jsonb)
returns uuid
language sql security definer set search_path = '' as $$
  select private.log_audit(p_tenant_id, p_action, 'auth_account', null, null, null, null, coalesce(p_metadata, '{}'::jsonb));
$$;
-- Ações: AUTH_LOCKED (metadata: role, level, seconds, user_id), AUTH_UNLOCKED_BY_MASTER,
-- AUTH_UNLOCKED_BY_RESET. Acrescentar os três rótulos em features/master/audit-labels.ts.

revoke all on function public.auth_lockout_begin(text, integer, integer), public.auth_lockout_success(text),
  public.auth_lockout_lock(text, integer[], integer), public.auth_lockout_unlock(text), public.auth_lockout_status(text[]),
  public.auth_lockout_record(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.auth_lockout_begin(text, integer, integer), public.auth_lockout_success(text),
  public.auth_lockout_lock(text, integer[], integer), public.auth_lockout_unlock(text), public.auth_lockout_status(text[]),
  public.auth_lockout_record(uuid, text, jsonb) to service_role;

-- Aviso aos outros masters "no sininho": a tabela notifications aceita só type = 'new_order' e
-- exige tenant_id. Precisa de uma tabela/tipo próprio (master_notifications) — decisão de desenho
-- pendente; enquanto isso o aviso vai por e-mail (features/auth/lockout/notify.ts).
