-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- O que destrava (K3): o feed de catálogo da loja (`/loja/<loja>/catalogo.xml`, também no domínio próprio) para o Google Merchant
-- Center e o Catálogo da Meta, e a tela "Google e Instagram" em Canais.
-- Sem estas linhas o feed NÃO sai (responde 404, como uma loja inexistente) e a tela mostra "não incluído no plano": fail-closed,
-- nada quebra. Controle do MASTER: a chave `catalog_feed` aparece em Master → Planos → Recursos liberados, por plano.
--
-- Por que existe uma função: o feed é público (sem sessão) e a leitura do plano de uma loja exige ser membro da loja, então a
-- rota não tem como perguntar "este plano inclui o recurso?". `catalog_feed_enabled` responde só isso, só para esta chave, só
-- com verdadeiro/falso, e só quando a assinatura está ativa ou em teste. Não devolve plano, preço nem dado da loja.
-- GRANT: só o EXECUTE desta função, para anon/authenticated/service_role. Nenhum GRANT em tabela. Idempotente de propósito
-- (o e2e aplica num banco descartável, uma vez por perfil). Nada aqui roda em produção antes da janela.
-- Para virar migration: copiar para supabase/migrations/ com a data da janela, atualizar as contagens em
-- docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'catalog_feed', 'Catálogo para Google e Instagram', 'Gera o arquivo de catálogo da loja para o Google Merchant Center e o Catálogo da Meta (Instagram e Facebook), só com dados públicos.', 'catalog'
where not exists (select 1 from public.features where key = 'catalog_feed');

-- Todos os planos nascem com a função ligada; o MASTER desliga por plano quando quiser.
insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'catalog_feed'
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);

create or replace function public.catalog_feed_enabled(p_tenant_id uuid)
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
      where s.tenant_id = p_tenant_id and f.key = 'catalog_feed' and f.is_active
    );
$$;

revoke all on function public.catalog_feed_enabled(uuid) from public;
grant execute on function public.catalog_feed_enabled(uuid) to anon, authenticated, service_role;
