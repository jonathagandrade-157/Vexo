-- =====================================================================
-- Data de pagamento = primeira confirmação (JON-222, etapa 5)
-- =====================================================================
-- Conciliação e webhook escrevem pelo mesmo apply_payment_update. Quando a
-- conciliação já aprovou e a notificação de aprovação chega atrasada, o
-- pedido e o pagamento continuavam certos, mas paid_at era regravado com a
-- hora da notificação atrasada. Agora paid_at guarda a primeira aprovação;
-- o resto da função é idêntico ao da migration 20260817220121.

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

  select * into v_payment from public.payments where order_id = p_order_id and tenant_id = p_tenant_id and provider = p_provider;

  if v_payment.status = 'APPROVED' and p_status not in ('APPROVED', 'REFUNDED') then
    return; -- aprovado é grudento — só REFUNDED pode suceder um APPROVED.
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
  'Escreve o resultado de um pagamento (webhook OU reconciliação, JON-15) — sempre o mesmo caminho de escrita para os dois. "Aprovado é grudento": uma vez payments.status=APPROVED, só REFUNDED é aceito depois; qualquer outro p_status chegando fora de ordem é ignorado silenciosamente (migration 20260817220121).';
