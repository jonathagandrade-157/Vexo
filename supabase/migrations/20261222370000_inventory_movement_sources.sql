-- =====================================================================
-- Origem de cada movimento do estoque central (JON-222, etapa 3)
-- =====================================================================
-- Recebimentos e devoluções a fornecedor já gravavam o documento. A venda
-- (PDV, site e canal) entrava como 'external' sem documento, e a troca ou
-- reposição do pós-venda só com o protocolo na nota.
--
-- Em todos esses fluxos, a linha do documento é gravada na MESMA transação,
-- logo depois da baixa: pos_sale_items, order_items,
-- sales_channel_stock_movements e after_sales_events. Um gatilho nessas
-- linhas liga os movimentos que esta transação acabou de gravar
-- (created_at = now(), sem documento) ao documento, sem reescrever as
-- funções de venda. Nada já confirmado é alterado.

alter table public.inventory_movements drop constraint inventory_movements_reason_check;
alter table public.inventory_movements add constraint inventory_movements_reason_check check (reason in (
  'purchase_receipt', 'purchase_return', 'external', 'reservation', 'reservation_release', 'reservation_consumed',
  'loss', 'damage', 'transfer_out', 'transfer_in', 'count_adjustment', 'opening_balance',
  'after_sales_exchange', 'after_sales_restock', 'warranty_replacement',
  'sale', 'sale_reversal'));

create function private.inventory_link_source(
  p_tenant_id uuid, p_product_id uuid, p_variant_id uuid, p_reasons text[], p_is_sale boolean, p_ref_type text, p_ref_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.inventory_movements
     set reference_type = p_ref_type,
         reference_id = p_ref_id,
         reason = case
                    when not p_is_sale then reason
                    when delta < 0 or available_delta < 0 then 'sale'
                    else 'sale_reversal'
                  end
   where tenant_id = p_tenant_id
     and reference_id is null
     and created_at = now()
     and reason = any (p_reasons)
     and (p_product_id is null or (product_id = p_product_id and variant_id is not distinct from p_variant_id));
end;
$$;
revoke all on function private.inventory_link_source(uuid, uuid, uuid, text[], boolean, text, uuid) from public;

create function private.inventory_source_from_document_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'after_sales_events' then
    if new.kind in ('opened', 'inspected') then
      perform private.inventory_link_source(new.tenant_id, null, null, array['after_sales_exchange', 'after_sales_restock'], false, 'after_sales_case', new.case_id);
    end if;
    return null;
  end if;
  if new.product_id is null then
    return null;
  end if;
  case tg_table_name
    when 'pos_sale_items' then
      perform private.inventory_link_source(new.tenant_id, new.product_id, new.variant_id, array['external'], true, 'pos_sale', new.sale_id);
    when 'order_items' then
      perform private.inventory_link_source(new.tenant_id, new.product_id, new.variant_id, array['external'], true, 'order', new.order_id);
    when 'sales_channel_stock_movements' then
      perform private.inventory_link_source(new.tenant_id, new.product_id, new.variant_id, array['external'], true, 'sales_channel_order', new.order_id);
  end case;
  return null;
end;
$$;
revoke all on function private.inventory_source_from_document_line() from public;

create trigger inventory_movement_source after insert on public.pos_sale_items
  for each row execute function private.inventory_source_from_document_line();
create trigger inventory_movement_source after insert on public.order_items
  for each row execute function private.inventory_source_from_document_line();
create trigger inventory_movement_source after insert on public.sales_channel_stock_movements
  for each row execute function private.inventory_source_from_document_line();
create trigger inventory_movement_source after insert on public.after_sales_events
  for each row execute function private.inventory_source_from_document_line();

-- Nome do documento, na língua do lojista, para a tela do item.
create function private.inventory_movement_document(p_type text, p_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case p_type
    when 'pos_sale' then (select 'Venda no PDV ' || s.sale_number from public.pos_sales s where s.id = p_id)
    when 'order' then (select 'Pedido do site #' || o.order_number from public.orders o where o.id = p_id)
    when 'sales_channel_order' then (
      select case o.channel when 'mercadolivre' then 'Mercado Livre' when 'shopee' then 'Shopee' when 'tiktokshop' then 'TikTok Shop' else o.channel end
             || ' · pedido ' || o.external_order_id
      from public.sales_channel_orders o where o.id = p_id)
    when 'purchase_receipt' then (
      select 'Compra #' || po.number from public.purchase_receipts r join public.purchase_orders po on po.id = r.purchase_order_id where r.id = p_id)
    when 'after_sales_case' then (select 'Atendimento ' || c.protocol from public.after_sales_cases c where c.id = p_id)
  end;
$$;
revoke all on function private.inventory_movement_document(text, uuid) from public;

create or replace function public.inventory_item_state(p_tenant_id uuid, p_product_id uuid, p_variant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform private.inventory_require(p_tenant_id, 'inventory.view');
  select id into v_id from public.product_inventory
   where tenant_id = p_tenant_id and product_id = p_product_id and variant_id is not distinct from p_variant_id;
  if v_id is null then
    raise exception 'item without stock control in this store' using errcode = 'P0002';
  end if;
  -- Leitura também inicializa o físico (uma vez), para a tela já mostrar o depósito.
  if not exists (select 1 from public.stock_location_balances where inventory_id = v_id) then
    perform 1 from public.product_inventory where id = v_id for update;
    perform private.inventory_ensure_balances(v_id, (select stock_quantity from public.product_inventory where id = v_id));
  end if;
  return private.inventory_state_json(v_id) || jsonb_build_object(
    'reservations', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'quantity', r.quantity, 'reason', r.reason, 'reference', r.reference, 'created_at', r.created_at) order by r.created_at)
      from public.stock_reservations r where r.inventory_id = v_id and r.status = 'active'), '[]'::jsonb),
    'movements', coalesce((
      select jsonb_agg(m order by m.created_at desc) from (
        select mv.created_at, mv.reason, mv.delta, mv.available_delta, mv.balance_after, l.name as location, mv.note,
               private.inventory_movement_document(mv.reference_type, mv.reference_id) as document
        from public.inventory_movements mv left join public.stock_locations l on l.id = mv.location_id
        where mv.inventory_id = v_id order by mv.created_at desc limit 40) m), '[]'::jsonb)
  );
end;
$$;
