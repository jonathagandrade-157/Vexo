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
-- Segunda correção no próprio arquivo — pedido do checkout sem título:
-- create_order_from_cart insere o pedido com total 0 e só grava o total
-- depois, na mesma transação. O título era criado no INSERT com o total do
-- NEW (0) e finance_upsert_title ignora valor <= 0: pedido do checkout
-- nunca tinha conta a receber, nem depois de pago. Agora:
--   - o título nasce num trigger adiado para o commit, que relê o pedido
--     (total final, com frete) e já aplica o que aconteceu na mesma
--     transação (pago, recusado, cancelado);
--   - APPROVED sem título cria e liquida: cobre pedido criado antes desta
--     migration e pago depois. Pedidos já pagos antes dela continuam sem
--     título (sem carga retroativa);
--   - pedido cancelado sem pagamento (update_order_status muda só
--     orders.status) cancela o título, nos dois canais, marcando
--     finance_titles.cancelled_by_order. Se o pagamento chegar depois do
--     cancelamento, só o título cancelado pelo pedido (pagamento nunca
--     recusado) é reaberto e liquidado: o dinheiro entrou na loja, como antes
--     desta correção. Recusado, cancelado e aprovado depois segue como antes
--     (título cancelado, sem liquidação).
--
-- Rollback: recriar a função e o trigger a partir de 20261222290000_finance.sql
-- e remover o trigger adiado e as duas funções novas.

-- Título cancelado porque o pedido foi cancelado sem pagamento (e não por
-- recusa do pagamento): é o único que uma aprovação posterior reabre.
alter table public.finance_titles add column cancelled_by_order boolean not null default false;

-- Cria o título do pedido do site com o total gravado agora, se ainda não existe.
create or replace function private.finance_site_order_title(p_order public.orders)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  return private.finance_upsert_title(p_order.tenant_id, 'receivable', 'site_order', p_order.id, p_order.order_number, p_order.customer_name,
    'Pedido do site ' || p_order.order_number, 1, 1, (p_order.created_at at time zone 'America/Sao_Paulo')::date, round(p_order.total * 100)::bigint);
end;
$$;
revoke all on function private.finance_site_order_title(public.orders) from public;

-- No commit da transação que criou o pedido: relê a linha (o NEW do INSERT
-- ainda tem total 0), cria o título e aplica o estado em que o pedido termina
-- a transação. Idempotente: título existente não muda de valor, liquidação só
-- com saldo aberto.
create or replace function private.finance_site_order_on_commit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_o public.orders;
  v_t record;
begin
  select * into v_o from public.orders where id = new.id;
  if v_o.id is null then
    return null;
  end if;
  perform private.finance_site_order_title(v_o);
  select * into v_t from public.finance_titles where source_type = 'site_order' and source_id = v_o.id and installment = 1 for update;
  if v_t.id is null then
    return null;
  end if;
  if v_o.payment_status = 'APPROVED' then
    if v_t.status in ('open', 'partial') then
      perform private.finance_add_settlement(v_t.id, v_t.amount_cents - v_t.paid_cents - v_t.adjusted_cents, private.finance_today(), 'other', null, 'Pagamento aprovado', null);
    end if;
  elsif v_o.payment_status in ('CANCELLED', 'REJECTED', 'REFUNDED') and v_t.paid_cents = 0 then
    update public.finance_titles set status = 'cancelled' where id = v_t.id;
  elsif v_o.status = 'CANCELLED' and v_t.paid_cents = 0 then
    update public.finance_titles set status = 'cancelled', cancelled_by_order = true where id = v_t.id;
  end if;
  return null;
end;
$$;
revoke all on function private.finance_site_order_on_commit() from public;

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
  -- INSERT: o título nasce no commit (finance_site_order_on_commit).
  if tg_op <> 'UPDATE' then
    return null;
  end if;
  if new.payment_status is not distinct from old.payment_status and new.status is not distinct from old.status then
    return null;
  end if;
  select * into v_t from public.finance_titles where source_type = 'site_order' and source_id = new.id and installment = 1 for update;
  if v_t.id is null then
    -- Aprovado sem título (pedido criado antes desta correção): cria e liquida abaixo.
    if new.payment_status = 'APPROVED' and old.payment_status is distinct from 'APPROVED' then
      perform private.finance_site_order_title(new);
      select * into v_t from public.finance_titles where source_type = 'site_order' and source_id = new.id and installment = 1 for update;
    end if;
    if v_t.id is null then
      return null;
    end if;
  end if;
  -- Pedido cancelado sem pagamento (só orders.status muda): o título não fica aberto.
  if new.payment_status is not distinct from old.payment_status then
    if new.status = 'CANCELLED' and old.status is distinct from 'CANCELLED' and v_t.paid_cents = 0 and v_t.status in ('open', 'partial') then
      update public.finance_titles set status = 'cancelled', cancelled_by_order = true where id = v_t.id;
    end if;
    return null;
  end if;
  -- Nova tentativa (aguardando ou aprovada) de pedido aberto reabre o título
  -- cancelado por falta de pagamento. Pedido cancelado só reabre na aprovação,
  -- e só o título que o cancelamento do pedido fechou (o dinheiro entrou na loja).
  if new.payment_status in ('PENDING', 'APPROVED') and v_t.status = 'cancelled'
     and (new.status <> 'CANCELLED' or (new.payment_status = 'APPROVED' and v_t.cancelled_by_order))
     and not exists (select 1 from public.finance_settlements s where s.title_id = v_t.id) then
    update public.finance_titles set status = 'open', cancelled_by_order = false where id = v_t.id;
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
    update public.finance_titles set status = 'cancelled', cancelled_by_order = false where id = v_t.id;
  end if;
  return null;
end;
$$;
revoke all on function private.finance_from_site_order() from public;

drop trigger finance_from_site_order on public.orders;
create trigger finance_from_site_order after update of payment_status, status on public.orders
  for each row execute function private.finance_from_site_order();
create constraint trigger finance_site_order_on_commit after insert on public.orders
  deferrable initially deferred
  for each row execute function private.finance_site_order_on_commit();
