-- RASCUNHO PARA A JANELA (não está em supabase/migrations/: não altera a contagem nem a lista aprovada da janela).
-- F-1c (JON-266, "Ordem F-1"): entregas do dia no painel — lista de rota da entrega própria, "Saiu para entrega" e "Entregue".
-- Não depende dos outros rascunhos da F-1 para existir; a tela só usa dia e faixa quando o rascunho do agendamento (F-1b) está
-- aplicado. Aplicar na ordem da lista `E2E_SQL_DRAFTS`.
--
-- O que este SQL faz:
--   1. Chave `own_delivery_route` na matriz de planos (ligada em todos os planos). "Master desliga → some": com a chave fora do
--      plano a tela não aparece e as duas marcações são recusadas no banco.
--   2. `orders.delivery_out_at` e `orders.delivery_done_at`: quando o pedido saiu e quando foi entregue, gravados pelo banco.
--   3. `own_delivery_route_enabled(tenant)`: a loja tem a chave e assinatura ativa ou em teste?
--   4. `own_delivery_route_mark(tenant, pedido, passo)` ('out' | 'delivered'): ÚNICO caminho de gravação. Roda com a sessão de quem
--      pede (`orders.update`, membro da loja), só em pedido da PRÓPRIA loja com entrega própria, e leva o pedido pela máquina de
--      estados que já existe (`update_order_status`: pago → em preparação → enviado → entregue), sem pular etapa e sem apagar a
--      observação interna. Pagamento na entrega (dinheiro/cartão combinado fora): o pedido SAI sem estar pago, mas só é ENTREGUE
--      depois de o pagamento ser confirmado (`confirm_external_payment`) — nunca se inventa um pagamento. Repetir é inofensivo.
--      Auditoria `OWN_DELIVERY_OUT` / `OWN_DELIVERY_DELIVERED` no pedido, sem dado do cliente.
--
-- Fail-closed/compatível: sem este arquivo nada muda (a tela não existe). Com ele aplicado, pedidos antigos não têm marcação.
-- Não envia mensagem a ninguém: o aviso ao cliente é um link wa.me aberto pelo lojista.
-- Idempotente de propósito (o e2e aplica num banco descartável, uma vez por perfil).
-- Para virar migration: copiar para supabase/migrations/ com a data da janela, atualizar as contagens em
-- docs/runbooks/controlled-release.md e tests/unit/release-window.test.ts, e tirar este arquivo de `E2E_SQL_DRAFTS`.

insert into public.features (key, name, description, category)
select 'own_delivery_route', 'Entregas do dia (entrega própria)', 'Lista de rota da entrega própria com endereço, telefone e valor a cobrar, e as marcações "Saiu para entrega" e "Entregue".', 'operations'
where not exists (select 1 from public.features where key = 'own_delivery_route');

insert into public.plan_features (plan_id, feature_id)
select p.id, f.id
from public.plans p
join public.features f on f.key = 'own_delivery_route'
where not exists (select 1 from public.plan_features pf where pf.plan_id = p.id and pf.feature_id = f.id);

alter table public.orders
  add column if not exists delivery_out_at timestamptz,
  add column if not exists delivery_done_at timestamptz;

create index if not exists orders_own_delivery_open_idx on public.orders (tenant_id, created_at desc)
  where shipping_provider = 'own_delivery' and delivery_done_at is null;

-- A loja tem a tela de entregas? (plano com a chave + assinatura ativa ou em teste).
create or replace function public.own_delivery_route_enabled(p_tenant_id uuid)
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
      where s.tenant_id = p_tenant_id and f.key = 'own_delivery_route' and f.is_active
    );
$$;

revoke all on function public.own_delivery_route_enabled(uuid) from public;
grant execute on function public.own_delivery_route_enabled(uuid) to anon, authenticated, service_role;

-- Marca o pedido de entrega própria como "saiu" ou "entregue". Devolve o estado depois da marcação.
create or replace function public.own_delivery_route_mark(p_tenant_id uuid, p_order_id uuid, p_step text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_order public.orders;
  v_pay_on_delivery boolean;
  v_duplicate boolean := false;
begin
  if v_uid is null or not coalesce(private.has_permission(p_tenant_id, 'orders.update'), false) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_step is null or p_step not in ('out', 'delivered') then
    raise exception 'invalid step' using errcode = 'P0001';
  end if;
  if not public.own_delivery_route_enabled(p_tenant_id) then
    raise exception 'feature disabled' using errcode = 'P0001';
  end if;

  select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id for update;
  if v_order.id is null then
    raise exception 'order not found for this store' using errcode = 'P0002';
  end if;
  if v_order.shipping_provider is distinct from 'own_delivery' then
    raise exception 'not an own delivery order' using errcode = 'P0001';
  end if;
  if v_order.status = 'CANCELLED' then
    raise exception 'order cancelled' using errcode = 'P0001';
  end if;

  v_pay_on_delivery := v_order.payment_channel = 'external'
    and v_order.payment_status = 'EXTERNAL'
    and v_order.requested_payment_method in ('cash', 'card');

  if p_step = 'out' then
    if v_order.delivery_done_at is not null then
      raise exception 'already delivered' using errcode = 'P0001';
    end if;
    if v_order.delivery_out_at is not null then
      v_duplicate := true;
    else
      -- Só sai o pedido pago, ou o combinado para pagar na entrega. Pix/cartão online pendente não sai.
      if not (v_order.status in ('PAID', 'PREPARING', 'SHIPPED') or (v_order.status = 'PENDING' and v_pay_on_delivery)) then
        raise exception 'order not ready to leave' using errcode = 'P0001';
      end if;
      if v_order.status = 'PAID' then
        perform public.update_order_status(p_tenant_id, p_order_id, 'PREPARING', v_order.internal_note);
        v_order.status := 'PREPARING';
      end if;
      if v_order.status = 'PREPARING' then
        perform public.update_order_status(p_tenant_id, p_order_id, 'SHIPPED', v_order.internal_note);
      end if;
      update public.orders set delivery_out_at = now() where id = p_order_id and tenant_id = p_tenant_id;
      perform private.log_audit(p_tenant_id, 'OWN_DELIVERY_OUT', 'order', p_order_id::text, null, jsonb_build_object('step', 'out'), null, '{}'::jsonb);
    end if;
  else
    if v_order.delivery_out_at is null then
      raise exception 'not out for delivery' using errcode = 'P0001';
    end if;
    if v_order.delivery_done_at is not null then
      v_duplicate := true;
    else
      -- Pagamento na entrega: entregar exige o pagamento já confirmado (o painel confirma e marca no mesmo gesto).
      if v_order.status = 'PENDING' then
        raise exception 'payment not confirmed' using errcode = 'P0001';
      end if;
      if v_order.status = 'PAID' then
        perform public.update_order_status(p_tenant_id, p_order_id, 'PREPARING', v_order.internal_note);
        v_order.status := 'PREPARING';
      end if;
      if v_order.status = 'PREPARING' then
        perform public.update_order_status(p_tenant_id, p_order_id, 'SHIPPED', v_order.internal_note);
        v_order.status := 'SHIPPED';
      end if;
      if v_order.status = 'SHIPPED' then
        perform public.update_order_status(p_tenant_id, p_order_id, 'DELIVERED', v_order.internal_note);
      end if;
      update public.orders set delivery_done_at = now() where id = p_order_id and tenant_id = p_tenant_id;
      perform private.log_audit(p_tenant_id, 'OWN_DELIVERY_DELIVERED', 'order', p_order_id::text, null, jsonb_build_object('step', 'delivered'), null, '{}'::jsonb);
    end if;
  end if;

  select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  return jsonb_build_object(
    'duplicate', v_duplicate,
    'status', v_order.status,
    'deliveryOutAt', v_order.delivery_out_at,
    'deliveryDoneAt', v_order.delivery_done_at
  );
end;
$$;

revoke all on function public.own_delivery_route_mark(uuid, uuid, text) from public, anon;
grant execute on function public.own_delivery_route_mark(uuid, uuid, text) to authenticated, service_role;
