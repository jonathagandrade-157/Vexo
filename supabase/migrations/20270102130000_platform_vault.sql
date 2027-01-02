-- I-2 — cofre das chaves da plataforma. RASCUNHO PARA A JANELA. Promovido para supabase/migrations na janela 2 (02/01/2027); ainda NÃO aplicado em produção (exige o GO do dono).
--
-- O que o código faz hoje SEM este SQL: as chaves da plataforma (Vercel, Mercado Livre, Shopee, gateway de cobrança, e-mail
-- etc.) vivem só nas variáveis de ambiente do projeto; /master/configuracoes mostra "configurada / falta configurar" pela
-- presença da variável e não tem campo para digitar segredo.
-- O que este SQL abre: o MASTER grava, troca e remove uma chave pela tela, sem ver o valor de volta; o servidor lê do cofre
-- e, se não houver, cai na variável de ambiente (nada que hoje funciona deixa de funcionar).
--
-- Desenho, ameaças e plano de volta: docs/drafts/platform-vault.md. Leia antes de aplicar.
--
-- Conferir antes de aplicar:
--   1. a extensão `supabase_vault` está ativa no projeto (já é usada por payment_credentials_vault);
--   2. o formato do claim `amr` do JWT na versão do GoTrue em uso (a checagem de reautenticação lê `amr[].timestamp`);
--   3. `private.is_platform_master()` existe (migration 20260817220052) e `private.log_audit()` aceita `p_tenant_id` nulo.

-- 1) Quais chaves existem. Lista fechada no banco: uma chave fora daqui nunca é gravada, por mais que a tela peça.
create table public.platform_secret_keys (
  key text primary key check (key ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  integration text not null,
  description text not null
);

insert into public.platform_secret_keys (key, integration, description) values
  ('VERCEL_API_TOKEN', 'vercel-domains', 'Token da Vercel com escopo só no time da plataforma'),
  ('MERCADO_LIVRE_CLIENT_SECRET', 'mercado-livre', 'Segredo do app do Mercado Livre'),
  ('SHOPEE_PARTNER_KEY', 'shopee', 'Chave do parceiro da Shopee'),
  ('ASAAS_API_KEY', 'billing-gateway', 'Chave do gateway de cobrança das assinaturas'),
  ('ASAAS_WEBHOOK_TOKEN', 'billing-gateway', 'Token do webhook do gateway de cobrança'),
  ('RESEND_API_KEY', 'transactional-email', 'Chave do provedor de e-mail transacional');
-- (Só segredos. Identificadores não secretos — ids de projeto/time/parceiro, DSN do Sentry — continuam como variável de ambiente.)

alter table public.platform_secret_keys enable row level security;
create policy "platform admins read secret key catalog"
  on public.platform_secret_keys for select to authenticated using (private.is_platform_admin());
revoke all on public.platform_secret_keys from anon, authenticated, service_role;
grant select on public.platform_secret_keys to authenticated;

-- 2) O que está guardado: SÓ metadados. O valor mora em vault.secrets; nenhum pedaço do valor (nem os últimos caracteres,
--    nem hash) é copiado para cá.
create table public.platform_secrets (
  key text primary key references public.platform_secret_keys (key),
  vault_secret_id uuid not null,
  set_at timestamptz not null default now(),
  set_by uuid not null references auth.users (id),
  rotated_count integer not null default 0
);

alter table public.platform_secrets enable row level security;
create policy "platform admins read secret metadata"
  on public.platform_secrets for select to authenticated using (private.is_platform_admin());
revoke all on public.platform_secrets from anon, authenticated, service_role;
grant select on public.platform_secrets to authenticated;
-- Sem INSERT/UPDATE/DELETE para ninguém (nem service_role): a escrita só passa pelas funções abaixo. O catálogo também só muda por migration.

-- 3) Reautenticação: a sessão precisa ter feito login (senha) nos últimos 5 minutos. Por isso a tela pede a senha de novo
--    antes de gravar; o banco confere o carimbo no JWT e não confia só na tela.
create function private.recent_password_login(p_max_age_seconds integer default 300)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select max((e ->> 'timestamp')::bigint)
       from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) e
      where e ->> 'method' = 'password')
    > extract(epoch from now())::bigint - p_max_age_seconds,
    false
  );
$$;

-- 4) Gravar ou trocar (somente escrita). Devolve só se deu certo; nunca devolve o valor.
create function public.master_set_platform_secret(p_key text, p_value text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old uuid;
  v_new uuid;
  v_existing boolean;
begin
  if not private.is_platform_master() then
    raise exception 'Apenas MASTER' using errcode = '42501';
  end if;
  if not private.recent_password_login() then
    raise exception 'Confirme a senha de novo' using errcode = '42501';
  end if;
  if not exists (select 1 from public.platform_secret_keys where key = p_key) then
    raise exception 'Chave desconhecida' using errcode = '22023';
  end if;
  if p_value is null or length(btrim(p_value)) < 8 or length(p_value) > 4096 then
    raise exception 'Valor inválido' using errcode = '22023';
  end if;

  select vault_secret_id into v_old from public.platform_secrets where key = p_key;
  v_existing := v_old is not null;
  -- O cofre exige nome único (vault.secrets_name_idx): o segredo antigo sai ANTES de o novo (mesmo nome) entrar. É uma só
  -- transação: se algo falhar depois, o apagamento volta junto e a chave antiga continua valendo.
  if v_old is not null then
    delete from vault.secrets where id = v_old;
  end if;
  v_new := vault.create_secret(p_value, 'platform:' || p_key);

  insert into public.platform_secrets (key, vault_secret_id, set_by)
  values (p_key, v_new, auth.uid())
  on conflict (key) do update
    set vault_secret_id = excluded.vault_secret_id, set_at = now(), set_by = excluded.set_by,
        rotated_count = public.platform_secrets.rotated_count + 1;

  -- Auditoria SEM valor: só qual chave e se foi criada ou trocada.
  perform private.log_audit(null, case when v_existing then 'PLATFORM_SECRET_ROTATED' else 'PLATFORM_SECRET_SET' end,
    'platform_secret', p_key, null, null, null, jsonb_build_object('key', p_key));
end;
$$;

-- 5) Remover.
create function public.master_remove_platform_secret(p_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old uuid;
begin
  if not private.is_platform_master() then
    raise exception 'Apenas MASTER' using errcode = '42501';
  end if;
  if not private.recent_password_login() then
    raise exception 'Confirme a senha de novo' using errcode = '42501';
  end if;
  delete from public.platform_secrets where key = p_key returning vault_secret_id into v_old;
  if v_old is null then return; end if;
  delete from vault.secrets where id = v_old;
  perform private.log_audit(null, 'PLATFORM_SECRET_REMOVED', 'platform_secret', p_key, null, null, null, jsonb_build_object('key', p_key));
end;
$$;

-- 6) Leitura: SÓ o servidor (service_role), nunca o navegador, nunca o master. É a única função que devolve o valor.
create function private.read_platform_secret(p_key text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select ds.decrypted_secret
    from public.platform_secrets ps
    join vault.decrypted_secrets ds on ds.id = ps.vault_secret_id
   where ps.key = p_key;
$$;

revoke all on function public.master_set_platform_secret(text, text) from public, anon;
revoke all on function public.master_remove_platform_secret(text) from public, anon;
revoke all on function private.read_platform_secret(text) from public, anon, authenticated;
revoke all on function private.recent_password_login(integer) from public, anon;
grant execute on function public.master_set_platform_secret(text, text) to authenticated;
grant execute on function public.master_remove_platform_secret(text) to authenticated;
grant execute on function private.read_platform_secret(text) to service_role;
grant execute on function private.recent_password_login(integer) to authenticated;

-- PLANO DE VOLTA (também em platform-vault.md): nada do código depende disto enquanto a variável de ambiente existir.
--   drop function public.master_set_platform_secret(text, text), public.master_remove_platform_secret(text),
--                 private.read_platform_secret(text), private.recent_password_login(integer);
--   delete from vault.secrets where id in (select vault_secret_id from public.platform_secrets);
--   drop table public.platform_secrets, public.platform_secret_keys;
