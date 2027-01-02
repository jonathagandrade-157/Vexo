-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- O que destrava (K5): a recuperação de carrinho abandonado — o aceite no checkout ("quero um lembrete do meu carrinho"),
-- o registro do carrinho com e-mail/WhatsApp, a tela Vendas → Carrinhos abandonados, o link de retomada e o pedido de exclusão.
-- Sem este arquivo NADA disso aparece nem grava (fail-closed): o checkout não mostra o aceite, a tela avisa "não incluído no
-- plano" e o link de retomada responde como link inválido. Nada quebra. Controle do MASTER: a chave `abandoned_cart_recovery`
-- aparece em Master → Planos → Recursos liberados, por plano.
--
-- LGPD (o que o desenho garante):
--  * só existe linha quando a pessoa marcou o aceite (consent_at é obrigatório) e informou e-mail e/ou WhatsApp válido;
--  * a linha guarda os itens, o total, a data e a etapa; o preço NÃO é guardado como promessa: o link refaz o carrinho com o
--    preço e o estoque de hoje;
--  * ao virar pedido, e-mail e telefone são APAGADOS da linha (fica só o que a taxa de recuperação precisa);
--  * `abandoned_carts_purge()` apaga tudo que parou há 30 dias (chamada pelo cron que já existe e, por garantia, no registro);
--  * a pessoa pode pedir a exclusão pelo link da mensagem, ou desmarcando o aceite no checkout.
--
-- Acesso: RLS ligada e FORÇADA. Leitura só de quem tem `orders.view` NA PRÓPRIA loja (e administradores da plataforma, sem
-- ver contato: o master só mostra contagens). Escrita SOMENTE pelo servidor (service_role), depois de conferir o dono do
-- carrinho pelo cookie e o plano da loja; `anon` não tem acesso a tabela nenhuma.
-- GRANT: só o SELECT em `abandoned_carts` para `authenticated` (filtrado pela policy), CRUD para `service_role`, e o EXECUTE
-- das duas funções abaixo. Idempotente de propósito (o e2e aplica num banco descartável, uma vez por perfil).
-- Para virar migration: copiar para supabase/migrations/ com a data da janela, atualizar as contagens em
-- docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'abandoned_cart_recovery', 'Recuperação de carrinho abandonado', 'Guarda, com o aceite do cliente, o carrinho que ficou sem pedido e ajuda a loja a lembrar o cliente pelo WhatsApp com um link que refaz o carrinho.', 'sales'
where not exists (select 1 from public.features where key = 'abandoned_cart_recovery');

-- Todos os planos nascem com a função ligada; o MASTER desliga por plano quando quiser.
insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'abandoned_cart_recovery'
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);

create table if not exists public.abandoned_carts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  cart_id uuid not null,
  contact_email text check (contact_email is null or char_length(contact_email) <= 254),
  contact_phone text check (contact_phone is null or contact_phone ~ '^55[0-9]{10,11}$'),
  consent_at timestamptz not null,
  consent_version text not null,
  total numeric(12, 2) not null check (total >= 0),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) <= 50),
  step text not null default 'checkout' check (step in ('checkout')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  reminded_at timestamptz,
  order_id uuid references public.orders (id) on delete set null,
  ordered_at timestamptz,
  constraint abandoned_carts_tenant_cart_unique unique (tenant_id, cart_id),
  -- Sem pedido, a linha só existe se houver para onde lembrar. Com pedido, o contato é apagado.
  constraint abandoned_carts_contact_chk check (ordered_at is not null or contact_email is not null or contact_phone is not null)
);

create index if not exists abandoned_carts_tenant_updated_idx on public.abandoned_carts (tenant_id, updated_at desc);
create index if not exists abandoned_carts_updated_idx on public.abandoned_carts (updated_at);

alter table public.abandoned_carts enable row level security;
alter table public.abandoned_carts force row level security;

drop policy if exists "orders viewers read abandoned_carts" on public.abandoned_carts;
create policy "orders viewers read abandoned_carts" on public.abandoned_carts
  for select to authenticated
  using (private.has_permission(tenant_id, 'orders.view') or private.is_platform_admin());

revoke all on public.abandoned_carts from public, anon, authenticated, service_role;
grant select on public.abandoned_carts to authenticated;
grant select, insert, update, delete on public.abandoned_carts to service_role;

-- O checkout e o link de retomada são públicos (sem sessão) e a leitura do plano exige ser membro da loja; a função responde
-- só "este plano inclui o recurso?", só para esta chave, só verdadeiro/falso, e só com assinatura ativa ou em teste.
create or replace function public.abandoned_cart_recovery_enabled(p_tenant_id uuid)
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
      where s.tenant_id = p_tenant_id and f.key = 'abandoned_cart_recovery' and f.is_active
    );
$$;

revoke all on function public.abandoned_cart_recovery_enabled(uuid) from public;
grant execute on function public.abandoned_cart_recovery_enabled(uuid) to anon, authenticated, service_role;

-- Retenção: 30 dias depois da última atividade. Só o servidor chama.
create or replace function public.abandoned_carts_purge(p_days integer default 30)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_days is null or p_days < 1 then
    raise exception 'invalid retention' using errcode = '22023';
  end if;
  delete from public.abandoned_carts where updated_at < now() - make_interval(days => p_days);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.abandoned_carts_purge(integer) from public, anon, authenticated;
grant execute on function public.abandoned_carts_purge(integer) to service_role;
