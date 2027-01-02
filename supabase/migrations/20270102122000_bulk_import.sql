-- RASCUNHO PARA A JANELA (promovido para supabase/migrations na janela 2, 02/01/2027; ainda NÃO aplicado em produção: exige o GO do dono).
-- O que destrava: importação de produtos e estoque por planilha (CSV/XLSX), com prévia, validação por linha,
-- idempotência por SKU e "desfazer a última importação". Sem estas tabelas o código mostra "disponível depois da
-- janela" e nada quebra. Para virar migration: copiar para supabase/migrations/ com a data da janela, atualizar as
-- contagens em docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de
-- `E2E_SQL_DRAFTS` no runner do e2e. É idempotente de propósito (o e2e o aplica num banco descartável, uma vez por
-- perfil de navegador). Nada aqui roda em produção.
--
-- Controle do MASTER: a chave `bulk_import` em features/plan_features liga e desliga por plano (Master → Planos →
-- Recursos liberados); o limite de linhas por importação é `import_rows_limit` em plan_limits (-1 = ilimitado). O
-- limite de produtos da loja continua sendo o `products_limit` do trigger existente (`enforce_products_limit`, VX011),
-- atômico, que vale para cada produto criado pela importação.
--
-- - `product_import_batches`: uma linha por importação aplicada (quem, quando, contagens); só transita de 'applied'
--   para 'undone'. `product_import_items`: o que cada linha fez (produto criado ou estoque alterado, com o antes),
--   base do "desfazer". Nenhum conteúdo do arquivo é guardado além de SKU, linha e números.
-- - RLS: membros com `products.update` da própria loja leem e gravam; administradores da plataforma leem (suporte).
-- - Quem fez: preenchido por trigger a partir de auth.uid(). Auditoria em audit_logs por trigger.
-- - `product_import_undo(batch)`: security invoker (respeita a RLS de quem chama). Só a ÚLTIMA importação aplicada da
--   loja pode ser desfeita. Produto criado volta a ser apagado só se ainda está inativo e sem vínculo (pedido); o
--   estoque só é restaurado se ninguém o mudou depois. O que não dá para desfazer é contado em `kept`.

insert into public.features (key, name, description, category)
select 'bulk_import', 'Importação em massa', 'Importar produtos e estoque por planilha (CSV ou XLSX).', 'catalog'
where not exists (select 1 from public.features where key = 'bulk_import');

insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'bulk_import'
where p.slug in ('intermediate', 'pro')
  and not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);

insert into public.plan_limits (plan_id, limit_key, limit_value)
select p.id, 'import_rows_limit', case p.slug when 'pro' then 5000 else 500 end
from public.plans p
where p.slug in ('intermediate', 'pro')
on conflict (plan_id, limit_key) do nothing;

create table if not exists public.product_import_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  mode text not null check (mode in ('products', 'stock')),
  file_name text not null check (char_length(file_name) between 1 and 120 and file_name !~ '[[:cntrl:]]'),
  status text not null default 'applied' check (status in ('applied', 'undone')),
  created_count integer not null default 0 check (created_count >= 0),
  updated_count integer not null default 0 check (updated_count >= 0),
  skipped_count integer not null default 0 check (skipped_count >= 0),
  failed_count integer not null default 0 check (failed_count >= 0),
  created_by uuid,
  created_at timestamptz not null default now(),
  undone_by uuid,
  undone_at timestamptz,
  constraint product_import_batches_tenant_id_id_key unique (tenant_id, id)
);

create index if not exists product_import_batches_tenant_created_idx
  on public.product_import_batches (tenant_id, created_at desc);

create table if not exists public.product_import_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id),
  batch_id uuid not null,
  line integer not null check (line >= 2),
  action text not null check (action in ('create', 'update-stock')),
  product_id uuid not null references public.products (id) on delete cascade,
  sku text,
  before_stock integer check (before_stock is null or before_stock >= 0),
  before_low integer check (before_low is null or before_low >= 0),
  after_stock integer check (after_stock is null or after_stock >= 0),
  constraint product_import_items_batch_fk foreign key (tenant_id, batch_id)
    references public.product_import_batches (tenant_id, id) on delete cascade
);

create index if not exists product_import_items_batch_idx on public.product_import_items (batch_id, line);

alter table public.product_import_batches enable row level security;
alter table public.product_import_items enable row level security;

drop policy if exists "members read product_import_batches" on public.product_import_batches;
drop policy if exists "members insert product_import_batches" on public.product_import_batches;
drop policy if exists "members update product_import_batches" on public.product_import_batches;
drop policy if exists "members read product_import_items" on public.product_import_items;
drop policy if exists "members insert product_import_items" on public.product_import_items;

create policy "members read product_import_batches" on public.product_import_batches
  for select to authenticated
  using (private.has_permission(tenant_id, 'products.update') or private.is_platform_admin());
create policy "members insert product_import_batches" on public.product_import_batches
  for insert to authenticated
  with check (private.has_permission(tenant_id, 'products.update'));
create policy "members update product_import_batches" on public.product_import_batches
  for update to authenticated
  using (private.has_permission(tenant_id, 'products.update'))
  with check (private.has_permission(tenant_id, 'products.update'));
create policy "members read product_import_items" on public.product_import_items
  for select to authenticated
  using (private.has_permission(tenant_id, 'products.update') or private.is_platform_admin());
create policy "members insert product_import_items" on public.product_import_items
  for insert to authenticated
  with check (private.has_permission(tenant_id, 'products.update'));

revoke all on public.product_import_batches, public.product_import_items from public, anon, authenticated, service_role;
grant select, insert, update on public.product_import_batches to authenticated;
grant select, insert on public.product_import_items to authenticated;
grant select, insert, update, delete on public.product_import_batches, public.product_import_items to service_role;

create or replace function private.stamp_product_import_batch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := auth.uid();
    new.status := 'applied';
    new.undone_by := null;
    new.undone_at := null;
  else
    -- Só a transição applied -> undone; o resto da linha não muda depois de gravada.
    if old.status <> 'applied' or new.status <> 'undone'
       or new.tenant_id is distinct from old.tenant_id or new.mode is distinct from old.mode
       or new.file_name is distinct from old.file_name or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      -- Atualização das contagens logo depois do insert (mesma importação ainda sem itens fechados).
      if not (old.status = 'applied' and new.status = 'applied'
              and new.tenant_id = old.tenant_id and new.mode = old.mode and new.file_name = old.file_name
              and new.created_by is not distinct from old.created_by and new.created_at = old.created_at) then
        raise exception 'product_import_batches: alteração não permitida' using errcode = 'VX022';
      end if;
    end if;
    if new.status = 'undone' then
      new.undone_by := auth.uid();
      new.undone_at := now();
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists stamp_product_import_batch on public.product_import_batches;
create trigger stamp_product_import_batch
  before insert or update on public.product_import_batches
  for each row
  execute function private.stamp_product_import_batch();

create or replace function private.audit_product_import_batch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and old.status = 'applied' and new.status = 'undone' then
    perform private.log_audit(
      new.tenant_id, 'PRODUCT_IMPORT_UNDONE', 'product_import', new.id::text,
      jsonb_build_object('status', old.status), jsonb_build_object('status', new.status, 'mode', new.mode)
    );
  elsif tg_op = 'UPDATE' and old.status = 'applied' and new.status = 'applied'
        and (old.created_count, old.updated_count, old.skipped_count, old.failed_count)
            is distinct from (new.created_count, new.updated_count, new.skipped_count, new.failed_count) then
    perform private.log_audit(
      new.tenant_id, 'PRODUCT_IMPORT_APPLIED', 'product_import', new.id::text, null,
      jsonb_build_object('mode', new.mode, 'created', new.created_count, 'updated', new.updated_count,
                         'skipped', new.skipped_count, 'failed', new.failed_count)
    );
  end if;
  return new;
end;
$$;

drop trigger if exists audit_product_import_batch on public.product_import_batches;
create trigger audit_product_import_batch
  after update on public.product_import_batches
  for each row
  execute function private.audit_product_import_batch();

create or replace function public.product_import_undo(p_batch_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_batch public.product_import_batches;
  v_item record;
  v_removed integer := 0;
  v_restored integer := 0;
  v_kept integer := 0;
begin
  select * into v_batch from public.product_import_batches where id = p_batch_id for update;
  if not found then
    raise exception 'importação não encontrada' using errcode = 'P0002';
  end if;
  if v_batch.status <> 'applied' then
    raise exception 'importação já desfeita' using errcode = 'VX020';
  end if;
  if exists (
    select 1 from public.product_import_batches b
    where b.tenant_id = v_batch.tenant_id and b.status = 'applied' and b.created_at > v_batch.created_at
  ) then
    raise exception 'só a última importação pode ser desfeita' using errcode = 'VX021';
  end if;

  for v_item in select * from public.product_import_items where batch_id = p_batch_id order by line loop
    if v_item.action = 'create' then
      begin
        delete from public.products p
        where p.id = v_item.product_id and p.tenant_id = v_batch.tenant_id and p.status = 'inactive';
        if found then v_removed := v_removed + 1; else v_kept := v_kept + 1; end if;
      exception when foreign_key_violation then
        v_kept := v_kept + 1;
      end;
    else
      if v_item.before_stock is null then
        delete from public.product_inventory i
        where i.product_id = v_item.product_id and i.tenant_id = v_batch.tenant_id and i.variant_id is null
          and i.stock_quantity = v_item.after_stock;
      else
        update public.product_inventory i
        set stock_quantity = v_item.before_stock, low_stock_threshold = v_item.before_low
        where i.product_id = v_item.product_id and i.tenant_id = v_batch.tenant_id and i.variant_id is null
          and i.stock_quantity = v_item.after_stock;
      end if;
      if found then v_restored := v_restored + 1; else v_kept := v_kept + 1; end if;
    end if;
  end loop;

  update public.product_import_batches set status = 'undone' where id = p_batch_id;
  return jsonb_build_object('removed', v_removed, 'restored', v_restored, 'kept', v_kept);
end;
$$;

revoke all on function public.product_import_undo(uuid) from public, anon;
grant execute on function public.product_import_undo(uuid) to authenticated, service_role;
