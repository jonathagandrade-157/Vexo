-- =====================================================================
-- Reembolso é final no pagamento do pedido (JON-222)
-- =====================================================================
-- apply_payment_update já tratava APPROVED como "grudento" (só REFUNDED
-- podia sucedê-lo), mas não protegia o REFUNDED: uma notificação antiga
-- de aprovação, chegando depois do reembolso por corrida entre leituras do
-- gateway, voltava pagamento e pedido para "aprovado". Agora, depois de
-- REFUNDED, nenhum outro status é aplicado. REJECTED/CANCELLED → APPROVED
-- continua aceito (nova tentativa do cliente). A linha do pagamento é lida
-- com FOR UPDATE, para que notificações simultâneas sejam aplicadas uma de
-- cada vez sobre o estado já gravado. O resto da função é igual ao da
-- migration 20261222380000.

create or replace function public.apply_payment_update(
  p_tenant_id uuid,
  p_order_id uuid,
  p_provider text,
  p_external_id text,
  p_status text,
  p_method text,
  p_amount numeric
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders;
  v_payment public.payments;
begin
  select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if v_order.id is null then
    return; -- pedido não encontrado para este tenant — nada a aplicar, silenciosamente.
  end if;
  if abs(v_order.total - p_amount) > 0.01 then
    return; -- valor divergente — não aplica (prompt §17: "valor divergente").
  end if;

  -- Trava a linha do pagamento ANTES das checagens: sem isso, um REFUNDED e
  -- um APPROVED antigo simultâneos leem o mesmo estado, e o segundo grava por
  -- cima do primeiro depois de esperar o update. Ordem de travas: payments e
  -- depois orders, a mesma de create_payment_for_order e
  -- attach_payment_preference (só payments); ninguém trava orders antes.
  select * into v_payment from public.payments
  where order_id = p_order_id and tenant_id = p_tenant_id and provider = p_provider
  for update;

  if v_payment.status = 'APPROVED' and p_status not in ('APPROVED', 'REFUNDED') then
    return; -- aprovado é grudento — só REFUNDED pode suceder um APPROVED.
  end if;

  if v_payment.status = 'REFUNDED' and p_status <> 'REFUNDED' then
    return; -- reembolso é final: notificação antiga (ex.: APPROVED) não desfaz o estorno.
  end if;

  update public.payments
  set external_id = p_external_id,
      status = p_status,
      method = p_method,
      paid_at = case when p_status = 'APPROVED' then coalesce(paid_at, now()) else paid_at end
  where order_id = p_order_id and tenant_id = p_tenant_id and provider = p_provider;

  update public.orders
  set payment_status = p_status,
      status = case when p_status = 'APPROVED' and status = 'PENDING' then 'PAID' else status end
  where id = p_order_id and tenant_id = p_tenant_id;
end;
$$;

comment on function public.apply_payment_update(uuid, uuid, text, text, text, text, numeric) is
  'Escreve o resultado de um pagamento (webhook OU reconciliação, JON-15) — sempre o mesmo caminho de escrita para os dois. APPROVED é grudento (só REFUNDED o sucede) e REFUNDED é final (nada o sucede); paid_at guarda a primeira aprovação (migrations 20260817220121, 20261222380000 e 20261222400000).';
