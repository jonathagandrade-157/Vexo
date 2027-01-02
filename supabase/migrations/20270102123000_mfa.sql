-- ============================================================================================================
-- RISCO ACEITO ATÉ A JANELA (registrado na JON-235): o 2FA do master é exigido pelo CÓDIGO da aplicação, não pelo
-- banco. Enquanto `is_platform_admin()` não exigir `aal2` (item da janela, junto com este rascunho), uma sessão só de
-- SENHA (aal1) de um administrador ainda alcança a API do Supabase diretamente, sem passar pelas telas do master.
-- Fechar isto = `is_platform_admin()` devolver false quando o admin tem fator verificado e a sessão não é aal2.
-- ============================================================================================================
-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- O que destrava: 2FA por aplicativo autenticador (TOTP) com códigos de recuperação, a lista de sessões ativas da
-- própria conta e o registro de auditoria dos eventos do 2FA. Sem isto o código mostra "disponível depois da janela"
-- (lojista) ou entra com aviso (master) e nada quebra. Para virar migration: copiar para supabase/migrations/ com a data
-- da janela, atualizar as contagens em docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar
-- este arquivo de `E2E_SQL_DRAFTS` no runner do e2e. Idempotente de propósito (o e2e o aplica num banco descartável, uma
-- vez por perfil). Nada aqui roda em produção.
--
-- O TOTP em si é do Supabase Auth (fatores em auth.mfa_factors, nível aal2 na sessão); ligar o MFA no projeto de
-- produção é do dono (JON-235). Aqui ficam só as partes que o Auth não tem:
--
-- - `mfa_recovery_codes`: hash (scrypt, sal por código) dos 10 códigos de recuperação. NENHUM acesso para anon/
--   authenticated: só o servidor (service_role) lê e grava, porque quem usa um código perdeu o aparelho e está em aal1.
-- - `list_my_sessions()`: as sessões ativas da PRÓPRIA conta (auth.uid()), sem nenhum token; marca a atual pelo
--   `session_id` do JWT. Encerrar as outras é `auth.signOut({ scope: 'others' })` do Auth.
-- - `record_mfa_event(action)`: auditoria dos eventos do 2FA (lista fechada de ações) em audit_logs, sem loja.

create table if not exists public.mfa_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  salt text not null check (salt ~ '^[0-9a-f]{32}$'),
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists mfa_recovery_codes_user_unused_idx on public.mfa_recovery_codes (user_id) where used_at is null;

comment on table public.mfa_recovery_codes is
  'K2: hash dos códigos de recuperação do 2FA (só service_role). O código em si nunca é guardado.';

alter table public.mfa_recovery_codes enable row level security;
alter table public.mfa_recovery_codes force row level security;

revoke all on public.mfa_recovery_codes from public, anon, authenticated;
grant select, insert, update, delete on public.mfa_recovery_codes to service_role;

drop policy if exists "service role manages mfa_recovery_codes" on public.mfa_recovery_codes;
create policy "service role manages mfa_recovery_codes" on public.mfa_recovery_codes
  for all to service_role using (true) with check (true);

create or replace function public.list_my_sessions()
returns table (id uuid, created_at timestamptz, updated_at timestamptz, user_agent text, ip text, aal text, is_current boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id,
         s.created_at,
         coalesce(s.refreshed_at, s.updated_at, s.created_at),
         s.user_agent,
         s.ip::text,
         s.aal::text,
         s.id::text = coalesce(auth.jwt() ->> 'session_id', '')
  from auth.sessions s
  where s.user_id = auth.uid()
    and (s.not_after is null or s.not_after > now())
  order by coalesce(s.refreshed_at, s.updated_at, s.created_at) desc
  limit 20;
$$;

revoke all on function public.list_my_sessions() from public, anon;
grant execute on function public.list_my_sessions() to authenticated;

create or replace function public.record_mfa_event(p_action text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'sessão necessária' using errcode = '28000';
  end if;
  if p_action not in ('MFA_ENROLLED', 'MFA_DISABLED', 'MFA_RECOVERY_USED', 'MFA_RECOVERY_REGENERATED', 'MFA_OTHERS_SIGNED_OUT') then
    raise exception 'ação de 2FA desconhecida' using errcode = '22023';
  end if;
  perform private.log_audit(null, p_action, 'auth_mfa', auth.uid()::text);
end;
$$;

revoke all on function public.record_mfa_event(text) from public, anon;
grant execute on function public.record_mfa_event(text) to authenticated;
