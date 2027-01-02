-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- O que destrava (JON-273 B): a calculadora de preço e lucro por canal em /painel/financeiro/calculadora.
-- Sem esta linha a tela mostra "A calculadora não está incluída no plano desta loja" (fail-closed) e os links "Simular preço"
-- somem; nada quebra. Controle do MASTER: a chave `price_calculator` aparece em Master → Planos → Recursos liberados, por plano.
--
-- A calculadora não grava nada no servidor (as cotações ficam só no navegador), então NÃO há tabela, função nem GRANT aqui:
-- só a chave do recurso. Lê apenas o que a pessoa já lê por RLS (margin_fee_rules com `margin.view`, custo médio em
-- product_inventory com `products.view`). Idempotente de propósito (o e2e aplica num banco descartável, uma vez por perfil).
-- Para virar migration: copiar para supabase/migrations/ com a data da janela, atualizar as contagens em
-- docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'price_calculator', 'Calculadora de preço e lucro', 'Simula o lucro e o preço de venda por canal (site, balcão e marketplaces) com o custo do produto, a comissão, as taxas e o frete.', 'finance'
where not exists (select 1 from public.features where key = 'price_calculator');

-- Todos os planos nascem com a função ligada; o MASTER desliga por plano quando quiser.
insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'price_calculator'
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);
