-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- O que destrava: o MASTER define a paleta de destaque padrão de cada área e quem ainda não escolheu a própria herda.
-- Sem esta tabela o código funciona igual: a paleta padrão é o vermelho Only Seller e a tela do master avisa que a
-- alteração fica disponível depois da janela. Para virar migration: copiar para supabase/migrations/ com a data da
-- janela, atualizar as contagens em docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e rodar
-- o e2e `panel-accent-platform.spec.ts` sem o passo que aplica este arquivo. É idempotente de propósito (o e2e o
-- aplica num banco descartável, uma vez por perfil de navegador). Nada aqui roda em produção.
--
-- JON-266 J-1/J-2: configuração da plataforma definida pelo MASTER. Primeiro uso: a paleta de destaque padrão de
-- cada área (painel do lojista e master), que vale para quem ainda não escolheu a própria (o cookie da pessoa
-- sempre vence). Nada de segredo aqui: valores públicos para o painel, lidos por qualquer pessoa autenticada.
--
-- - Só chaves conhecidas (`platform_settings_key_known`): criar uma nova configuração é decisão de migration, não
--   de quem tem acesso ao painel. O valor é texto curto em minúsculas; a lista de valores válidos é do código
--   (allowlist em features/theme/accent.ts), para acrescentar uma paleta sem migration.
-- - Leitura: qualquer pessoa autenticada. Escrita (inserir e atualizar): só MASTER (SUPPORT_AGENT não), pela RLS
--   (`private.is_platform_master()`); não há DELETE (voltar ao padrão é gravar 'red').
-- - Quem e quando: preenchidos por trigger a partir de auth.uid(), nunca aceitos do cliente.
-- - Auditoria por trigger em audit_logs (tenant_id nulo: configuração global), como plan_limits.

create table if not exists public.platform_settings (
  key text primary key,
  value text not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint platform_settings_key_known check (key in ('default_accent_painel', 'default_accent_master')),
  constraint platform_settings_value_shape check (value ~ '^[a-z]{3,16}$')
);

comment on table public.platform_settings is
  'JON-266: configuração da plataforma (só MASTER escreve; leitura para autenticados). Chaves conhecidas na constraint.';

alter table public.platform_settings enable row level security;

drop policy if exists "authenticated can read platform_settings" on public.platform_settings;
drop policy if exists "only master can insert platform_settings" on public.platform_settings;
drop policy if exists "only master can update platform_settings" on public.platform_settings;

create policy "authenticated can read platform_settings" on public.platform_settings
  for select to authenticated
  using (true);

create policy "only master can insert platform_settings" on public.platform_settings
  for insert to authenticated
  with check (private.is_platform_master());

create policy "only master can update platform_settings" on public.platform_settings
  for update to authenticated
  using (private.is_platform_master())
  with check (private.is_platform_master());

revoke all on public.platform_settings from public, anon, authenticated, service_role;
grant select on public.platform_settings to authenticated, service_role;
grant insert, update on public.platform_settings to authenticated;

create or replace function private.stamp_platform_setting()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists stamp_platform_setting on public.platform_settings;
create trigger stamp_platform_setting
  before insert or update on public.platform_settings
  for each row
  execute function private.stamp_platform_setting();

create or replace function private.audit_platform_setting_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.log_audit(
      null, 'PLATFORM_SETTING_SET', 'platform_setting', new.key,
      null, jsonb_build_object('value', new.value)
    );
  elsif tg_op = 'UPDATE' and old.value is distinct from new.value then
    perform private.log_audit(
      null, 'PLATFORM_SETTING_UPDATED', 'platform_setting', new.key,
      jsonb_build_object('value', old.value), jsonb_build_object('value', new.value)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists audit_platform_setting_changes on public.platform_settings;
create trigger audit_platform_setting_changes
  after insert or update on public.platform_settings
  for each row
  execute function private.audit_platform_setting_changes();
