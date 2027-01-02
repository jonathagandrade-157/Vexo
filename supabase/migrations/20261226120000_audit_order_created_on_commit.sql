-- ORDER_CREATED com o total final do pedido (JON-222).
--
-- `create_order_from_cart` insere o pedido com total 0 e grava subtotal,
-- desconto, frete e total depois, na mesma transação. O trigger
-- `audit_order_created` (AFTER INSERT) registrava o evento nesse primeiro
-- momento, então todo ORDER_CREATED do checkout saía com total 0.
--
-- Agora o registro é feito por um trigger de restrição adiado para o
-- commit, como `finance_site_order_on_commit`: ele relê o pedido e usa o
-- total final. Continua sendo um único registro por pedido (o trigger é de
-- INSERT e dispara uma vez por linha), com o mesmo ator: `log_audit` lê
-- `auth.uid()`/`auth.role()` da própria transação, que ainda vale no commit.
-- O status gravado continua sendo o do nascimento do pedido (o da linha
-- inserida), não o de um pagamento aprovado na mesma transação.
-- Se o pedido for apagado antes do commit, nada é registrado.
--
-- Registros antigos não são alterados. Payload igual ao anterior: sem nome,
-- e-mail, telefone ou endereço do cliente.

create function private.audit_order_created_on_commit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total numeric;
begin
  select o.total into v_total from public.orders o where o.id = new.id;
  if not found then
    return null;
  end if;
  perform private.log_audit(
    new.tenant_id, 'ORDER_CREATED', 'order', new.id::text,
    null, jsonb_build_object('order_number', new.order_number, 'total', v_total, 'status', new.status)
  );
  return null;
end;
$$;
revoke all on function private.audit_order_created_on_commit() from public;

drop trigger audit_order_created on public.orders;
create constraint trigger audit_order_created_on_commit after insert on public.orders
  deferrable initially deferred
  for each row execute function private.audit_order_created_on_commit();
