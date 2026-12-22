-- Estoque público só com as colunas que a vitrine usa (minimização de dados).
--
-- `product_inventory` tem, desde a 20260817220109, SELECT de tabela para
-- anon e a policy "anyone can view stock of active products of publicly
-- visible tenants": a vitrine precisa saber se há estoque antes do checkout.
-- Grant de tabela vale também para colunas criadas depois. A 20261222260000
-- (compras) acrescentou `average_cost_cents`, e com isso a chave
-- anon/publishable, pública por definição, passava a ler pela API o custo
-- médio de todo produto ativo de toda loja publicada. `low_stock_threshold`
-- (configuração interna do lojista) já estava exposto do mesmo jeito.
--
-- Agora anon lê só chave, vínculos e saldo: id, tenant_id, product_id,
-- variant_id e stock_quantity. São as colunas usadas pelos embeds
-- `product_inventory(stock_quantity)` de features/storefront/catalog.ts e
-- product-variants.ts e pela própria policy (product_id). Coluna nova nesta
-- tabela não chega mais ao anon sem um grant explícito.
--
-- Não altera dados, policies nem os papéis authenticated/service_role.
-- Rollback (reabre a exposição do custo):
--   grant select on table public.product_inventory to anon;

revoke select on table public.product_inventory from anon;
grant select (id, tenant_id, product_id, variant_id, stock_quantity)
  on table public.product_inventory to anon;

comment on column public.product_inventory.average_cost_cents is
  'Custo médio ponderado (centavos), mantido pelo recebimento de compras. Nunca legível por anon: o grant de coluna da 20261222360000 o exclui.';
