-- JON-222 visual 5 C: registro do aceite dos Termos de Uso e da Política de
-- Privacidade no cadastro do lojista.
--
-- Até aqui o aceite só existia numa prova selada no navegador (cookie da
-- etapa 1). Agora cada conta que cria loja deixa uma linha por documento e
-- versão: quando aceitou e de onde veio o aceite (etapa 1 do cadastro ou o
-- formulário da etapa 2). A versão é a que a pessoa aceitou (selada na prova
-- da etapa 1), não a vigente quando a loja é criada. Conta, documento,
-- versão, hora e origem bastam: nada de IP, navegador, e-mail, nome ou
-- documento.
--
-- Só inclusão: nenhum papel tem UPDATE/DELETE e um trigger recusa as duas
-- operações mesmo que um GRANT futuro as devolva (o mesmo desenho da
-- audit_logs). A gravação é do servidor (service_role), antes de a loja ser
-- criada; o dono lê só as próprias linhas.
--
-- `user_id` sem chave estrangeira de propósito: o registro é prova do aceite
-- e não some, nem trava, se a conta for apagada. Quanto tempo guardar depois
-- disso é decisão do responsável pelos dados (docs/runbooks/controlled-release.md).

create table public.terms_acceptances (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  document text not null check (document in ('terms', 'privacy')),
  -- Data da "Última atualização" do documento aceito (AAAA-MM-DD).
  version text not null check (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  accepted_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  source text not null check (source in ('signup_account', 'store_details_form')),
  -- O aceite vem antes do registro: até 24 h da prova da etapa 1 + 1 h do envelope até a
  -- confirmação do e-mail, com folga (26 h). Nunca no futuro (1 minuto de relógio).
  constraint terms_acceptances_time check (accepted_at <= recorded_at + interval '1 minute' and accepted_at >= recorded_at - interval '26 hours'),
  constraint terms_acceptances_once unique (user_id, document, version)
);

comment on table public.terms_acceptances is
  'JON-222: aceite dos Termos e da Política de Privacidade por conta e versão. Só inclusão; sem IP nem navegador.';

alter table public.terms_acceptances enable row level security;

create policy "owner reads own acceptances" on public.terms_acceptances
  for select to authenticated
  using (user_id = (select auth.uid()));

revoke all on public.terms_acceptances from public, anon, authenticated, service_role;
grant select on public.terms_acceptances to authenticated;
grant select, insert on public.terms_acceptances to service_role;

create function private.prevent_terms_acceptance_mutation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'terms_acceptances is insert-only: % is not allowed', tg_op
    using errcode = '42501';
end;
$$;

revoke all on function private.prevent_terms_acceptance_mutation() from public;

create trigger prevent_terms_acceptance_mutation
  before update or delete on public.terms_acceptances
  for each row
  execute function private.prevent_terms_acceptance_mutation();

create trigger prevent_terms_acceptance_truncate
  before truncate on public.terms_acceptances
  for each statement
  execute function private.prevent_terms_acceptance_mutation();
