-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- O que destrava (J-3): (1) "cor sugerida pelo logo" na Aparência e no começo da loja; (2) "fundo com toque leve" no painel.
-- Sem estas linhas as duas funções ficam DESLIGADAS (fail-closed, como qualquer recurso de plano) e nada quebra.
-- Controle do MASTER: as chaves `logo_color_suggestion` e `soft_background` aparecem em Master → Planos → Recursos liberados,
-- por plano. Desligar esconde a função para a loja do plano; o servidor também recusa. Idempotente de propósito (o e2e o
-- aplica num banco descartável, uma vez por perfil). Nada aqui roda em produção antes da janela.
-- Para virar migration: copiar para supabase/migrations/ com a data da janela, atualizar as contagens em
-- docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'logo_color_suggestion', 'Cor sugerida pelo logo', 'Sugere até 3 cores da loja a partir do logo enviado; o lojista confirma antes de salvar.', 'appearance'
where not exists (select 1 from public.features where key = 'logo_color_suggestion');

insert into public.features (key, name, description, category)
select 'soft_background', 'Fundo com toque leve', 'Permite ao lojista escolher, só para ele, um fundo do painel com uma pitada da cor de destaque.', 'appearance'
where not exists (select 1 from public.features where key = 'soft_background');

-- Todos os planos nascem com as duas funções ligadas; o MASTER desliga por plano quando quiser.
insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key in ('logo_color_suggestion', 'soft_background')
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);
