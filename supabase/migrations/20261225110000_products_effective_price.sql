-- JON-222 visual 4 (item D) — lista da vitrine paginada no servidor.
--
-- Para ordenar por preço ANTES do corte de 24 por página, o banco precisa do
-- preço que o comprador paga: o promocional quando houver, senão o preço
-- (mesma regra de effectivePrice em features/cart/pricing.ts). PostgREST não
-- ordena por expressão, então o valor vira uma coluna gerada.
--
-- Aditiva: coluna nova calculada pelo próprio banco (ninguém escreve nela),
-- nenhum valor existente muda. A coluna STORED reescreve a tabela uma vez ao
-- ser criada; o catálogo do piloto é pequeno. Os dois índices parciais
-- cobrem as ordens da vitrine (mais recentes e preço) só dos produtos ativos.
alter table public.products
  add column effective_price numeric(10, 2)
    generated always as (coalesce(promotional_price, price)) stored;

comment on column public.products.effective_price is
  'Preço cobrado na vitrine (promocional quando houver, senão o preço). Gerada pelo banco; usada para ordenar a lista paginada.';

create index products_storefront_recent_idx
  on public.products (tenant_id, created_at desc, id desc)
  where status = 'active';

create index products_storefront_price_idx
  on public.products (tenant_id, effective_price, created_at desc)
  where status = 'active';
