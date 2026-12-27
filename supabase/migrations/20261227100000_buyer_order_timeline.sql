-- JON-222 visual 5, parte A: linha do tempo do pedido para o comprador.
--
-- A página do pedido do comprador lê com service_role, depois da prova de
-- posse (verifyOrderAccess). service_role não lê audit_logs nem payments
-- (só o lojista lê, por RLS), e isso fica como está. Esta função devolve
-- só as datas que a linha do tempo mostra: mudanças de status do pedido,
-- confirmação de pagamento pela loja, pagamento aprovado e reembolso.
-- Nada de nota interna, motivo, ator, valor ou id de pagamento.
-- Puramente aditiva: não altera tabela, RLS, trigger nem função existente.
create function public.buyer_order_timeline_events(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'status_changes', coalesce((
      select jsonb_agg(jsonb_build_object('status', a.after ->> 'status', 'at', a.created_at) order by a.created_at)
      from public.audit_logs a
      where a.tenant_id = p_tenant_id
        and a.resource_type = 'order'
        and a.resource_id = p_order_id::text
        and a.action = 'ORDER_STATUS_CHANGED'
        and a.after ? 'status'
    ), '[]'::jsonb),
    'payment_confirmed_at', (
      select max(a.created_at)
      from public.audit_logs a
      where a.tenant_id = p_tenant_id
        and a.resource_type = 'order'
        and a.resource_id = p_order_id::text
        and a.action = 'ORDER_PAYMENT_CONFIRMED'
    ),
    'paid_at', (select p.paid_at from public.payments p where p.tenant_id = p_tenant_id and p.order_id = p_order_id),
    -- Registro próprio do reembolso (trigger de auditoria de payments); payments.updated_at muda com qualquer atualização posterior.
    'refunded_at', (
      select max(a.created_at)
      from public.audit_logs a
      join public.payments p on p.id::text = a.resource_id
      where a.tenant_id = p_tenant_id
        and a.resource_type = 'payment'
        and a.action = 'PAYMENT_REFUNDED'
        and p.tenant_id = p_tenant_id
        and p.order_id = p_order_id
    )
  )
  where exists (select 1 from public.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id)
$$;

comment on function public.buyer_order_timeline_events(uuid, uuid) is
  'JON-222: datas da linha do tempo do pedido para a página do comprador (só service_role, chamada depois da prova de posse do pedido).';

revoke all on function public.buyer_order_timeline_events(uuid, uuid) from public, anon, authenticated;
grant execute on function public.buyer_order_timeline_events(uuid, uuid) to service_role;
