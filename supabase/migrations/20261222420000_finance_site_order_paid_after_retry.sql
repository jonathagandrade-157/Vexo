-- JON-222 — venda paga depois de uma recusa sumia do financeiro.
--
-- private.finance_from_site_order (20261222290000) cancela o título a
-- receber quando o pagamento é recusado ou cancelado sem nada pago. Se o
-- cliente paga depois (nova tentativa na mesma cobrança, "Pagar agora", Pix
-- vencido e pago de novo), o ramo APPROVED só liquidava título 'open' ou
-- 'partial': o pedido ficava PAID e o título continuava cancelado, sem
-- recebimento.
--
-- A decisão depende do estado do título e do pedido, não do último status
-- do pagamento: a nova tentativa por Pix, boleto ou cartão em análise passa
-- por PENDING antes de APPROVED (REJECTED → PENDING → APPROVED), e na
-- aprovação o status anterior já é PENDING.
--
-- Reabre (status 'open') quando chega PENDING ou APPROVED e:
--   - o título está cancelado;
--   - o pedido não está cancelado;
--   - o título nunca teve liquidação (um título com estorno é de pedido
--     reembolsado, e o reembolso é final).
-- Reabrir já no PENDING faz o contas a receber mostrar o valor aguardando,
-- como antes da recusa. Uma nova recusa depois disso cancela de novo (nada
-- foi pago), sem criar título nem liquidação. Na aprovação, liquida o saldo
-- uma vez, como antes. Notificação repetida não muda payment_status e sai no
-- início, então não duplica a liquidação. Não existe cancelamento manual de
-- título pelo lojista (só estas regras automáticas o cancelam).
--
-- Ainda não aplicada em produção: corrigida no próprio arquivo (a primeira
-- versão olhava old.payment_status in ('REJECTED','CANCELLED')).
--
-- Rollback: recriar a função a partir de 20261222290000_finance.sql.

create or replace function private.finance_from_site_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_t record;
  v_s record;
begin
  if tg_op = 'INSERT' then
    perform private.finance_upsert_title(new.tenant_id, 'receivable', 'site_order', new.id, new.order_number, new.customer_name,
      'Pedido do site ' || new.order_number, 1, 1, (new.created_at at time zone 'America/Sao_Paulo')::date, round(new.total * 100)::bigint);
  end if;
  if tg_op = 'UPDATE' and new.payment_status is not distinct from old.payment_status then
    return null;
  end if;
  select * into v_t from public.finance_titles where source_type = 'site_order' and source_id = new.id and installment = 1 for update;
  if v_t.id is null then
    return null;
  end if;
  -- Nova tentativa (aguardando ou aprovada) de pedido aberto: reabre o título cancelado por falta de pagamento.
  if tg_op = 'UPDATE' and new.payment_status in ('PENDING', 'APPROVED') and v_t.status = 'cancelled'
     and new.status <> 'CANCELLED'
     and not exists (select 1 from public.finance_settlements s where s.title_id = v_t.id) then
    update public.finance_titles set status = 'open' where id = v_t.id;
    perform private.finance_refresh_title(v_t.id);
    select * into v_t from public.finance_titles where id = v_t.id;
  end if;
  if new.payment_status = 'APPROVED' then
    if v_t.status in ('open', 'partial') then
      perform private.finance_add_settlement(v_t.id, v_t.amount_cents - v_t.paid_cents - v_t.adjusted_cents, private.finance_today(), 'other', null, 'Pagamento aprovado', null);
    end if;
  elsif new.payment_status = 'REFUNDED' then
    for v_s in select * from public.finance_settlements s where s.title_id = v_t.id and s.reversal_of is null
                 and not exists (select 1 from public.finance_settlements r where r.reversal_of = s.id) loop
      insert into public.finance_settlements (tenant_id, title_id, amount_cents, settled_on, method, reversal_of, note)
      values (v_s.tenant_id, v_t.id, -v_s.amount_cents, private.finance_today(), v_s.method, v_s.id, 'Pagamento estornado');
    end loop;
    perform private.finance_refresh_title(v_t.id);
    update public.finance_titles set status = 'cancelled' where id = v_t.id and paid_cents = 0;
  elsif new.payment_status in ('CANCELLED', 'REJECTED') and v_t.paid_cents = 0 then
    update public.finance_titles set status = 'cancelled' where id = v_t.id;
  end if;
  return null;
end;
$$;
revoke all on function private.finance_from_site_order() from public;
