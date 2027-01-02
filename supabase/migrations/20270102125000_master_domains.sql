-- Parte H (master) — rascunho para a janela. Promovido para supabase/migrations na janela 2 (02/01/2027); ainda NÃO aplicado em produção (exige o GO do dono).
--
-- O que o código faz hoje SEM este SQL (features/master/domains-data.ts e domains-actions.ts): a lista de domínios do master
-- e o "Verificar de novo" leem e gravam `tenant_domains` com a chave de serviço, depois de confirmar quem pede (MASTER age,
-- suporte só lê) e sem nunca ler o hash do desafio. O registro de quem verificou fica no log estruturado e no Sentry.
-- O que este SQL fecha:
--   1. leitura pelo master com RLS, sem chave de serviço (mesmo modelo de trial_records / platform_admins);
--   2. registro do "Verificar de novo" em audit_logs (a tabela só aceita escrita por private.log_audit()).
--
-- Conferir antes de aplicar: a policy não dá ao master acesso a `verification_token_hash` por outro caminho além do SELECT de
-- linha (a tela não o lê); e a função abaixo só é executável por service_role.

create policy "platform admins can read tenant domains"
  on public.tenant_domains for select to authenticated
  using (private.is_platform_admin());

-- private.log_audit deriva o ator de auth.uid(); chamada pela chave de serviço não há ator, então quem verificou vai em `metadata`
-- (o código chama esta função com o id do MASTER). Conferir na janela se o ator deve vir de uma sessão do master.
create or replace function public.master_domain_recheck_record(p_actor uuid, p_domain_id uuid, p_outcome text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  select tenant_id into v_tenant from public.tenant_domains where id = p_domain_id;
  if v_tenant is null then return; end if;
  perform private.log_audit(
    v_tenant, 'DOMAIN_RECHECKED_BY_MASTER', 'tenant_domain', p_domain_id::text, null,
    jsonb_build_object('outcome', p_outcome), null, jsonb_build_object('master_user_id', p_actor)
  );
end;
$$;
revoke all on function public.master_domain_recheck_record(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.master_domain_recheck_record(uuid, uuid, text) to service_role;
