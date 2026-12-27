-- JON-222 visual 5, parte D (A4): "produtos ativos sem estoque" contados no
-- banco. A contagem do painel lia todos os produtos ativos pela API e parava
-- no limite de linhas (max_rows = 1000): acima disso o número ficava menor
-- que o real. Aditiva: só uma função.
--
-- Mesma regra de features/products/out-of-stock.ts (isActiveWithoutStock):
-- produto ativo, com ao menos uma linha de estoque (estoque controlado) e a
-- soma das linhas (produto e variações) zerada. Sem linha de estoque =
-- estoque não controlado, nunca "sem estoque".
--
-- security definer com a permissão conferida aqui dentro (products.view na
-- loja, ou admin da plataforma): as policies públicas da vitrine deixam
-- qualquer pessoa ler produtos ativos de lojas publicadas, então contar com
-- security invoker deixaria um usuário de outra loja contar o estoque
-- alheio. Sem permissão: erro 42501 (o painel mostra "não carregou").

create or replace function public.count_active_products_without_stock(p_tenant_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not (private.has_permission(p_tenant_id, 'products.view') or private.is_platform_admin()) then
    raise exception 'insufficient permission to view products' using errcode = '42501';
  end if;

  return (
    select count(*)::integer
    from public.products p
    join lateral (
      select count(*) as lines, coalesce(sum(i.stock_quantity), 0) as total
      from public.product_inventory i
      where i.tenant_id = p_tenant_id and i.product_id = p.id
    ) stock on true
    where p.tenant_id = p_tenant_id
      and p.status = 'active'
      and stock.lines > 0
      and stock.total <= 0
  );
end;
$$;

comment on function public.count_active_products_without_stock(uuid) is
  'JON-222: produtos ativos com estoque controlado e zerado, na loja. Exige products.view. Mesma regra de isActiveWithoutStock.';

revoke execute on function public.count_active_products_without_stock(uuid) from public, anon;
grant execute on function public.count_active_products_without_stock(uuid) to authenticated;
